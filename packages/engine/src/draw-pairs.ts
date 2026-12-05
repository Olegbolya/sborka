import { type Action, type ActionLeaf, type Condition, type Variable } from '@blokum/schema';
import { type VariableValue, evaluateCondition } from './flow/conditions.js';
import { type Rng } from './random.js';
import { type RoomChange, type RoomState, roomValue } from './room.js';
import { type RulesDoc, allRules } from './room-refs.js';

/**
 * AC-22 · «Жеребьёвка пар» (ADR-187). The server draws, for every member who plays and passes the filter, another one of them: nobody
 * draws themselves, each is drawn exactly once (a derangement). The name drawn goes into the member's own variable of the room, so the
 * member sees it on the screens and nobody else does (unless the variable is open to all). Run again, the draw is made anew. The
 * organizer may exchange the pairs of two members by hand — every change is a line of the journal: who, when, was → became.
 * Nothing here touches a database or a clock; the randomness is the server's (§7.8), given as `rng`.
 */

export type DrawPairs = Extract<ActionLeaf, { kind: 'drawPairs' }>;

/** A member as the draw sees it. */
export interface DrawMember {
  id: string;
  name: string;
  status: 'IN_GAME' | 'LEFT' | 'EXCLUDED';
  isService: boolean;
}

/** What `{{пара}}` in the text of the personal message stands for. */
export const DRAW_PAIR_KEY = /\{\{\s*пара\s*\}\}/giu;
/** The note of a change made by a draw and by an exchange of the organizer: the members see it in their history of the value. */
export const DRAW_NOTE = 'Жеребьёвка';
export const SWAP_NOTE = 'Замена получателя';

/** A random derangement: for each id another id of the list, each used once. Fewer than 2 ids — no draw. */
export function derangement(ids: readonly string[], rng: Pick<Rng, 'int'>): Map<string, string> | null {
  const n = ids.length;
  if (n < 2) return null;
  if (new Set(ids).size !== n) throw new Error('Повторяющийся участник в жеребьёвке');
  // A uniform shuffle is a derangement with chance ≈ 1/e, so a few tries are expected; after 1 000 the draw is made a single
  // circle (Sattolo), which is always a derangement — the chance to get there is below 10⁻¹⁹⁰.
  const order = [...ids];
  for (let attempt = 0; attempt < 1000; attempt++) {
    for (let i = n - 1; i > 0; i--) {
      const j = rng.int(0, i);
      [order[i], order[j]] = [order[j]!, order[i]!];
    }
    if (order.every((id, i) => id !== ids[i])) return new Map(ids.map((id, i) => [id, order[i]!]));
  }
  const circle = [...ids];
  for (let i = n - 1; i > 0; i--) {
    const j = rng.int(0, i - 1);
    [circle[i], circle[j]] = [circle[j]!, circle[i]!];
  }
  return new Map(circle.map((id, i) => [id, circle[(i + 1) % n]!]));
}

/** The values a filter reads for one member: the room's (theirs for «у каждого своя»), the starting values of the rest. */
function memberValues(variables: Variable[], state: RoomState, memberId: string): Record<string, VariableValue> {
  const out: Record<string, VariableValue> = {};
  for (const v of variables) out[v.id] = v.room ? roomValue(v, state, memberId) : structuredClone(v.initial);
  return out;
}

/** The members who take part in a draw: they play, are in the game and pass the filter. */
export function drawMembers(variables: Variable[], state: RoomState, members: readonly DrawMember[], filter: Condition | undefined, rng: Rng): DrawMember[] {
  return members.filter((m) => !m.isService && m.status === 'IN_GAME' && (!filter || evaluateCondition(filter, { doc: { screens: [] }, answers: {}, variables: memberValues(variables, state, m.id), rng, random: rng })));
}

