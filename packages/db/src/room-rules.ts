import { randomInt } from 'node:crypto';
import { and, count, desc, eq, gte, isNull, lt, sql } from 'drizzle-orm';
import { type RoomEvent, type RoomJob, type RoomMemberInfo, type RoomState, type Rng, type TaskInfo, allRules, roomDeadlineAt, zonedToUtc, isRoomRule, jobsAfterEvent, playersInGame, roomRulesFor, roomRunKey, runRoomRule } from '@blokum/engine';
import { type ProjectDocument, createId } from '@blokum/schema';
import { type Db } from './client.js';
import * as schema from './schema/index.js';

/**
 * TR-17, TR-19, AC-23 · the server runs the rules of a room (ADR-183). The API runs them on the events it sees (a member joined, left,
 * opened a card, changed a value), the worker — on the jobs of time and on presence. Both come here, so a run is the same wherever it
 * starts: under the lock of the room, each change and message written in the journal, each run counted against the limit.
 */

/** The queue of the jobs of time of the rooms (TR-19): BullMQ keeps a delayed job in Redis, so it outlives a restart of the worker. */
export const ROOM_SCHEDULE_QUEUE = 'room-schedule';
export const ROOM_SCHEDULE_JOB = 'room-time';
/** The protection from a loop: the rules of one room run at most this often a minute, then stop and the organizer is told. */
export const ROOM_RUNS_PER_MINUTE = 100;
const MINUTE = 60_000;
/** PL-29 · «в сети» — a poll in the last 15 s; «вышел из игры» — none for 2 min. */
export const ROOM_ONLINE_MS = 15_000;
export const ROOM_GONE_MS = 120_000;

export interface RoomJobData extends RoomJob {
  roomId: string;
}

/** TR-19 · the id of a job: the room, the rule and the moment — the same job is put once, however often it is asked for. */
export const roomJobId = (job: RoomJobData): string => `${job.roomId}-${job.ruleId}-${job.at}`;

/** Where the jobs of time go: the API and the worker give their queue. */
export type RoomJobSink = (jobs: RoomJobData[]) => Promise<void>;

/** The secure source of the server (§7.8): a draw of a room is not made by the browser. */
export function serverRng(): Rng {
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
}

const asState = (raw: unknown): RoomState => {
  const s = (raw ?? {}) as Partial<RoomState>;
  return { shared: s.shared ?? {}, members: s.members ?? {} };
};

export interface RoomRunOutcome {
  /** Runs of rules made by this event and by the changes they made. */
  ran: number;
  /** «Через N от события» set by the events: the caller puts them in its queue. */
  jobs: RoomJobData[];
  /** The limit of runs was reached: the rules stopped and the organizer was told. */
  stopped: boolean;
}

const withRules = new Map<string, boolean>();

/** Does the published version have rules of the room: versions never change, so the answer is kept. */
async function hasRoomRules(db: Db, versionId: string): Promise<boolean> {
  const kept = withRules.get(versionId);
  if (kept !== undefined) return kept;
  const [v] = await db.select({ document: schema.projectVersions.document }).from(schema.projectVersions).where(eq(schema.projectVersions.id, versionId));
  const doc = v?.document as unknown as ProjectDocument | undefined;
  const has = doc ? [...allRules(doc)].some((r) => r.enabled && isRoomRule(r)) : false;
  if (withRules.size >= 256) withRules.delete(withRules.keys().next().value!);
  withRules.set(versionId, has);
  return has;
}

const actorKindOf = (from: 'service' | 'organizer' | 'system'): string => (from === 'service' ? 'SERVICE' : from === 'organizer' ? 'ORGANIZER' : 'SYSTEM');

/**
 * TR-17, TR-19 · an event of a room wakes its rules. A change a rule makes is an event too, so one rule can start another; the chain is
 * stopped by the limit of runs a minute, not by its length. `at` — the moment of a job of time: that run happens once per moment.
 */
