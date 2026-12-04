import { type Variable } from '@blokum/schema';
import { type VariableValue } from './flow/conditions.js';
import { type Rng } from './random.js';
import { applyVariableOp } from './runtime/runtime.js';
import { type RoomActionRef, type RulesDoc, actionAt } from './room-refs.js';

export * from './room-refs.js';

/**
 * VR-05, VR-06, PL-28 · the variables of a room («Совместная игра», §17, ADR-181). A variable with `room` is not changed in the
 * browser: the runtime reports the action that would change it (its place in the rules, never a value), the server finds the same
 * action in the published document, works the change out here under the lock of the room and writes it in the journal. What each
 * member is shown of the values and the journal is decided here too, so the filter is the same everywhere it is applied.
 */

/** The values a room keeps: the shared ones and each member's own. */
export interface RoomState {
  shared: Record<string, VariableValue>;
  members: Record<string, Record<string, VariableValue>>;
}

export const emptyRoomState = (): RoomState => ({ shared: {}, members: {} });

/** The value of a room variable: the shared one, or the one of a member; the starting value until it was first changed. */
export function roomValue(def: Variable, state: RoomState, memberId: string | null): VariableValue {
  const kept = def.room?.scope === 'member' ? (memberId ? state.members[memberId]?.[def.id] : undefined) : state.shared[def.id];
  return structuredClone(kept ?? def.initial);
}

/** One change of a room variable, as the journal keeps it (VR-06). */
export interface RoomChange {
  variableId: string;
  /** Whose value changed: the member for «у каждого своя», null for a shared one. */
  memberId: string | null;
  before: VariableValue;
  after: VariableValue;
  note: string | null;
  noteHidden: boolean;
}

export type RoomApply = { ok: true; change: RoomChange | null; state: RoomState } | { ok: false; error: string };

/**
 * The server's side of an «Изменить переменную» of a room: the action is taken from the document by its place, so the browser can
 * ask for a change but never say what the value becomes. `change` is null when the value stays the same (nothing to write).
 */
export function applyRoomAction(doc: RulesDoc & { variables: Variable[] }, state: RoomState, ref: RoomActionRef, memberId: string, rng: Rng): RoomApply {
  const action = actionAt(doc, ref);
  if (!action) return { ok: false, error: 'Такого действия в сборке нет' };
  const def = doc.variables.find((v) => v.id === action.variableId);
  if (!def?.room) return { ok: false, error: 'Это не переменная комнаты' };
  const target = def.room.scope === 'member' ? memberId : null;
  // «Случайный элемент списка» reads a list by id: the room's values, the member's own, then the starting values of the rest.
  const vars: Record<string, VariableValue> = {};
  for (const v of doc.variables) vars[v.id] = v.room ? roomValue(v, state, memberId) : structuredClone(v.initial);
  const before = roomValue(def, state, target);
  const result = applyVariableOp(def, before, action, rng, vars);
  if (!result.ok) return { ok: false, error: `Переменная «${def.name}»: ${result.error}` };
  const after = result.value;
  if (typeof after === 'string' && after.length > 1000) return { ok: false, error: `Переменная «${def.name}»: текст длиннее 1000 символов` };
  if (JSON.stringify(after) === JSON.stringify(before)) return { ok: true, change: null, state };
  const next: RoomState = target
    ? { shared: state.shared, members: { ...state.members, [target]: { ...(state.members[target] ?? {}), [def.id]: after } } }
    : { shared: { ...state.shared, [def.id]: after }, members: state.members };
  return { ok: true, change: { variableId: def.id, memberId: target, before, after, note: action.note?.trim() || null, noteHidden: action.noteHidden === true }, state: next };
}

/** Who asks for the state: a member of the room, or its organizer (the owner of the project), who sees everything. */
export type RoomViewer = { kind: 'organizer' } | { kind: 'member'; memberId: string };

/** VR-05 · may the viewer see this value: shared and not hidden; one's own; another member's when it is «видна всем». */
export function canSeeRoomValue(def: Variable, memberId: string | null, viewer: RoomViewer): boolean {
  if (viewer.kind === 'organizer') return true;
  if (!def.room || def.room.hidden) return false;
  if (def.room.scope === 'shared') return true;
  return memberId === viewer.memberId || def.room.public;
}

/** The values of the room as the viewer may see them: the shared ones, the viewer's own, and the others' open ones. */
export interface RoomValues {
  shared: Record<string, VariableValue>;
  mine: Record<string, VariableValue>;
  members: Record<string, Record<string, VariableValue>>;
}

export function roomValuesFor(variables: Variable[], state: RoomState, memberIds: string[], viewer: RoomViewer): RoomValues {
  const out: RoomValues = { shared: {}, mine: {}, members: {} };
  for (const def of variables) {
    if (!def.room) continue;
    if (def.room.scope === 'shared') {
      if (canSeeRoomValue(def, null, viewer)) out.shared[def.id] = roomValue(def, state, null);
      continue;
    }
    if (viewer.kind === 'member' && canSeeRoomValue(def, viewer.memberId, viewer)) out.mine[def.id] = roomValue(def, state, viewer.memberId);
    for (const id of memberIds) {
      if (viewer.kind === 'member' && id === viewer.memberId) continue;
      if (!canSeeRoomValue(def, id, viewer)) continue;
      (out.members[id] ??= {})[def.id] = roomValue(def, state, id);
    }
  }
  return out;
}

/** A change in the journal as a viewer gets it: a hidden value comes without «было → стало», a hidden caption as «скрыто». */
export interface RoomChangeView {
  variableId: string;
  memberId: string | null;
  before: VariableValue | null;
  after: VariableValue | null;
  valueHidden: boolean;
  note: string | null;
  noteHidden: boolean;
}

/**
 * VR-05, VR-06 · what the viewer is shown of a change, or null for nothing at all: another member's own variable that is not «видна
 * всем» is that member's business, so not even the fact of its change is shown. A hidden value of the room shows that it changed.
 */
export function roomChangeFor(def: Variable | undefined, change: RoomChange, viewer: RoomViewer): RoomChangeView | null {
  if (!def?.room) return null;
  const organizer = viewer.kind === 'organizer';
  if (!organizer && def.room.scope === 'member' && change.memberId !== viewer.memberId && !def.room.public) return null;
  const seen = canSeeRoomValue(def, change.memberId, viewer);
  const noteHidden = change.noteHidden && !organizer;
  return {
    variableId: change.variableId,
    memberId: change.memberId,
    before: seen ? change.before : null,
    after: seen ? change.after : null,
    valueHidden: !seen,
    note: noteHidden ? null : change.note,
    noteHidden: change.noteHidden,
  };
}
