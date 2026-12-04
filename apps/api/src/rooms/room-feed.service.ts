import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { and, count, desc, eq, gte, inArray } from 'drizzle-orm';
import { type Db, schema } from '@blokum/db';
import { type Block, type ProjectDocument, CHAT_MESSAGE_EVERY_MS, REPORT_SLA_HOURS, chatMessageProblem, createId, findReportCategory } from '@blokum/schema';
import { fail } from '../admin/errors.js';
import { ModerationService } from '../admin/moderation.service.js';
import { hashIp } from '../auth/ip-hash.js';
import { type ApiConfig } from '../config.js';
import { API_CONFIG, DB } from '../tokens.js';
import { RoomRulesService } from './room-rules.service.js';
import { type RoomMessageView, RoomStateService } from './room-state.service.js';
import { type MemberRow, type RoomRow, RoomsService } from './rooms.service.js';

const HOUR_MS = 3_600_000;
/** The moment of a message in a complaint, as a moderator reads it: «5 декабря 2026 г. в 02:00 (МСК)». */
const MOSCOW = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
type FeedProps = Extract<Block, { type: 'feed' }>['props'];
type EventRow = typeof schema.roomEvents.$inferSelect;

/** What the blocks «Лента» of the game let a member do: the most any of them allows. */
export interface FeedRights {
  send: boolean;
  personal: boolean;
  replies: boolean;
}

/** B-27 · the rights of the feeds of a document: no block «Лента» — a member writes nothing. */
export function feedRights(doc: ProjectDocument): FeedRights {
  const feeds: FeedProps[] = [];
  const walk = (blocks: readonly Block[]) => {
    for (const b of blocks) {
      if (b.type === 'feed') feeds.push(b.props);
      walk(b.children);
    }
  };
  for (const s of doc.screens) walk(s.blocks);
  const send = feeds.filter((p) => p.allowSend);
  return { send: send.length > 0, personal: send.some((p) => p.allowPersonal && p.show !== 'feed'), replies: send.some((p) => p.allowReplies) };
}

/**
 * B-27 · the feed of a room (ADR-184): a member writes to everybody or to one member, answers, deletes the own message and complains about
 * another's. A message is one more event of the room — it goes to the others by the same poll of `state` and stays in the journal; a
 * deleted one disappears for the members and stays «удалено» for the organizer. Stop words and links are checked as before publishing.
 */
