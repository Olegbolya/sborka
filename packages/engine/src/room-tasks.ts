import { type Action, type RoomDeadline, type RoomRole, type Variable } from '@blokum/schema';
import { type RoomChange, type RoomState, roomValue } from './room.js';
import { type RoomMemberInfo } from './room-rules.js';

/**
 * AC-25 · the tasks and the common countdown of a room (ADR-191). Everything is worked out on the server by its clock: the deadline of the
 * room, the term of a task, who gets a task and what a done task gives. Nothing here reads a database or a clock — the caller gives them.
 */

export type TaskAction = Extract<Action, { kind: 'task' }>;

/** A task as the engine needs to know it. */
export interface TaskInfo {
  id: string;
  key: string;
  memberId: string;
  text: string;
  /** The moment the term ends (ms since 1970, UTC); null — no term. */
  dueAt: number | null;
  points: number | null;
  variableId: string | null;
  /** The member may mark the task done by themselves. */
  selfComplete: boolean;
  status: 'OPEN' | 'DONE';
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** A time on the clock of a time zone as a moment in UTC; the caller gives the converter (`zonedToUtc`) so this file stays free of the rules'. */
export type Zoned = (local: string, timeZone: string) => number;

/** The deadline of a room as a moment (ms since 1970, UTC); null when the game has none. */
export function roomDeadlineAt(deadline: RoomDeadline | undefined, timeZone: string, startedAt: number, zoned: Zoned): number | null {
  if (!deadline) return null;
  if (deadline.mode === 'at') return deadline.at ? zoned(deadline.at, timeZone) : null;
  if (deadline.amount === undefined) return null;
  return startedAt + deadline.amount * (deadline.unit === 'hours' ? HOUR : MINUTE);
}

/** The term of a task being given now: the deadline of the room, N minutes or hours from now, a moment, or none. */
export function taskDueAt(a: Pick<TaskAction, 'due' | 'amount' | 'unit' | 'at'>, ctx: { now: number; deadlineAt: number | null; timeZone: string; zoned: Zoned }): number | null {
  if (a.due === 'deadline') return ctx.deadlineAt;
  if (a.due === 'after' && a.amount !== undefined) return ctx.now + a.amount * (a.unit === 'hours' ? HOUR : MINUTE);
  if (a.due === 'at' && a.at) return ctx.zoned(a.at, ctx.timeZone);
  return null;
}

/**
 * Who gets a task: everybody who plays and is in the game, or the member of the event, or the one who did it, or the members with a role.
 * A service member and an excluded one never get a task.
 */
export function taskRecipients(a: Pick<TaskAction, 'to' | 'roleId'>, members: readonly RoomMemberInfo[], event: { actor: string | null; subject: string | null }): string[] {
  const playing = members.filter((m) => !m.isService && m.status === 'IN_GAME');
  if (a.to === 'all') return playing.map((m) => m.id);
  if (a.to === 'role') return playing.filter((m) => m.role && m.role === a.roleId).map((m) => m.id);
  const id = a.to === 'actor' ? event.actor : (event.subject ?? event.actor);
  return playing.filter((m) => m.id === id).map((m) => m.id);
}

/** Whose open tasks a «выполнено» of a rule closes: the member of the event, the one who did it, or everybody who has the task. */
export function taskHolders(who: TaskAction['who'], tasks: readonly TaskInfo[], key: string, event: { actor: string | null; subject: string | null }): TaskInfo[] {
  const open = tasks.filter((t) => t.key === key && t.status === 'OPEN');
  if (who === 'all') return open;
  const id = who === 'actor' ? event.actor : (event.subject ?? event.actor);
  return open.filter((t) => t.memberId === id);
}

/** The text of the task the journal keeps and the points were given for. */
export const taskNote = (task: Pick<TaskInfo, 'text'>): string => `за задание «${task.text.length > 60 ? `${task.text.slice(0, 57)}…` : task.text}»`;

export type Award = { ok: true; state: RoomState; change: RoomChange | null } | { ok: false; error: string };

/**
 * The points of a done task go to the variable of the member who did it (a member's own number). A member who is out of the game is not
 * paid (their numbers are frozen, AC-24); a variable that is not a number of a member's own is refused.
 */
export function awardTaskPoints(variables: readonly Variable[], state: RoomState, task: Pick<TaskInfo, 'memberId' | 'text' | 'points' | 'variableId'>, member: Pick<RoomMemberInfo, 'status'> | undefined): Award {
  if (!task.variableId || !task.points) return { ok: true, state, change: null };
  const def = variables.find((v) => v.id === task.variableId);
  if (!def?.room || def.room.scope !== 'member' || def.type !== 'number') return { ok: false, error: 'Баллы за задание некуда записать: переменная удалена или не числовая «у каждого своя»' };
  if (member?.status === 'EXCLUDED') return { ok: false, error: `Переменная «${def.name}»: участник исключён, его значения заморожены` };
  const before = roomValue(def, state, task.memberId);
  const after = Number(before) + task.points;
  const next: RoomState = { shared: state.shared, members: { ...state.members, [task.memberId]: { ...(state.members[task.memberId] ?? {}), [def.id]: after } } };
  return { ok: true, state: next, change: { variableId: def.id, memberId: task.memberId, before, after, note: taskNote(task), noteHidden: false } };
}

/** What a member sees of a task: the task and where it stands now. `overdue` — the term is over and it is not done. */
export interface TaskView {
  id: string;
  text: string;
  dueAt: number | null;
  points: number | null;
  selfComplete: boolean;
  status: 'OPEN' | 'DONE';
  overdue: boolean;
}

export const taskView = (t: TaskInfo, now: number): TaskView => ({ id: t.id, text: t.text, dueAt: t.dueAt, points: t.points, selfComplete: t.selfComplete, status: t.status, overdue: t.status === 'OPEN' && t.dueAt !== null && now >= t.dueAt });

/** The roles by their names, for the journal of the organizer. */
export const roleNameOf = (roles: readonly RoomRole[], id: string | undefined): string => roles.find((r) => r.id === id)?.name ?? '';
