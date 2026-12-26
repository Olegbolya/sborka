import { type HeldKey, RoomKeysService } from './room-keys.service.js';
import { RoomLogService } from './room-log.service.js';
import { BoardService } from '../board/board.service.js';
import { randomInt } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { and, count, desc, eq, gt, gte, inArray } from 'drizzle-orm';
import { type Db, schema } from '@blokum/db';
import { type RoomChangeView, type RoomState, type RoomValues, type RoomViewer, type Rng, type VariableValue, type RoleView, type TaskView, applyRoomAction, roleView, roomChangeFor, roomValuesFor, visibleRoles } from '@blokum/engine';
import { type ProjectDocument, type Variable, createId } from '@blokum/schema';
import { fail } from '../admin/errors.js';
import { PlayService } from '../play/play.service.js';
import { DB } from '../tokens.js';
import { RoomRulesService } from './room-rules.service.js';
import { type RoomClockView, RoomTasksService } from './room-tasks.service.js';
import { type RoomVoteView, RoomVotesService } from './room-votes.service.js';
import { type MemberRow, type RoomRow, RoomsService } from './rooms.service.js';

/** PL-28 · the answer of `state` is cut to this size: the oldest events go first, the values always stay. */
export const STATE_MAX_BYTES = 50_000;
/** PL-28 · the same question of the same member within a second gets the same answer (a crowd polling every 3 s). */
export const STATE_CACHE_MS = 1000;
/** The events of one answer at most; the next poll asks from the last of them. */
const EVENTS_PER_ANSWER = 200;
/** A member's rules change room variables at most this often (a stuck rule or a script must not flood the journal). */
export const ACTS_PER_WINDOW = 30;
export const ACT_WINDOW_MS = 10_000;
const DOCS_KEPT = 32;
const CACHE_KEPT = 2000;

/** Who changed a value, as the journal shows it (VR-06). */
export type RoomActorKind = 'MEMBER' | 'ORGANIZER' | 'SERVICE' | 'SYSTEM';

export interface RoomVariableEventView extends RoomChangeView {
  seq: number;
  at: string;
  kind: 'VARIABLE';
  actor: { kind: RoomActorKind; memberId: string | null; name: string | null };
}

/**
 * AC-23, B-27 · a message of a rule or of a member: to the feed (`to` null) — seen by all; personal — by its addressee, its author and the
 * organizer only. `replyTo` — the message it answers (`text` null: that one was deleted). `deleted` — only the organizer gets such a one.
 */
export interface RoomMessageView {
  seq: number;
  at: string;
  kind: 'MESSAGE';
  from: { kind: RoomActorKind; memberId: string | null; name: string };
  to: string | null;
  text: string;
  replyTo: { seq: number; name: string; text: string | null } | null;
  deleted: boolean;
  /** AC-23, TPL-05 · the button under a message of a rule: `/t/{slug}`, shown only to the member who may read the message. */
  link?: { slug: string; label: string };
  /** D-24 · for the organizer only: in whose name a service member wrote — «ключом: <имя>» or the organizer. null — a rule or a member's own. */
  via?: string | null;
}

/** B-27 · the author deleted a message: the members drop it, the organizer's journal shows who and when. */
export interface RoomMessageDeletedView {
  seq: number;
  at: string;
  kind: 'MESSAGE_DELETED';
  target: number;
  by: string;
}

/** For the organizer only: the rules were stopped (too many runs — a loop) or a rule could not do something. */
export interface RoomNoticeView {
  seq: number;
  at: string;
  kind: 'ALARM' | 'RULE_PROBLEM' | 'MEMBER_STATUS' | 'ROLE' | 'TASK' | 'KEY';
  text: string;
}

export type RoomEventView = RoomVariableEventView | RoomMessageView | RoomMessageDeletedView | RoomNoticeView;

/** Who speaks in a message, as the members see it. */
const SPEAKER: Record<RoomActorKind, string> = { MEMBER: 'Участник', ORGANIZER: 'Организатор', SERVICE: 'Служебный участник', SYSTEM: 'Система' };

