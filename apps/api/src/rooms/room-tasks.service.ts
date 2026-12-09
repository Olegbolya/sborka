import { Inject, Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { type Db, schema } from '@blokum/db';
import { type RoomMemberInfo, type RoomState, type TaskInfo, type TaskView, awardTaskPoints, roomDeadlineAt, taskNote, taskView, zonedToUtc } from '@blokum/engine';
import { type ProjectDocument, createId } from '@blokum/schema';
import { fail } from '../admin/errors.js';
import { DB } from '../tokens.js';
import { RoomRulesService } from './room-rules.service.js';
import { type RoomRow, RoomsService } from './rooms.service.js';

/** AC-25 · the clock of the game as the member's page needs it: the time of the server now, the common deadline and the clock of the game. */
export interface RoomClockView {
  /** The time of the server (ms since 1970): the page corrects its own clock by it, so a clock set wrong on a phone changes nothing. */
  now: number;
  deadlineAt: number | null;
  timeZone: string;
}

/** What the organizer sees of a task: whose it is, and how it was closed. */
export interface RoomTaskRow extends TaskView {
  key: string;
  memberId: string;
  memberName: string;
  doneBy: 'member' | 'organizer' | 'rule' | null;
  variableId: string | null;
}

type TaskRow = typeof schema.roomTasks.$inferSelect;
const DOCS_KEPT = 32;

const infoOf = (t: TaskRow): TaskInfo => ({ id: t.id, key: t.key, memberId: t.memberId, text: t.text, dueAt: t.dueAt?.getTime() ?? null, points: t.points, variableId: t.variableId, selfComplete: t.selfComplete, status: t.status as 'OPEN' | 'DONE' });
const asState = (raw: unknown): RoomState => {
  const s = (raw ?? {}) as Partial<RoomState>;
  return { shared: s.shared ?? {}, members: s.members ?? {} };
};

/**
 * AC-25 · the tasks of a room and its common countdown (ADR-191). The rules give tasks out (`runRoomEvent`); here a member marks their own
 * task done (when the creator allowed it), the organizer marks any, and each paid task gives its points to the variable of the one who did
 * it — under the lock of the room, with a line of the journal. The deadline and the term of a task are the server's: every member gets the
 * time of the server with the deadline, so the countdown is the same for all whatever their own clock says.
 */
@Injectable()
export class RoomTasksService {
  private readonly docs = new Map<string, ProjectDocument>();

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly rooms: RoomsService,
    private readonly rules: RoomRulesService,
  ) {}

  private async doc(versionId: string): Promise<ProjectDocument> {
    const kept = this.docs.get(versionId);
    if (kept) return kept;
    const [v] = await this.db.select({ document: schema.projectVersions.document }).from(schema.projectVersions).where(eq(schema.projectVersions.id, versionId));
    if (!v) throw fail(404, 'NOT_FOUND', 'Такой игры нет.');
    const doc = v.document as unknown as ProjectDocument;
    if (this.docs.size >= DOCS_KEPT) this.docs.delete(this.docs.keys().next().value!);
    this.docs.set(versionId, doc);
    return doc;
  }

  /** The clock of the game for a page: the time now and the deadline of the room. */
  async clock(room: RoomRow, now = new Date()): Promise<RoomClockView> {
    const doc = await this.doc(room.versionId);
    const timeZone = doc.settings.room?.timeZone ?? 'Europe/Moscow';
    return { now: now.getTime(), deadlineAt: roomDeadlineAt(doc.settings.room?.deadline, timeZone, room.startedAt.getTime(), zonedToUtc), timeZone };
  }

  /** The tasks of one member, the open ones first (the nearest term first), then the done. */
  async mine(room: RoomRow, memberId: string, now = new Date()): Promise<TaskView[]> {
    const rows = await this.db.select().from(schema.roomTasks).where(and(eq(schema.roomTasks.roomId, room.id), eq(schema.roomTasks.memberId, memberId)));
    return rows
      .map((r) => taskView(infoOf(r), now.getTime()))
      .sort((a, b) => Number(a.status === 'DONE') - Number(b.status === 'DONE') || (a.dueAt ?? Number.MAX_SAFE_INTEGER) - (b.dueAt ?? Number.MAX_SAFE_INTEGER));
  }

  /** `POST /rooms/{код}/tasks/{id}/complete` · a member marks their own task done, if the task allows it. */
  async complete(code: string, cookie: string | undefined, taskId: string, now = new Date()): Promise<{ task: TaskView }> {
    const room = await this.rooms.roomByCode(code);
    if (room.status !== 'ACTIVE') throw fail(403, 'ROOM_FINISHED', 'Игра завершена — изменить уже ничего нельзя.');
    const me = await this.rooms.memberByCookie(room, cookie);
    if (!me) throw fail(403, 'NOT_A_MEMBER', 'Вы не участник этой игры.');
    if (me.status === 'EXCLUDED') throw fail(403, 'EXCLUDED', 'Вас исключили из этой игры.');
    if (me.status !== 'IN_GAME') throw fail(403, 'NOT_IN_GAME', 'Вы вышли из игры — вернитесь в неё, чтобы играть.');
    return { task: await this.finish(room, taskId, { by: 'member', memberId: me.id }, now) };
  }

  /** `GET …/tasks` · for the organizer: every task of the game, whose it is and how it stands. */
  async panel(userId: string, projectId: string, code: string, now = new Date()): Promise<{ tasks: RoomTaskRow[]; clock: RoomClockView }> {
    const room = await this.rooms.roomOfOwner(userId, projectId, code);
    const members = await this.rooms.membersOf(room.id);
    const names = new Map(members.map((m) => [m.id, m.name]));
    const rows = await this.db.select().from(schema.roomTasks).where(eq(schema.roomTasks.roomId, room.id)).orderBy(schema.roomTasks.createdAt);
    const tasks = rows.map((r) => ({ ...taskView(infoOf(r), now.getTime()), key: r.key, memberId: r.memberId, memberName: names.get(r.memberId) ?? 'Участник', doneBy: (r.doneBy as RoomTaskRow['doneBy']) ?? null, variableId: r.variableId }));
    return { tasks, clock: await this.clock(room, now) };
  }

  /** `POST …/tasks/{id}/complete` · the organizer marks any task done. */
  async completeByOrganizer(userId: string, projectId: string, code: string, taskId: string, now = new Date()): Promise<{ task: TaskView }> {
    const room = await this.rooms.roomOfOwner(userId, projectId, code);
    if (room.status !== 'ACTIVE') throw fail(403, 'ROOM_FINISHED', 'Игра завершена — изменить уже ничего нельзя.');
    return { task: await this.finish(room, taskId, { by: 'organizer', userId }, now) };
  }

  /**
   * The task is closed under the lock of the room: its points go to the member's variable, the journal tells who closed it, and the rules
   * that wait for «Задание выполнено» (and for the change of the variable) run after.
   */
  private async finish(room: RoomRow, taskId: string, who: { by: 'member'; memberId: string } | { by: 'organizer'; userId: string }, now: Date): Promise<TaskView> {
    if (typeof taskId !== 'string' || taskId.length === 0 || taskId.length > 100) throw fail(400, 'INVALID_TASK', 'Такого задания нет.');
    const doc = await this.doc(room.versionId);
    const done = await this.db.transaction(async (tx) => {
      const [locked] = await tx.select({ state: schema.rooms.state, seq: schema.rooms.seq, status: schema.rooms.status }).from(schema.rooms).where(eq(schema.rooms.id, room.id)).for('update');
      if (locked?.status !== 'ACTIVE') throw fail(403, 'ROOM_FINISHED', 'Игра завершена — изменить уже ничего нельзя.');
      const [row] = await tx.select().from(schema.roomTasks).where(and(eq(schema.roomTasks.id, taskId), eq(schema.roomTasks.roomId, room.id))).for('update');
      if (!row) throw fail(404, 'NOT_FOUND', 'Такого задания нет.');
      if (who.by === 'member' && row.memberId !== who.memberId) throw fail(404, 'NOT_FOUND', 'Такого задания нет.');
      if (who.by === 'member' && !row.selfComplete) throw fail(403, 'NOT_SELF_COMPLETE', 'Это задание отмечает организатор — дождитесь, пока он подтвердит.');
      if (row.status === 'DONE') throw fail(409, 'ALREADY_DONE', 'Это задание уже выполнено.');
      const [holder] = await tx.select({ id: schema.roomMembers.id, status: schema.roomMembers.status }).from(schema.roomMembers).where(eq(schema.roomMembers.id, row.memberId));
      const paid = awardTaskPoints(doc.variables, asState(locked.state), infoOf(row), holder ? ({ status: holder.status } as Pick<RoomMemberInfo, 'status'>) : undefined);
      let seq = locked.seq;
      const journal: Array<typeof schema.roomEvents.$inferInsert> = [];
      const actorKind = who.by === 'member' ? 'MEMBER' : 'ORGANIZER';
      const actorMemberId = who.by === 'member' ? who.memberId : null;
      let change: { variableId: string; memberId: string | null } | null = null;
      let state = asState(locked.state);
      if (paid.ok && paid.change) {
        state = paid.state;
        seq += 1;
        change = { variableId: paid.change.variableId, memberId: paid.change.memberId };
        journal.push({ id: createId(), roomId: room.id, seq, kind: 'VARIABLE', actorKind, actorMemberId, variableId: paid.change.variableId, memberId: paid.change.memberId, before: paid.change.before, after: paid.change.after, note: taskNote(row), noteHidden: false, createdAt: now });
      }
      seq += 1;
      const by = who.by === 'member' ? 'отметил(а) сам(а)' : 'отметил организатор';
      const unpaid = !paid.ok ? ` (баллы не начислены: ${paid.error})` : '';
      journal.push({ id: createId(), roomId: room.id, seq, kind: 'TASK', actorKind, actorMemberId, memberId: row.memberId, text: `задание «${row.text}» выполнено — ${by}${unpaid}`, createdAt: now });
      const [updated] = await tx.update(schema.roomTasks).set({ status: 'DONE', doneAt: now, doneBy: who.by, doneById: who.by === 'member' ? who.memberId : who.userId }).where(eq(schema.roomTasks.id, row.id)).returning();
      await tx.insert(schema.roomEvents).values(journal);
      await tx.update(schema.rooms).set({ state, seq }).where(eq(schema.rooms.id, room.id));
      return { task: updated!, change };
    });
    if (done.change) await this.rules.fire(room.id, { kind: 'variableChange', actor: who.by === 'member' ? who.memberId : null, subject: done.change.memberId, variableId: done.change.variableId }, now);
    await this.rules.fire(room.id, { kind: 'taskDone', actor: who.by === 'member' ? who.memberId : null, subject: done.task.memberId, taskKey: done.task.key }, now);
    return taskView(infoOf(done.task), now.getTime());
  }
}
