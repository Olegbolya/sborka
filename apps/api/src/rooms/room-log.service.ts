import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, ne, or } from 'drizzle-orm';
import { type Db, schema } from '@blokum/db';
import { type RoomViewer, roomChangeFor } from '@blokum/engine';
import { type ProjectDocument, createId } from '@blokum/schema';
import { fail } from '../admin/errors.js';
import { DB } from '../tokens.js';
import { ENTRY_TEXT, type NetworkGroup, networkGroups, valueText } from './room-log.js';
import { RoomKeysService } from './room-keys.service.js';
import { type MemberRow, type RoomRow, RoomsService, normalizeName } from './rooms.service.js';

/** B-29 · what the filter of the journal offers; `admin` (roles, tasks, keys, blocks…) is for the organizer only. */
export const LOG_TYPES = ['entries', 'values', 'messages', 'votes', 'stage', 'admin'] as const;
export type LogType = (typeof LOG_TYPES)[number];

export const LOG_LIMIT_DEFAULT = 100;
export const LOG_LIMIT_MAX = 1000;
export const STAGE_MAX = 40;

type EventRow = typeof schema.roomEvents.$inferSelect;

/** One line of the journal as the viewer reads it. */
export interface RoomLogItem {
  key: string;
  at: string;
  type: LogType;
  /** Who did it (the name as the members know it); null — the game itself. */
  who: string | null;
  text: string;
  /** B-27 · a deleted message: the members see only «удалено», the organizer also the text. */
  deleted: boolean;
  /** D-24 · for the organizer only: «ключом: Аня» or «организатор» — in whose name a service member wrote. */
  via: string | null;
  /** D-23 · for the organizer only: the number of the address a simultaneous entry came from; null — not simultaneous. */
  network: number | null;
}

export interface RoomLogPage {
  items: RoomLogItem[];
  /** More lines exist than `limit`: ask again with a bigger one. */
  more: boolean;
  limit: number;
  type: LogType | 'all';
}

export interface RoomArchive extends RoomLogPage {
  stage: { name: string | null; at: string | null };
  /** D-23 · the simultaneous entries by address. */
  groups: Array<NetworkGroup & { names: string[] }>;
  /** The stages the organizer has already named in this game: a quick choice. */
  stages: string[];
}

const SPEAKER = { MEMBER: 'Участник', ORGANIZER: 'Организатор', SERVICE: 'Служебный участник', SYSTEM: 'Система' } as const;
const ADMIN_KINDS = ['ALARM', 'RULE_PROBLEM', 'MEMBER_STATUS', 'ROLE', 'TASK', 'KEY', 'PROFILE_VIEW', 'AVATAR'];

const typeOf = (r: EventRow): LogType => {
  if (r.kind === 'VARIABLE') return 'values';
  if (r.kind === 'MESSAGE') return r.topic === 'VOTE' ? 'votes' : 'messages';
  if (r.kind === 'STAGE') return 'stage';
  return 'admin';
};

/**
 * B-29, D-23 · the journal of a room and the archive of the organizer (ADR-194). One reader for two audiences: the organizer reads
 * everything (hidden values and captions, deleted messages with their text, who wrote with whose key, the entries with the simultaneous
 * ones marked); a member reads only what the creator allowed by the setting of the game «Кто видит журнал» (`settings.room.journal`) — «ключ
 * служебного участника» (a live key) or «все участники» — and only what the member may know anyway: the values the state shows, the
 * chat, the entries, the votes, the stage. The check is on the server: a block in the page is not a right.
 */