export async function runRoomEvent(db: Db, roomId: string, event: RoomEvent, opts: { now?: Date; rng?: Rng; at?: number } = {}): Promise<RoomRunOutcome> {
  const now = opts.now ?? new Date();
  const rng = opts.rng ?? serverRng();
  // Most games have no rules of the room: then nothing is locked.
  const [head] = await db.select({ versionId: schema.rooms.versionId }).from(schema.rooms).where(eq(schema.rooms.id, roomId));
  if (!head || !(await hasRoomRules(db, head.versionId))) return { ran: 0, jobs: [], stopped: false };
  return db.transaction(async (tx) => {
    const [room] = await tx.select().from(schema.rooms).where(eq(schema.rooms.id, roomId)).for('update');
    if (room?.status !== 'ACTIVE') return { ran: 0, jobs: [], stopped: false };
    const [version] = await tx.select({ document: schema.projectVersions.document }).from(schema.projectVersions).where(eq(schema.projectVersions.id, room.versionId));
    if (!version) return { ran: 0, jobs: [], stopped: false };
    const doc = version.document as unknown as ProjectDocument;
    const rows = await tx.select().from(schema.roomMembers).where(eq(schema.roomMembers.roomId, roomId));
    const members: RoomMemberInfo[] = rows.map((m) => ({ id: m.id, name: m.name, status: m.status as RoomMemberInfo['status'], isService: m.isService, serviceRef: m.serviceRef, role: m.role, roleRevealed: m.roleRevealed }));
    const roles = doc.settings.room?.roles ?? [];
    const timeZone = doc.settings.room?.timeZone ?? 'Europe/Moscow';
    // AC-25 · the deadline of the room and the tasks the members have: the rules read them, the run writes the ones it gives or closes.
    const deadlineAt = roomDeadlineAt(doc.settings.room?.deadline, timeZone, room.startedAt.getTime(), zonedToUtc);
    const taskRows = await tx.select().from(schema.roomTasks).where(eq(schema.roomTasks.roomId, roomId));
    const tasks: TaskInfo[] = taskRows.map((t) => ({ id: t.id, key: t.key, memberId: t.memberId, text: t.text, dueAt: t.dueAt?.getTime() ?? null, points: t.points, variableId: t.variableId, selfComplete: t.selfComplete, status: t.status as 'OPEN' | 'DONE' }));
    const [recent] = await tx.select({ n: count() }).from(schema.roomRuleRuns).where(and(eq(schema.roomRuleRuns.roomId, roomId), gte(schema.roomRuleRuns.createdAt, new Date(now.getTime() - MINUTE))));
    let runs = recent?.n ?? 0;
    let state = asState(room.state);
    let seq = room.seq;
    let ran = 0;
    let stopped = false;
    const jobs: RoomJobData[] = [];
    const queue: RoomEvent[] = [event.kind === 'joined' ? { ...event, players: playersInGame(members) } : event];
    const journal: Array<typeof schema.roomEvents.$inferInsert> = [];
    const write = (row: Omit<typeof schema.roomEvents.$inferInsert, 'id' | 'roomId' | 'seq' | 'createdAt'>) => {
      seq += 1;
      journal.push({ id: createId(), roomId, seq, createdAt: now, ...row });
    };
    outer: while (queue.length > 0) {
      const e = queue.shift()!;
      for (const job of jobsAfterEvent(doc, e, now.getTime())) jobs.push({ roomId, ...job });
      for (const rule of roomRulesFor(doc, e)) {
        if (runs >= ROOM_RUNS_PER_MINUTE) {
          stopped = true;
          break outer;
        }
        const key = roomRunKey(rule, e, opts.at ?? null);
        const inserted = await tx.insert(schema.roomRuleRuns).values({ id: createId(), roomId, ruleId: rule.id, key, createdAt: now }).onConflictDoNothing().returning({ id: schema.roomRuleRuns.id });
        if (inserted.length === 0) continue;
        runs += 1;
        ran += 1;
        const result = runRoomRule({ doc, rule, event: e, state, members, rng, roles, now: now.getTime(), timeZone, deadlineAt, tasks });
        state = result.state;
        for (const c of result.changes) write({ kind: 'VARIABLE', actorKind: 'SYSTEM', ruleId: c.ruleId, variableId: c.variableId, memberId: c.memberId, before: c.before, after: c.after, note: c.note, noteHidden: c.noteHidden });
        for (const m of result.messages) write({ kind: 'MESSAGE', actorKind: actorKindOf(m.from), actorMemberId: m.speakerId, ruleId: m.ruleId, memberId: m.to, text: m.text, ...(m.link ? { link: m.link } : {}) });
        // AC-24 · an exclusion or a return of a rule: the status of the member is written here, under the lock, and the journal tells it.
        for (const st of result.statuses) {
          await tx.update(schema.roomMembers).set({ status: st.status, leftAt: null }).where(and(eq(schema.roomMembers.id, st.memberId), eq(schema.roomMembers.roomId, roomId)));
          const m = members.find((x) => x.id === st.memberId);
          if (m) m.status = st.status;
          write({ kind: 'MEMBER_STATUS', actorKind: 'SYSTEM', ruleId: rule.id, memberId: st.memberId, text: st.status === 'EXCLUDED' ? 'Исключён из игры правилом' : 'Возвращён в игру правилом' });
        }
        // AC-21 · a role dealt, given or revealed by a rule: written here under the lock; the journal tells it to the organizer only.
        for (const ro of result.roles) {
          await tx.update(schema.roomMembers).set({ role: ro.role, roleRevealed: ro.revealed }).where(and(eq(schema.roomMembers.id, ro.memberId), eq(schema.roomMembers.roomId, roomId)));
          const m = members.find((x) => x.id === ro.memberId);
          if (m) {
            m.role = ro.role;
            m.roleRevealed = ro.revealed;
          }
          const roleName = roles.find((x) => x.id === ro.role)?.name;
          write({ kind: 'ROLE', actorKind: 'SYSTEM', ruleId: rule.id, memberId: ro.memberId, text: ro.how === 'reveal' ? `роль «${roleName ?? ''}» раскрыта всем` : roleName ? `получил(а) роль «${roleName}»` : 'роль снята' });
        }
        // AC-25 · a task given or done by a rule: written here under the lock, the journal tells it to the organizer only.
        for (const tk of result.tasks) {
          if (tk.op === 'issue') {
            const row = { id: createId(), roomId, key: tk.key, memberId: tk.memberId, text: tk.text, dueAt: tk.dueAt === null ? null : new Date(tk.dueAt), points: tk.points, variableId: tk.variableId, selfComplete: tk.selfComplete, status: 'OPEN', createdAt: now };
            const put = await tx.insert(schema.roomTasks).values(row).onConflictDoNothing().returning({ id: schema.roomTasks.id });
            if (put.length === 0) continue;
            tasks.push({ id: row.id, key: tk.key, memberId: tk.memberId, text: tk.text, dueAt: tk.dueAt, points: tk.points, variableId: tk.variableId, selfComplete: tk.selfComplete, status: 'OPEN' });
            write({ kind: 'TASK', actorKind: 'SYSTEM', ruleId: rule.id, memberId: tk.memberId, text: `получил(а) задание «${tk.text}»` });
          } else {
            const t = tasks.find((x) => x.key === tk.key && x.memberId === tk.memberId && x.status === 'OPEN');
            if (!t) continue;
            t.status = 'DONE';
            await tx.update(schema.roomTasks).set({ status: 'DONE', doneAt: now, doneBy: 'rule' }).where(eq(schema.roomTasks.id, t.id));
            write({ kind: 'TASK', actorKind: 'SYSTEM', ruleId: rule.id, memberId: tk.memberId, text: `задание «${tk.text}» отмечено выполненным правилом` });
          }
        }
        if (result.problems.length > 0) write({ kind: 'RULE_PROBLEM', actorKind: 'SYSTEM', ruleId: rule.id, text: `Правило «${rule.name ?? rule.id}»: ${result.problems.join('; ')}`.slice(0, 1000) });
        queue.push(...result.events);
      }
    }
    if (stopped) {
      // One alarm a minute is enough: the organizer sees it in the game panel until the rules are fixed.
      const [last] = await tx.select({ at: schema.roomEvents.createdAt }).from(schema.roomEvents).where(and(eq(schema.roomEvents.roomId, roomId), eq(schema.roomEvents.kind, 'ALARM'))).orderBy(desc(schema.roomEvents.seq)).limit(1);
      if (!last || now.getTime() - last.at.getTime() >= MINUTE) {
        write({ kind: 'ALARM', actorKind: 'SYSTEM', text: `Правила игры сработали ${ROOM_RUNS_PER_MINUTE} раз за минуту — похоже, они запускают друг друга по кругу. Новые срабатывания остановлены на минуту: проверьте правила комнаты в редакторе.` });
      }
    }
    if (journal.length > 0) {
      await tx.insert(schema.roomEvents).values(journal);
      await tx.update(schema.rooms).set({ state, seq }).where(eq(schema.rooms.id, roomId));
    }
    return { ran, jobs, stopped };
  });
}