export interface RoomStateAnswer {
  seq: number;
  status: 'ACTIVE' | 'FINISHED';
  me: { id: string; status: 'IN_GAME' | 'LEFT' | 'EXCLUDED' };
  /** With `since` = 0 — every value the member may see; later — only those changed since then. */
  values: RoomValues;
  events: RoomEventView[];
  /** Older events did not fit in the answer: the journal of the organizer has them all. */
  truncated: boolean;
  /** B-28 · the votes of the game as this member sees them (always whole: a few lines). */
  votes: RoomVoteView[];
  /** AC-21 · the roles this member knows: their own (a secret one too) and the ones of others that are explicit or were revealed. Never a secret role of another member. */
  roles: { mine: RoleView | null; others: Array<{ memberId: string; role: RoleView }> };
  /** AC-25 · the tasks of this member (nobody else's) and the clock of the game: the time of the server and the common deadline. */
  tasks: TaskView[];
  clock: RoomClockView;
  /** D-22 · the table of places of the game (real names, the prize); null — the organizer has not switched it on. Not for an excluded viewer. */
  /** D-24 · the service members this member may write for (a live key); not cached. */
  keys: HeldKey[];
  /** D-23 · the stage of the game the organizer named; null — none. Not cached. */
  stage: string | null;
  /** B-29 · the block «Журнал» of the game lets this member read the journal. Not cached. */
  logAllowed: boolean;
  scores: Awaited<ReturnType<BoardService['roomScores']>>;
}

export interface RoomJournal {
  seq: number;
  variables: Array<{ id: string; name: string; type: Variable['type']; scope: 'shared' | 'member'; public: boolean; hidden: boolean }>;
  values: RoomValues;
  members: Array<{ id: string; name: string }>;
  events: RoomEventView[];
  truncated: boolean;
}

type EventRow = typeof schema.roomEvents.$inferSelect;

/** The secure source of the server (§7.8): a draw of a room is not made by the browser. */
const serverRng = (): Rng => {
  const RANGE = 2 ** 48 - 1;
  const next = () => randomInt(0, RANGE) / RANGE;
  return {
    next,
    int: (min, max) => randomInt(min, max + 1),
    pick: <T>(items: readonly T[]) => items[randomInt(0, items.length)]!,
    shuffle: <T>(items: readonly T[]) => {
      const out = [...items];
      for (let i = out.length - 1; i > 0; i--) {
        const j = randomInt(0, i + 1);
        [out[i], out[j]] = [out[j]!, out[i]!];
      }
      return out;
    },
  };
};

const asState = (raw: unknown): RoomState => {
  const s = (raw ?? {}) as Partial<RoomState>;
  return { shared: (s.shared ?? {}), members: (s.members ?? {}) };
};

/**
 * PL-28, VR-05, VR-06 · the common state of a room (ADR-181): the values of its variables live in the row of the room and change
 * only here, one change at a time under `SELECT … FOR UPDATE`, each written in `room_events`. A member gets only what it may see.
 */