@Injectable()
export class RoomFeedService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
    private readonly rooms: RoomsService,
    private readonly state: RoomStateService,
    private readonly rules: RoomRulesService,
    @Optional() private readonly moderation?: ModerationService,
  ) {}

  /** `POST /rooms/{код}/messages`: a message to the feed (`to` empty) or to one member; `replyTo` — the message it answers. */
  async send(code: string, cookie: string | undefined, body: { text?: unknown; to?: unknown; replyTo?: unknown }, now = new Date()): Promise<RoomMessageView> {
    const room = await this.rooms.roomByCode(code);
    const me = await this.player(room, cookie);
    const rights = feedRights(await this.state.doc(room.versionId));
    if (!rights.send) throw fail(403, 'FEED_CLOSED', 'В этой игре участники не пишут сообщения.');
    const text = typeof body.text === 'string' ? body.text.replace(/\r\n?/gu, '\n').trim() : '';
    const dict = await this.rooms.chatDictionary();
    const problem = chatMessageProblem(text, dict.stops, dict.blocked);
    if (problem) throw fail(422, 'MESSAGE_REFUSED', problem);
    const members = await this.rooms.membersOf(room.id);
    let to: string | null = null;
    if (body.to !== undefined && body.to !== null && body.to !== '') {
      if (!rights.personal) throw fail(403, 'PERSONAL_CLOSED', 'В этой игре нельзя писать лично — только всем.');
      const target = members.find((m) => m.id === body.to && !m.isService && m.id !== me.id);
      if (!target) throw fail(400, 'INVALID_MEMBER', 'Такого участника нет — выберите, кому написать.');
      to = target.id;
    }
    let replyTo: number | null = null;
    if (body.replyTo !== undefined && body.replyTo !== null) {
      if (!rights.replies) throw fail(403, 'REPLIES_CLOSED', 'В этой игре нельзя отвечать на сообщения.');
      const quoted = await this.message(room, Number(body.replyTo), me.id);
      if (!quoted || quoted.deletedAt) throw fail(404, 'MESSAGE_GONE', 'Этого сообщения уже нет.');
      // A personal message is answered personally, to the other of the two: a quote never goes to the feed.
      if (quoted.memberId !== null) {
        const other = quoted.actorKind === 'MEMBER' ? (quoted.actorMemberId === me.id ? quoted.memberId : quoted.actorMemberId) : null;
        if (!other) throw fail(400, 'NO_REPLY', 'На это сообщение нельзя ответить.');
        to = other;
      }
      replyTo = quoted.seq;
    }
    const row = await this.db.transaction(async (tx) => {
      const [locked] = await tx.select({ seq: schema.rooms.seq, status: schema.rooms.status }).from(schema.rooms).where(eq(schema.rooms.id, room.id)).for('update');
      if (locked?.status !== 'ACTIVE') throw fail(403, 'ROOM_FINISHED', 'Игра завершена — писать уже нельзя.');
      // B-27 · one message every 2 s: checked under the lock, so two quick sends of one member cannot both pass.
      const [last] = await tx
        .select({ at: schema.roomEvents.createdAt })
        .from(schema.roomEvents)
        .where(and(eq(schema.roomEvents.actorMemberId, me.id), eq(schema.roomEvents.kind, 'MESSAGE'), eq(schema.roomEvents.actorKind, 'MEMBER')))
        .orderBy(desc(schema.roomEvents.createdAt))
        .limit(1);
      if (last && now.getTime() - last.at.getTime() < CHAT_MESSAGE_EVERY_MS) throw new HttpException({ error: { code: 'TOO_FAST', message: 'Не так быстро: одно сообщение в 2 секунды.' } }, 429);
      const seq = locked.seq + 1;
      await tx.update(schema.rooms).set({ seq }).where(eq(schema.rooms.id, room.id));
      const [inserted] = await tx.insert(schema.roomEvents).values({ id: createId(), roomId: room.id, seq, kind: 'MESSAGE', actorKind: 'MEMBER', actorMemberId: me.id, memberId: to, text, refSeq: replyTo, createdAt: now }).returning();
      return inserted!;
    });
    // TR-17 · «сообщение в ленте» wakes the rules of the room; a personal message stays between the two.
    if (to === null) await this.rules.fire(room.id, { kind: 'message', actor: me.id, subject: null }, now);
    const view = await this.state.messageView(room, row, { kind: 'member', memberId: me.id });
    return view!;
  }

  /** `DELETE /rooms/{код}/messages/{seq}`: the author deletes the own message; the organizer keeps «удалено» in the journal. */
  async remove(code: string, cookie: string | undefined, seqRaw: unknown, now = new Date()): Promise<{ seq: number }> {
    const room = await this.rooms.roomByCode(code);
    const me = await this.player(room, cookie);
    const target = await this.message(room, Number(seqRaw), me.id);
    if (!target || target.actorKind !== 'MEMBER' || target.actorMemberId !== me.id) throw fail(404, 'MESSAGE_GONE', 'Удалить можно только своё сообщение.');
    if (target.deletedAt) return { seq: target.seq };
    return this.db.transaction(async (tx) => {
      const [locked] = await tx.select({ seq: schema.rooms.seq, status: schema.rooms.status }).from(schema.rooms).where(eq(schema.rooms.id, room.id)).for('update');
      if (locked?.status !== 'ACTIVE') throw fail(403, 'ROOM_FINISHED', 'Игра завершена — изменить уже ничего нельзя.');
      const done = await tx.update(schema.roomEvents).set({ deletedAt: now }).where(and(eq(schema.roomEvents.id, target.id), eq(schema.roomEvents.kind, 'MESSAGE'))).returning({ deletedAt: schema.roomEvents.deletedAt });
      if (done.length === 0) throw fail(404, 'MESSAGE_GONE', 'Этого сообщения уже нет.');
      const seq = locked.seq + 1;
      await tx.update(schema.rooms).set({ seq }).where(eq(schema.rooms.id, room.id));
      // The trace keeps who saw the message: the others learn that it is gone by the same poll.
      await tx.insert(schema.roomEvents).values({ id: createId(), roomId: room.id, seq, kind: 'MESSAGE_DELETED', actorKind: 'MEMBER', actorMemberId: me.id, memberId: target.memberId, refSeq: target.seq, createdAt: now });
      return { seq };
    });
  }

  /** `POST /rooms/{код}/messages/{seq}/report`: «Пожаловаться» on a message of another member → the queue of moderation (P9.x). */
  async report(code: string, cookie: string | undefined, seqRaw: unknown, body: { category?: unknown }, ip: string, now = new Date()): Promise<{ id: string; priority: string }> {
    const room = await this.rooms.roomByCode(code);
    const me = await this.rooms.memberByCookie(room, cookie);
    if (!me) throw fail(403, 'NOT_A_MEMBER', 'Вы не участник этой игры.');
    const category = typeof body.category === 'string' ? findReportCategory(body.category) : undefined;
    if (!category) throw fail(422, 'REPORT_CATEGORY', 'Выберите, что не так.');
    const target = await this.message(room, Number(seqRaw), me.id);
    if (!target || target.deletedAt) throw fail(404, 'MESSAGE_GONE', 'Этого сообщения уже нет.');
    if (target.actorKind !== 'MEMBER' || target.actorMemberId === me.id) throw fail(400, 'NOT_REPORTABLE', 'Пожаловаться можно на сообщение другого участника.');
    const ipHash = hashIp(ip, now, 64);
    const [again] = await this.db.select({ id: schema.reports.id, priority: schema.reports.priority }).from(schema.reports).where(and(eq(schema.reports.roomEventId, target.id), eq(schema.reports.reporterIpHash, ipHash)));
    if (again) return { id: again.id, priority: again.priority };
    const [recent] = await this.db.select({ n: count() }).from(schema.reports).where(and(eq(schema.reports.reporterIpHash, ipHash), gte(schema.reports.createdAt, new Date(now.getTime() - HOUR_MS))));
    if ((recent?.n ?? 0) >= (this.config.playLimits?.reportsPerHourPerIp ?? 5)) throw new HttpException({ error: { code: 'TOO_MANY_REQUESTS', message: 'Вы уже отправили несколько жалоб. Подождите немного.' } }, 429);
    const members = await this.rooms.membersOf(room.id);
    const author = members.find((m) => m.id === target.actorMemberId)?.name ?? 'участник';
    const whom = target.memberId === null ? 'всем' : `лично «${members.find((m) => m.id === target.memberId)?.name ?? 'участнику'}»`;
    const text = `Жалоба на сообщение в совместной игре (комната ${room.code}).\nАвтор: «${author}», ${whom}, ${MOSCOW.format(target.createdAt)} (МСК).\nСообщение: «${target.text ?? ''}»`;
    const [row] = await this.db
      .insert(schema.reports)
      .values({ projectId: room.projectId, snapshotVersionId: room.versionId, roomEventId: target.id, category: category.code, text, reporterIpHash: ipHash, priority: category.priority, slaDueAt: new Date(now.getTime() + REPORT_SLA_HOURS[category.priority] * HOUR_MS) })
      .returning({ id: schema.reports.id });
    await this.moderation?.onRoomMessageReport(row!.id);
    return { id: row!.id, priority: category.priority };
  }

  /** A member who may write: the game goes on and the member plays in it. */
  private async player(room: RoomRow, cookie: string | undefined): Promise<MemberRow> {
    if (room.status !== 'ACTIVE') throw fail(403, 'ROOM_FINISHED', 'Игра завершена — писать уже нельзя.');
    const me = await this.rooms.memberByCookie(room, cookie);
    if (!me) throw fail(403, 'NOT_A_MEMBER', 'Вы не участник этой игры.');
    if (me.status === 'EXCLUDED') throw fail(403, 'EXCLUDED', 'Вас исключили из этой игры.');
    if (me.status !== 'IN_GAME') throw fail(403, 'NOT_IN_GAME', 'Вы вышли из игры — вернитесь в неё, чтобы писать.');
    return me;
  }

  /** A message of the room this member may see: to the feed, to the member or from the member. */
  private async message(room: RoomRow, seq: number, memberId: string): Promise<EventRow | null> {
    if (!Number.isSafeInteger(seq) || seq <= 0) return null;
    const [row] = await this.db.select().from(schema.roomEvents).where(and(eq(schema.roomEvents.roomId, room.id), eq(schema.roomEvents.seq, seq), inArray(schema.roomEvents.kind, ['MESSAGE'])));
    if (!row) return null;
    return row.memberId === null || row.memberId === memberId || row.actorMemberId === memberId ? row : null;
  }
}