export interface DrawResult {
  state: RoomState;
  changes: RoomChange[];
  /** Personal messages «Тебе выпал …»: to whom and what. */
  messages: Array<{ to: string; text: string }>;
  /** The givers and whom they drew, by id: what the tests and the journal check. */
  pairs: Map<string, string>;
  problems: string[];
}

/**
 * The names the draw writes: a name that two members of the draw share gets its number in the order they joined — «Аня (1)», «Аня (2)» —
 * so a member who drew a namesake does not read their own name.
 */
export function drawLabels(members: readonly DrawMember[]): Map<string, string> {
  const count = new Map<string, number>();
  for (const m of members) count.set(m.name, (count.get(m.name) ?? 0) + 1);
  const seen = new Map<string, number>();
  return new Map(
    members.map((m) => {
      if ((count.get(m.name) ?? 0) < 2) return [m.id, m.name];
      const n = (seen.get(m.name) ?? 0) + 1;
      seen.set(m.name, n);
      return [m.id, `${m.name} (${n})`];
    }),
  );
}

/** Who drew whom, by id: kept in the shared state under this key, which is no variable — nobody gets it in the answer. */
export const drawKey = (variableId: string): string => `draw:${variableId}`;

const pairsIn = (state: RoomState, variableId: string): Record<string, string> => {
  const raw = state.shared[drawKey(variableId)];
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
};

const setMember = (state: RoomState, memberId: string, variableId: string, value: VariableValue): RoomState => ({ shared: state.shared, members: { ...state.members, [memberId]: { ...(state.members[memberId] ?? {}), [variableId]: value } } });

/**
 * AC-22 · one draw. The members who take part get a pair; the members who had a pair from an earlier draw and do not take part now
 * (left, excluded, no longer pass the filter) get the starting value back, so nobody keeps a pair that is not in the draw any more.
 */
export function runDraw(input: { variables: Variable[]; action: Pick<DrawPairs, 'variableId' | 'filter' | 'notify' | 'text'>; state: RoomState; members: readonly DrawMember[]; rng: Rng }): DrawResult {
  const { variables, action, members, rng } = input;
  const out: DrawResult = { state: input.state, changes: [], messages: [], pairs: new Map(), problems: [] };
  const def = variables.find((v) => v.id === action.variableId);
  if (def?.room?.scope !== 'member') {
    out.problems.push('Пару жеребьёвки пишут в переменную комнаты «у каждого своя»');
    return out;
  }
  const taking = drawMembers(variables, input.state, members, action.filter, rng);
  const pairs = derangement(
    taking.map((m) => m.id),
    rng,
  );
  if (!pairs) {
    out.problems.push(`Для жеребьёвки нужно хотя бы 2 участника, а подходит ${taking.length}`);
    return out;
  }
  out.pairs = pairs;
  const nameOf = drawLabels(taking);
  const write = (memberId: string, after: VariableValue) => {
    const before = roomValue(def, out.state, memberId);
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    out.state = setMember(out.state, memberId, def.id, after);
    out.changes.push({ variableId: def.id, memberId, before, after, note: DRAW_NOTE, noteHidden: false });
  };
  for (const m of members) {
    if (pairs.has(m.id)) continue;
    const had = out.state.members[m.id]?.[def.id];
    if (had !== undefined && JSON.stringify(had) !== JSON.stringify(def.initial)) write(m.id, structuredClone(def.initial));
  }
  for (const [giver, receiver] of pairs) {
    const name = nameOf.get(receiver) ?? '';
    write(giver, name);
    if (action.notify) out.messages.push({ to: giver, text: action.text.replace(DRAW_PAIR_KEY, name).slice(0, 1000) });
  }
  out.state = { shared: { ...out.state.shared, [drawKey(def.id)]: Object.fromEntries(pairs) as unknown as VariableValue }, members: out.state.members };
  return out;
}

export type SwapResult = { ok: true; state: RoomState; changes: RoomChange[]; messages: Array<{ to: string; text: string }> } | { ok: false; error: string };