@Injectable()
export class RoomStateService {
  private readonly docs = new Map<string, ProjectDocument>();
  private readonly cache = new Map<string, { at: number; answer: RoomStateAnswer }>();

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly rooms: RoomsService,
    private readonly play: PlayService,
    private readonly rules: RoomRulesService,
    private readonly votes: RoomVotesService,
    private readonly tasks: RoomTasksService,
    private readonly keys: RoomKeysService,
    private readonly log: RoomLogService,
    @Optional() private readonly board?: BoardService,
  ) {}

  /**
   * PL-28 · a rule of the member's passage changes a room variable. The browser names only the place of the action in the rules; the
   * server takes the action from the document of the room's version and works the value out itself.
   */
  async act(code: string, cookie: string | undefined, body: { ruleId?: unknown; path?: unknown }, now = new Date()): Promise<{ seq: number; change: RoomChangeView | null }> {
    const room = await this.rooms.roomByCode(code);
    const me = await this.member(room, cookie);
    if (typeof body.ruleId !== 'string' || body.ruleId.length === 0 || body.ruleId.length > 100 || !Array.isArray(body.path) || body.path.length > 64 || !body.path.every((n) => Number.isInteger(n) && (n as number) >= 0 && (n as number) < 1000)) {
      throw fail(400, 'INVALID_ACTION', 'Неверное действие.');
    }
    const ref = { ruleId: body.ruleId, path: body.path as number[] };
    const doc = await this.doc(room.versionId);
    const result = await this.db.transaction(async (tx) => {
      const [locked] = await tx.select({ state: schema.rooms.state, seq: schema.rooms.seq, status: schema.rooms.status }).from(schema.rooms).where(eq(schema.rooms.id, room.id)).for('update');
      if (locked?.status !== 'ACTIVE') throw fail(403, 'ROOM_FINISHED', 'Игра завершена — изменить уже ничего нельзя.');
      const [recent] = await tx
        .select({ n: count() })
        .from(schema.roomEvents)
        .where(and(eq(schema.roomEvents.roomId, room.id), eq(schema.roomEvents.kind, 'VARIABLE'), eq(schema.roomEvents.actorMemberId, me.id), gte(schema.roomEvents.createdAt, new Date(now.getTime() - ACT_WINDOW_MS))));
      if ((recent?.n ?? 0) >= ACTS_PER_WINDOW) throw fail(429, 'TOO_MANY_REQUESTS', 'Слишком часто — подождите несколько секунд.');
      const applied = applyRoomAction(doc, asState(locked.state), ref, me.id, serverRng());
      if (!applied.ok) throw fail(400, 'ROOM_ACTION_REFUSED', applied.error);
      if (!applied.change) return { seq: locked.seq, change: null };
      const seq = locked.seq + 1;
      await tx.update(schema.rooms).set({ state: applied.state, seq }).where(eq(schema.rooms.id, room.id));
      const c = applied.change;
      await tx.insert(schema.roomEvents).values({ id: createId(), roomId: room.id, seq, kind: 'VARIABLE', actorKind: 'MEMBER', actorMemberId: me.id, ruleId: ref.ruleId, variableId: c.variableId, memberId: c.memberId, before: c.before, after: c.after, note: c.note, noteHidden: c.noteHidden, createdAt: now });
      return { seq, change: c };
    });
    await this.db.update(schema.roomMembers).set({ lastSeenAt: now, awayNotedAt: null }).where(eq(schema.roomMembers.id, me.id));
    // TR-17 · «переменная комнаты изменилась»: the member changed it; for «у каждого своя» it is about the member whose value it is.
    if (result.change) await this.rules.fire(room.id, { kind: 'variableChange', actor: me.id, subject: result.change.memberId, variableId: result.change.variableId }, now);
    const def = doc.variables.find((v) => v.id === result.change?.variableId);
    return { seq: result.seq, change: result.change ? roomChangeFor(def, result.change, { kind: 'member', memberId: me.id }) : null };
  }

  /**
   * PL-28 · `GET /rooms/{код}/state?since=`: what changed after the event `since`, as this member may see it. It is also the poll of the
   * member: it keeps the member «в сети» (PL-29).
   */
  async state(code: string, cookie: string | undefined, sinceRaw: unknown, now = new Date()): Promise<RoomStateAnswer> {
    const room = await this.rooms.roomByCode(code);
    const me = await this.rooms.memberByCookie(room, cookie);
    if (!me) throw fail(403, 'NOT_A_MEMBER', 'Вы не участник этой игры.');
    const since = Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(sinceRaw) || 0)));
    // PL-29 · every poll keeps the member «в сети», also one answered from the cache.
    // TR-17 · a member back after a silence may be «вышел» again later: the mark of the silence is cleared.
    if (room.status === 'ACTIVE' && me.status === 'IN_GAME') await this.db.update(schema.roomMembers).set({ lastSeenAt: now, awayNotedAt: null }).where(eq(schema.roomMembers.id, me.id));
    const key = `${room.id}:${me.id}:${since}`;
    // B-28 · the votes are not kept with the rest: a ballot, a closing and the results show at once, not a second later.
    const votes = await this.votes.viewsFor(room, { kind: 'member', id: me.id, status: me.status }, now);
    // AC-21 · the roles are not kept either: a role dealt or revealed shows at once, and each reader gets only what they may know.
    const roles = await this.rolesFor(room, me.id, me.status === 'EXCLUDED');
    // AC-25 · the tasks and the clock are not kept either: the countdown must come with the time of the server of this very answer.
    const tasks = me.status === 'EXCLUDED' ? [] : await this.tasks.mine(room, me.id, now);
    const clock = await this.tasks.clock(room, now);
    // D-22 · the table is computed by the board service, which keeps its own work cheap; it follows the game at once.
    const scores = me.status === 'EXCLUDED' ? null : ((await this.board?.roomScores(room.projectId).catch(() => null)) ?? null);
    const held = await this.keys.heldBy(room, me);
    // D-23, B-29 · the stage and the right to read the journal follow the organizer at once, like the keys.
    const stage = room.stage;
    const logAllowed = await this.log.mayRead(room, me);
    const hit = this.cache.get(key);
    if (hit && now.getTime() - hit.at < STATE_CACHE_MS && hit.at <= now.getTime()) return { ...hit.answer, votes, roles, tasks, clock, scores, keys: held, stage, logAllowed };
    const viewer: RoomViewer = { kind: 'member', memberId: me.id };
    const status = { id: me.id, status: me.status as RoomStateAnswer['me']['status'] };
    const answer = await this.build(room, viewer, since);
    // AC-24 · an excluded member stays a viewer: the feed (messages, no values of the game) and the results of the votes, nothing more.
    if (me.status === 'EXCLUDED') {
      const events = answer.events.filter((e) => e.kind === 'MESSAGE' || e.kind === 'MESSAGE_DELETED');
      return this.remember(key, now, { seq: answer.seq, status: room.status as RoomStateAnswer['status'], me: status, values: { shared: {}, mine: {}, members: {} }, events, truncated: answer.truncated, votes, roles, tasks, clock, scores, keys: held, stage, logAllowed });
    }
    return this.remember(key, now, { seq: answer.seq, status: room.status as RoomStateAnswer['status'], me: status, values: answer.values, events: answer.events, truncated: answer.truncated, votes, roles, tasks, clock, scores, keys: held, stage, logAllowed });
  }

  /** AC-21 · the roles `memberId` may know: the own role and the explicit or revealed ones of the others; an excluded member knows none. */
  private async rolesFor(room: RoomRow, memberId: string, excluded: boolean): Promise<RoomStateAnswer['roles']> {
    if (excluded) return { mine: null, others: [] };
    const defs = (await this.doc(room.versionId)).settings.room?.roles ?? [];
    if (defs.length === 0) return { mine: null, others: [] };
    const rows = await this.db.select({ id: schema.roomMembers.id, role: schema.roomMembers.role, roleRevealed: schema.roomMembers.roleRevealed, isService: schema.roomMembers.isService, status: schema.roomMembers.status }).from(schema.roomMembers).where(eq(schema.roomMembers.roomId, room.id));
    const holders = rows.map((r) => ({ id: r.id, isService: r.isService, status: r.status as 'IN_GAME' | 'LEFT' | 'EXCLUDED', role: r.role, roleRevealed: r.roleRevealed }));
    const mineDef = defs.find((d) => d.id === holders.find((h) => h.id === memberId)?.role);
    return { mine: mineDef ? roleView(mineDef) : null, others: visibleRoles(defs, holders, memberId).filter((x) => x.memberId !== memberId) };
  }

  /** VR-06 · the organizer's journal: every change, hidden values and captions included, with the names of the members. */
  async journal(userId: string, projectId: string, code: string, sinceRaw: unknown): Promise<RoomJournal> {
    const room = await this.rooms.roomOfOwner(userId, projectId, code);
    const since = Math.max(0, Math.floor(Number(sinceRaw) || 0));
    const doc = await this.doc(room.versionId);
    const members = await this.rooms.membersOf(room.id);
    const built = await this.build(room, { kind: 'organizer' }, since);
    return {
      seq: built.seq,
      variables: doc.variables.flatMap((v) => (v.room ? [{ id: v.id, name: v.name, type: v.type, scope: v.room.scope, public: v.room.public, hidden: v.room.hidden }] : [])),
      values: built.values,
      members: members.map((m) => ({ id: m.id, name: m.name })),
      events: built.events,
      truncated: built.truncated,
    };
  }

  /**
   * VR-06 · the organizer sets a value by hand (a correction, a transfer «от организатора»): it goes through the same lock and the
   * same journal as a change by a rule.
   */
  async setByOrganizer(userId: string, projectId: string, code: string, body: { variableId?: unknown; memberId?: unknown; value?: unknown; note?: unknown }, now = new Date()): Promise<RoomVariableEventView> {
    const room = await this.rooms.roomOfOwner(userId, projectId, code);
    if (room.status !== 'ACTIVE') throw fail(403, 'ROOM_FINISHED', 'Игра завершена — изменить уже ничего нельзя.');
    const doc = await this.doc(room.versionId);
    const def = doc.variables.find((v) => v.id === body.variableId && v.room);
    if (!def?.room) throw fail(400, 'INVALID_VARIABLE', 'Такой переменной комнаты нет.');
    const value = fitValue(def, body.value);
    if (value === null) throw fail(400, 'INVALID_VALUE', 'Значение не подходит к типу переменной.');
    let target: string | null = null;
    if (def.room.scope === 'member') {
      const members = await this.rooms.membersOf(room.id);
      target = members.find((m) => m.id === body.memberId && !m.isService)?.id ?? null;
      if (!target) throw fail(400, 'INVALID_MEMBER', 'Выберите участника — у каждого своё значение.');
    }
    const note = typeof body.note === 'string' && body.note.trim() !== '' ? body.note.trim().slice(0, 200) : null;
    const row = await this.db.transaction(async (tx) => {
      const [locked] = await tx.select({ state: schema.rooms.state, seq: schema.rooms.seq, status: schema.rooms.status }).from(schema.rooms).where(eq(schema.rooms.id, room.id)).for('update');
      // The game may have ended between the first look and the lock: the status is read again under it.
      if (locked?.status !== 'ACTIVE') throw fail(403, 'ROOM_FINISHED', 'Игра завершена — изменить уже ничего нельзя.');
      const state = asState(locked.state);
      const before = (target ? state.members[target]?.[def.id] : state.shared[def.id]) ?? (def.initial);
      const next: RoomState = target ? { shared: state.shared, members: { ...state.members, [target]: { ...(state.members[target] ?? {}), [def.id]: value } } } : { shared: { ...state.shared, [def.id]: value }, members: state.members };
      const seq = locked.seq + 1;
      await tx.update(schema.rooms).set({ state: next, seq }).where(eq(schema.rooms.id, room.id));
      const [inserted] = await tx.insert(schema.roomEvents).values({ id: createId(), roomId: room.id, seq, kind: 'VARIABLE', actorKind: 'ORGANIZER', variableId: def.id, memberId: target, before, after: value, note, noteHidden: false, createdAt: now }).returning();
      return inserted!;
    });
    await this.rules.fire(room.id, { kind: 'variableChange', actor: null, subject: target, variableId: def.id }, now);
    return this.eventView(row, def, { kind: 'organizer' }, new Map(), new Map()) as RoomVariableEventView;
  }

  // ── Inside ──────────────────────────────────────────────────────────────

  /** A member who may change the room: in the game, not excluded, not gone. */
  private async member(room: RoomRow, cookie: string | undefined): Promise<MemberRow> {
    if (room.status !== 'ACTIVE') throw fail(403, 'ROOM_FINISHED', 'Игра завершена — изменить уже ничего нельзя.');
    const me = await this.rooms.memberByCookie(room, cookie);
    if (!me) throw fail(403, 'NOT_A_MEMBER', 'Вы не участник этой игры.');
    if (me.status === 'EXCLUDED') throw fail(403, 'EXCLUDED', 'Вас исключили из этой игры.');
    if (me.status !== 'IN_GAME') throw fail(403, 'NOT_IN_GAME', 'Вы вышли из игры — вернитесь в неё, чтобы играть.');
    return me;
  }

  private async build(room: RoomRow, viewer: RoomViewer, since: number): Promise<{ seq: number; values: RoomValues; events: RoomEventView[]; truncated: boolean }> {
    const doc = await this.doc(room.versionId);
    // The row is read again: the room passed in may be older than the last change.
    const [fresh] = await this.db.select({ state: schema.rooms.state, seq: schema.rooms.seq }).from(schema.rooms).where(eq(schema.rooms.id, room.id));
    const seq = fresh?.seq ?? 0;
    const members = await this.rooms.membersOf(room.id);
    const names = new Map(members.map((m) => [m.id, m.name]));
    const ids = members.filter((m) => !m.isService).map((m) => m.id);
    let values = roomValuesFor(doc.variables, asState(fresh?.state), ids, viewer);
    const rows = since >= seq ? [] : await this.db.select().from(schema.roomEvents).where(and(eq(schema.roomEvents.roomId, room.id), gt(schema.roomEvents.seq, since))).orderBy(desc(schema.roomEvents.seq)).limit(EVENTS_PER_ANSWER + 1);
    let truncated = rows.length > EVENTS_PER_ANSWER;
    const defs = new Map(doc.variables.map((v) => [v.id, v]));
    const quotes = await this.quotes(room.id, rows);
    const events = rows
      .slice(0, EVENTS_PER_ANSWER)
      .reverse()
      .flatMap((r) => {
        const e = this.eventView(r, defs.get(r.variableId ?? ''), viewer, names, quotes);
        return e ? [e] : [];
      });
    if (since > 0) values = onlyChanged(values, rows, viewer.kind === 'member' ? viewer.memberId : null);
    // The answer stays small for a phone on a slow network: the oldest events go first, the values stay whole.
    while (events.length > 0 && Buffer.byteLength(JSON.stringify({ values, events })) > STATE_MAX_BYTES) {
      events.shift();
      truncated = true;
    }
    return { seq, values, events, truncated };
  }

  /** B-27 · one message as this viewer sees it — the answer of a send. */
  async messageView(room: RoomRow, row: EventRow, viewer: RoomViewer): Promise<RoomMessageView | null> {
    const names = new Map((await this.rooms.membersOf(room.id)).map((m) => [m.id, m.name]));
    return this.eventView(row, undefined, viewer, names, await this.quotes(room.id, [row])) as RoomMessageView | null;
  }

  /** B-27 · the messages the messages among `rows` answer, by their number. */
  private async quotes(roomId: string, rows: readonly EventRow[]): Promise<Map<number, EventRow>> {
    const wanted = [...new Set(rows.flatMap((r) => (r.kind === 'MESSAGE' && r.refSeq !== null ? [r.refSeq] : [])))];
    if (wanted.length === 0) return new Map();
    const found = await this.db.select().from(schema.roomEvents).where(and(eq(schema.roomEvents.roomId, roomId), inArray(schema.roomEvents.seq, wanted)));
    return new Map(found.map((r) => [r.seq, r]));
  }

  private eventView(r: EventRow, def: Variable | undefined, viewer: RoomViewer, names: Map<string, string>, quotes: Map<number, EventRow>): RoomEventView | null {
    const base = { seq: r.seq, at: r.createdAt.toISOString() };
    const speaker = (row: EventRow) => (row.actorMemberId ? names.get(row.actorMemberId) : undefined) ?? SPEAKER[row.actorKind as RoomActorKind];
    // A personal message is for its addressee and its author; the organizer reads everything.
    const hiddenFrom = (row: EventRow) => viewer.kind === 'member' && row.memberId !== null && row.memberId !== viewer.memberId && row.actorMemberId !== viewer.memberId;
    if (r.kind === 'MESSAGE') {
      if (hiddenFrom(r)) return null;
      // B-27 · a deleted message is gone for the members; the organizer sees it with the mark «удалено».
      if (r.deletedAt && viewer.kind === 'member') return null;
      const q = r.refSeq !== null ? quotes.get(r.refSeq) : undefined;
      const replyTo = q ? { seq: q.seq, name: speaker(q), text: q.deletedAt && viewer.kind === 'member' ? null : (q.text ?? '') } : null;
      return { ...base, kind: 'MESSAGE', from: { kind: r.actorKind as RoomActorKind, memberId: r.actorMemberId, name: speaker(r) }, to: r.memberId, text: r.text ?? '', replyTo, deleted: r.deletedAt !== null, ...(r.link ? { link: r.link } : {}), ...(viewer.kind === 'organizer' ? { via: r.viaMemberId === null ? null : r.viaMemberId === 'organizer' ? 'организатор' : (names.get(r.viaMemberId) ?? null) } : {}) };
    }
    if (r.kind === 'MESSAGE_DELETED') return hiddenFrom(r) ? null : { ...base, kind: 'MESSAGE_DELETED', target: r.refSeq ?? 0, by: speaker(r) };
    if (r.kind === 'ALARM' || r.kind === 'RULE_PROBLEM' || r.kind === 'MEMBER_STATUS' || r.kind === 'ROLE' || r.kind === 'TASK' || r.kind === 'KEY') return viewer.kind === 'organizer' ? { ...base, kind: r.kind, text: r.kind === 'MEMBER_STATUS' || r.kind === 'ROLE' || r.kind === 'TASK' || r.kind === 'KEY' ? `${(r.memberId ? names.get(r.memberId) : undefined) ?? 'Участник'}: ${r.text ?? ''}` : (r.text ?? '') } : null;
    if (r.kind !== 'VARIABLE') return null;
    const change = roomChangeFor(def, { variableId: r.variableId ?? '', memberId: r.memberId, before: r.before as VariableValue, after: r.after as VariableValue, note: r.note, noteHidden: r.noteHidden }, viewer);
    if (!change) return null;
    return { ...base, kind: 'VARIABLE', actor: { kind: r.actorKind as RoomActorKind, memberId: r.actorMemberId, name: r.actorMemberId ? (names.get(r.actorMemberId) ?? null) : null }, ...change };
  }

  /** The document of the version the room plays: versions never change, so it is kept after the first read. */
  async doc(versionId: string): Promise<ProjectDocument> {
    const kept = this.docs.get(versionId);
    if (kept) return kept;
    const [v] = await this.db.select({ document: schema.projectVersions.document }).from(schema.projectVersions).where(eq(schema.projectVersions.id, versionId));
    if (!v) throw fail(404, 'NOT_FOUND', 'Такой игры нет.');
    const doc = v.document as unknown as ProjectDocument;
    if (this.docs.size >= DOCS_KEPT) this.docs.delete(this.docs.keys().next().value!);
    this.docs.set(versionId, doc);
    return doc;
  }

  private remember(key: string, now: Date, answer: RoomStateAnswer): RoomStateAnswer {
    if (this.cache.size >= CACHE_KEPT) {
      for (const [k, v] of this.cache) if (now.getTime() - v.at >= STATE_CACHE_MS) this.cache.delete(k);
      if (this.cache.size >= CACHE_KEPT) this.cache.delete(this.cache.keys().next().value!);
    }
    this.cache.set(key, { at: now.getTime(), answer });
    return answer;
  }

  /** PL-28 · the project of the room for its member: the version published when the game began, without the key of answers. */
  async playOf(code: string, cookie: string | undefined, proof: { unlock?: string | undefined; age18?: boolean }) {
    const room = await this.rooms.roomByCode(code);
    await this.member(room, cookie);
    await this.play.playable(room.projectId);
    return this.play.openFor(room.projectId, room.versionId, proof);
  }
}