/**
 * TR-17, PL-29 · what the rules learn from silence: a member with no poll for 2 min «вышел из игры» (once, until the next poll), and a
 * room where every member in the game is «в сети» — «все в сети» (once, until someone goes quiet). The worker asks every few seconds.
 */
export async function sweepRoomPresence(db: Db, sink: RoomJobSink, now = new Date()): Promise<number> {
  let events = 0;
  const gone = await db
    .update(schema.roomMembers)
    .set({ awayNotedAt: now })
    .where(and(eq(schema.roomMembers.status, 'IN_GAME'), eq(schema.roomMembers.isService, false), isNull(schema.roomMembers.awayNotedAt), lt(schema.roomMembers.lastSeenAt, new Date(now.getTime() - ROOM_GONE_MS)), sql`${schema.roomMembers.roomId} in (select id from rooms where status = 'ACTIVE')`))
    .returning({ id: schema.roomMembers.id, roomId: schema.roomMembers.roomId });
  if (gone.length > 0) await db.insert(schema.roomEntries).values(gone.map((m) => ({ id: createId(), roomId: m.roomId, memberId: m.id, kind: 'AWAY', ipHash: null, createdAt: now })));
  for (const m of gone) {
    const out = await runRoomEvent(db, m.roomId, { kind: 'left', actor: m.id, subject: m.id }, { now });
    await sink(out.jobs);
    events += 1;
  }
  const online = new Date(now.getTime() - ROOM_ONLINE_MS);
  const rooms = await db
    .select({
      id: schema.rooms.id,
      allOnline: schema.rooms.allOnline,
      players: sql<number>`count(${schema.roomMembers.id}) filter (where ${schema.roomMembers.status} = 'IN_GAME' and not ${schema.roomMembers.isService})`.mapWith(Number),
      here: sql<number>`count(${schema.roomMembers.id}) filter (where ${schema.roomMembers.status} = 'IN_GAME' and not ${schema.roomMembers.isService} and ${schema.roomMembers.lastSeenAt} >= ${online})`.mapWith(Number),
    })
    .from(schema.rooms)
    .innerJoin(schema.roomMembers, eq(schema.roomMembers.roomId, schema.rooms.id))
    .where(eq(schema.rooms.status, 'ACTIVE'))
    .groupBy(schema.rooms.id, schema.rooms.allOnline);
  for (const r of rooms) {
    const all = r.players > 0 && r.here === r.players;
    if (all === r.allOnline) continue;
    // The flag is changed only from what it was: two workers do not tell the same «все в сети» twice.
    const changed = await db.update(schema.rooms).set({ allOnline: all }).where(and(eq(schema.rooms.id, r.id), eq(schema.rooms.allOnline, r.allOnline))).returning({ id: schema.rooms.id });
    if (!all || changed.length === 0) continue;
    const out = await runRoomEvent(db, r.id, { kind: 'allOnline', actor: null, subject: null }, { now });
    await sink(out.jobs);
    events += 1;
  }
  return events;
}