@Injectable()
export class RoomLogService {
  private readonly docs = new Map<string, ProjectDocument>();

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly rooms: RoomsService,
    private readonly keys: RoomKeysService,
  ) {}

  /** B-29 · does the setting of the game let this member read the journal? An excluded or departed member never does. */
  async mayRead(room: RoomRow, me: MemberRow): Promise<boolean> {
    if (me.status !== 'IN_GAME' || me.isService || me.blockedAt !== null) return false;
    const doc = await this.doc(room.versionId);
    // The creator's setting of the game decides who reads (the block only shows it on a page).
    const readers = doc.settings.room?.journal ?? 'organizer';
    if (readers === 'organizer') return false;
    if (readers === 'all') return true;
    return (await this.keys.heldBy(room, me)).length > 0;
  }

  /** B-29 · the journal for a member: refused (403) unless the block of the game lets this member read it. */
  async forMember(code: string, cookie: string | undefined, query: { type?: unknown; limit?: unknown }): Promise<RoomLogPage> {
    const room = await this.rooms.roomByCode(code);
    const me = await this.rooms.memberByCookie(room, cookie);
    if (!me) throw fail(403, 'NOT_A_MEMBER', 'Вы не участник этой игры.');
    if (!(await this.mayRead(room, me))) throw fail(403, 'LOG_FORBIDDEN', 'Журнал игры вам не показывают.');
    return this.read(room, { kind: 'member', memberId: me.id }, query);
  }

  /** D-23 · the archive of the organizer: every event and entry, the groups of simultaneous entries, the stage. */
  async archive(userId: string, projectId: string, code: string, query: { type?: unknown; limit?: unknown }): Promise<RoomArchive> {
    const room = await this.rooms.roomOfOwner(userId, projectId, code);
    const page = await this.read(room, { kind: 'organizer' }, query);
    const members = await this.rooms.membersOf(room.id);
    const names = new Map(members.map((m) => [m.id, m.name]));
    const { groups } = await this.networks(room.id);
    const used = await this.db.select({ text: schema.roomEvents.text }).from(schema.roomEvents).where(and(eq(schema.roomEvents.roomId, room.id), eq(schema.roomEvents.kind, 'STAGE'))).orderBy(asc(schema.roomEvents.seq));
    return {
      ...page,
      stage: { name: room.stage, at: room.stageAt?.toISOString() ?? null },
      groups: groups.map((g) => ({ ...g, names: g.memberIds.map((id) => names.get(id) ?? 'участник') })),
      stages: [...new Set(used.flatMap((u) => (u.text ? [u.text.replace(/^Этап: «(.*)»$/, '$1')] : [])))].slice(-12),
    };
  }

  /**
   * D-23 · the organizer names the stage of the game («Знакомство», «Голосование»…) or clears it (empty): the members see it on the page
   * with the next poll, the journal keeps when it changed. The same name again changes nothing.
   */
  async setStage(userId: string, projectId: string, code: string, body: { stage?: unknown }, now = new Date()): Promise<{ stage: string | null; at: string | null }> {
    const room = await this.rooms.roomOfOwner(userId, projectId, code);
    if (body.stage !== null && body.stage !== undefined && typeof body.stage !== 'string') throw fail(400, 'INVALID_STAGE', 'Название этапа — текст.');
    const name = normalizeName(body.stage ?? '');
    if (name.length > STAGE_MAX) throw fail(400, 'INVALID_STAGE', `Название этапа — не длиннее ${STAGE_MAX} знаков.`);
    const next = name === '' ? null : name;
    const result = await this.db.transaction(async (tx) => {
      const [locked] = await tx.select({ seq: schema.rooms.seq, status: schema.rooms.status, stage: schema.rooms.stage, stageAt: schema.rooms.stageAt }).from(schema.rooms).where(eq(schema.rooms.id, room.id)).for('update');
      if (locked?.status !== 'ACTIVE') throw fail(403, 'ROOM_FINISHED', 'Игра завершена — изменить уже ничего нельзя.');
      if (locked.stage === next) return { stage: next, at: locked.stageAt?.toISOString() ?? null };
      const seq = locked.seq + 1;
      await tx.insert(schema.roomEvents).values({ id: createId(), roomId: room.id, seq, kind: 'STAGE', actorKind: 'ORGANIZER', text: next === null ? 'Этап игры снят' : `Этап: «${next}»`, createdAt: now });
      await tx.update(schema.rooms).set({ stage: next, stageAt: next === null ? null : now, seq }).where(eq(schema.rooms.id, room.id));
      return { stage: next, at: next === null ? null : now.toISOString() };
    });
    return result;
  }

  // ── Inside ──────────────────────────────────────────────────────────────

  private async read(room: RoomRow, viewer: RoomViewer, query: { type?: unknown; limit?: unknown }): Promise<RoomLogPage> {
    const organizer = viewer.kind === 'organizer';
    const wanted = (LOG_TYPES as readonly string[]).includes(String(query.type)) ? (query.type as LogType) : null;
    // A member never asks for the organizer's own kind of lines.
    const type = wanted === 'admin' && !organizer ? null : wanted;
    const limit = Math.max(1, Math.min(LOG_LIMIT_MAX, Math.floor(Number(query.limit)) || LOG_LIMIT_DEFAULT));
    const doc = await this.doc(room.versionId);
    const defs = new Map(doc.variables.map((v) => [v.id, v]));
    const members = await this.rooms.membersOf(room.id);
    const names = new Map(members.map((m) => [m.id, m.name]));
    const mine = viewer.kind === 'member' ? viewer.memberId : null;

    const kinds = this.kindsFor(type, organizer);
    const rows = kinds.length === 0
      ? []
      : await this.db
          .select()
          .from(schema.roomEvents)
          .where(
            and(
              eq(schema.roomEvents.roomId, room.id),
              inArray(schema.roomEvents.kind, kinds),
              // A personal message is for its addressee and its author; the chat is for all; the organizer reads everything.
              organizer ? undefined : or(ne(schema.roomEvents.kind, 'MESSAGE'), isNull(schema.roomEvents.memberId), eq(schema.roomEvents.memberId, mine!), eq(schema.roomEvents.actorMemberId, mine!)),
            ),
          )
          .orderBy(desc(schema.roomEvents.seq))
          // A line may be dropped below (a value the viewer may not see): a margin keeps the page full.
          .limit(limit + 1 + (organizer ? 0 : 200));
    const entryRows = type === null || type === 'entries' ? await this.db.select().from(schema.roomEntries).where(eq(schema.roomEntries.roomId, room.id)).orderBy(desc(schema.roomEntries.createdAt), desc(schema.roomEntries.id)).limit(limit + 1) : [];
    const { networkOf } = organizer && entryRows.length > 0 ? await this.networks(room.id) : { networkOf: new Map<string, number>() };

    const items: Array<RoomLogItem & { order: number }> = [];
    for (const r of rows) {
      const item = this.eventItem(r, viewer, defs, names);
      // The chat and the votes are both lines of `MESSAGE`: the filter tells them apart by the line made of it.
      if (item && (type === null || item.type === type)) items.push({ ...item, order: r.createdAt.getTime() });
    }
    for (const e of entryRows) {
      const who = names.get(e.memberId) ?? 'участник';
      items.push({ key: `e:${e.id}`, at: e.createdAt.toISOString(), type: 'entries', who, text: `${who} ${ENTRY_TEXT[e.kind] ?? e.kind}`, deleted: false, via: null, network: organizer ? (networkOf.get(e.id) ?? null) : null, order: e.createdAt.getTime() });
    }
    items.sort((a, b) => b.order - a.order || (a.key < b.key ? 1 : -1));
    const shown = items.slice(0, limit).map(({ order: _order, ...item }) => item);
    return { items: shown, more: items.length > limit, limit, type: type ?? 'all' };
  }

  /** The kinds of `room_events` the filter asks for; for a member the lines of the organizer's own are never among them. */
  private kindsFor(type: LogType | null, organizer: boolean): string[] {
    const all: Record<LogType, string[]> = { values: ['VARIABLE'], messages: ['MESSAGE'], votes: ['MESSAGE'], stage: ['STAGE'], admin: ADMIN_KINDS, entries: [] };
    if (type !== null) return organizer || type !== 'admin' ? all[type] : [];
    return ['VARIABLE', 'MESSAGE', 'STAGE', ...(organizer ? ADMIN_KINDS : [])];
  }

  private eventItem(r: EventRow, viewer: RoomViewer, defs: Map<string, ProjectDocument['variables'][number]>, names: Map<string, string>): RoomLogItem | null {
    const organizer = viewer.kind === 'organizer';
    const type = typeOf(r);
    if (type === 'admin' && !organizer) return null;
    const speaker = r.actorMemberId ? (names.get(r.actorMemberId) ?? SPEAKER[r.actorKind as keyof typeof SPEAKER]) : (r.ruleId ? 'Правило игры' : SPEAKER[r.actorKind as keyof typeof SPEAKER]);
    const base = { key: `v:${r.id}`, at: r.createdAt.toISOString(), type, deleted: false, via: null as string | null, network: null as number | null };
    if (r.kind === 'MESSAGE') {
      const deleted = r.deletedAt !== null;
      const to = r.memberId ? ` → ${names.get(r.memberId) ?? 'участнику'}` : '';
      const via = organizer && r.viaMemberId ? (r.viaMemberId === 'organizer' ? 'организатор' : `ключом: ${names.get(r.viaMemberId) ?? 'игрок'}`) : null;
      // B-27 · for the members a deleted message is only a trace; the organizer still reads what it said.
      const text = deleted && !organizer ? 'сообщение удалено' : (r.text ?? '');
      return { ...base, who: r.topic === 'VOTE' ? null : speaker, text: r.topic === 'VOTE' ? text : `${to === '' ? '' : `${to.trim()}: `}${text}`, deleted, via };
    }
    if (r.kind === 'STAGE') return { ...base, who: speaker, text: r.text ?? '' };
    if (r.kind === 'VARIABLE') {
      const def = defs.get(r.variableId ?? '');
      const change = roomChangeFor(def, { variableId: r.variableId ?? '', memberId: r.memberId, before: r.before as never, after: r.after as never, note: r.note, noteHidden: r.noteHidden }, viewer);
      if (!change || !def) return null;
      const whose = r.memberId ? ` (${names.get(r.memberId) ?? 'участник'})` : '';
      const moved = change.valueHidden ? 'значение скрыто' : `${valueText(change.before)} → ${valueText(change.after)}`;
      const why = change.note !== null ? `, за что: ${change.note}` : change.noteHidden ? ', за что: скрыто' : '';
      return { ...base, who: speaker, text: `«${def.name}»${whose}: ${moved}${why}` };
    }
    // PL-30 · the cards that were opened and the photos that were changed: no text of their own, said here in Russian.
    if (r.kind === 'PROFILE_VIEW') return { ...base, who: speaker, text: `открыл(а) карточку «${r.memberId ? (names.get(r.memberId) ?? 'участника') : 'участника'}»` };
    if (r.kind === 'AVATAR') return { ...base, who: speaker, text: r.after === 'removed' ? 'убрал(а) своё фото' : 'сменил(а) своё фото' };
    // The organizer's own lines: «Аня: Ключ выдан», what a rule could not do.
    const person = r.memberId ? `${names.get(r.memberId) ?? 'Участник'}: ` : '';
    return { ...base, who: speaker, text: `${person}${r.text ?? ''}` };
  }

  private async networks(roomId: string): Promise<{ groups: NetworkGroup[]; networkOf: Map<string, number> }> {
    const rows = await this.db.select().from(schema.roomEntries).where(and(eq(schema.roomEntries.roomId, roomId), inArray(schema.roomEntries.kind, ['JOINED', 'RETURNED']))).orderBy(asc(schema.roomEntries.createdAt)).limit(5000);
    return networkGroups(rows.map((e) => ({ id: e.id, memberId: e.memberId, kind: e.kind, ipHash: e.ipHash, at: e.createdAt })));
  }

  private async doc(versionId: string): Promise<ProjectDocument> {
    const kept = this.docs.get(versionId);
    if (kept) return kept;
    const [v] = await this.db.select({ document: schema.projectVersions.document }).from(schema.projectVersions).where(eq(schema.projectVersions.id, versionId));
    if (!v) throw fail(404, 'NOT_FOUND', 'Такой игры нет.');
    const doc = v.document as unknown as ProjectDocument;
    if (this.docs.size >= 32) this.docs.delete(this.docs.keys().next().value!);
    this.docs.set(versionId, doc);
    return doc;
  }
}