/**
 * AC-22 · the organizer exchanges whom two members drew: A gets B's pair and B gets A's. Each member still has one pair and is drawn
 * once; an exchange that would make someone draw themselves is refused. Both changes go to the journal with the organizer as the one
 * who made them.
 */
export function swapPairs(input: { variables: Variable[]; variableId: string; state: RoomState; members: readonly DrawMember[]; a: string; b: string; notify: boolean; text: string }): SwapResult {
  const def = input.variables.find((v) => v.id === input.variableId);
  if (def?.room?.scope !== 'member') return { ok: false, error: 'В этой переменной нет пар жеребьёвки' };
  if (input.a === input.b) return { ok: false, error: 'Выберите двух разных участников' };
  const ma = input.members.find((m) => m.id === input.a);
  const mb = input.members.find((m) => m.id === input.b);
  if (!ma || !mb) return { ok: false, error: 'Такого участника в игре нет' };
  const pa = roomValue(def, input.state, ma.id);
  const pb = roomValue(def, input.state, mb.id);
  const empty = (v: VariableValue) => typeof v !== 'string' || v.trim() === '';
  if (empty(pa) || empty(pb)) return { ok: false, error: 'У одного из участников ещё нет пары — сначала проведите жеребьёвку' };
  if (pa === pb) return { ok: false, error: 'У них одна и та же пара — менять нечего' };
  // Whom they drew is known by id (the names may repeat); a state of an older draw without it is checked by the name.
  const ids = pairsIn(input.state, def.id);
  const ra = ids[ma.id];
  const rb = ids[mb.id];
  const self = ra !== undefined && rb !== undefined ? rb === ma.id || ra === mb.id : pb === ma.name || pa === mb.name;
  if (self) return { ok: false, error: 'После замены участник вытянул бы сам себя' };
  let state = setMember(input.state, ma.id, def.id, pb);
  state = setMember(state, mb.id, def.id, pa);
  if (ra !== undefined && rb !== undefined) state = { shared: { ...state.shared, [drawKey(def.id)]: { ...ids, [ma.id]: rb, [mb.id]: ra } as unknown as VariableValue }, members: state.members };
  const changes: RoomChange[] = [
    { variableId: def.id, memberId: ma.id, before: pa, after: pb, note: SWAP_NOTE, noteHidden: false },
    { variableId: def.id, memberId: mb.id, before: pb, after: pa, note: SWAP_NOTE, noteHidden: false },
  ];
  const messages = input.notify
    ? [
        { to: ma.id, text: input.text.replace(DRAW_PAIR_KEY, String(pb)).slice(0, 1000) },
        { to: mb.id, text: input.text.replace(DRAW_PAIR_KEY, String(pa)).slice(0, 1000) },
      ]
    : [];
  return { ok: true, state, changes, messages };
}

/** A draw of the document: the rule it is in and its action. The organizer's panel shows one per variable. */
export interface DrawSite {
  ruleId: string;
  ruleName: string | null;
  action: DrawPairs;
}

/** The draws of the document — the first «Жеребьёвка пар» of each variable, in the order of the rules. */
export function drawSites(doc: RulesDoc): DrawSite[] {
  const out: DrawSite[] = [];
  const seen = new Set<string>();
  const walk = (list: readonly Action[], ruleId: string, ruleName: string | null) => {
    for (const a of list) {
      if (a.kind === 'if') {
        walk(a.then, ruleId, ruleName);
        walk(a.else, ruleId, ruleName);
      } else if (a.kind === 'repeat') walk(a.do, ruleId, ruleName);
      else if (a.kind === 'drawPairs' && !seen.has(a.variableId)) {
        seen.add(a.variableId);
        out.push({ ruleId, ruleName, action: a });
      }
    }
  };
  for (const rule of allRules(doc)) if (rule.enabled) walk(rule.do, rule.id, rule.name ?? null);
  return out;
}