/** With `since` > 0 only the values touched by the events after it are sent. */
function onlyChanged(values: RoomValues, rows: EventRow[], viewerId: string | null): RoomValues {
  const shared = new Set<string>();
  const own = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!r.variableId) continue;
    if (r.memberId) {
      if (!own.has(r.memberId)) own.set(r.memberId, new Set());
      own.get(r.memberId)!.add(r.variableId);
    } else shared.add(r.variableId);
  }
  const pick = (from: Record<string, VariableValue>, keep: Set<string> | undefined) => Object.fromEntries(Object.entries(from).filter(([k]) => keep?.has(k)));
  const members: RoomValues['members'] = {};
  for (const [id, vals] of Object.entries(values.members)) {
    const kept = pick(vals, own.get(id));
    if (Object.keys(kept).length > 0) members[id] = kept;
  }
  return { shared: pick(values.shared, shared), mine: viewerId ? pick(values.mine, own.get(viewerId)) : {}, members };
}

/** A value typed by the organizer, checked against the type of the variable; null — it does not fit. */
function fitValue(def: Variable, raw: unknown): VariableValue | null {
  if (def.type === 'number') return typeof raw === 'number' && Number.isFinite(raw) && Math.abs(raw) <= 1e12 ? raw : null;
  if (def.type === 'text') return typeof raw === 'string' && raw.length <= 1000 ? raw : null;
  if (def.type === 'bool') return typeof raw === 'boolean' ? raw : null;
  return Array.isArray(raw) && raw.length <= 500 && raw.every((x) => (typeof x === 'number' && Number.isFinite(x)) || (typeof x === 'string' && x.length <= 200)) ? (raw as Array<number | string>) : null;
}
