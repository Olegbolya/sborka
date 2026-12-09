import { type Variable, type VoteOutcome } from '@blokum/schema';
import { type RoomChange, type RoomState, roomValue } from './room.js';
import { type RoomMemberInfo } from './room-rules.js';

/**
 * B-28, TR-18, AC-24 · «Голосование за участника» (ADR-189): who the candidates are, how the ballots are counted, how a vote ends, and what
 * the exclusion of a member does. Nothing here touches a database or a clock — the server keeps the lock, the unique ballot and the journal.
 */

export type VoteCandidates = 'inGame' | 'excluded' | 'all';

/** The members a vote is about, in the order they joined: they play (no service member), pass the filter of status and of role. */
export function voteCandidates(members: ReadonlyArray<RoomMemberInfo & { role?: string | null }>, filter: { candidates: VoteCandidates; role: string }): string[] {
  const role = filter.role.trim().toLocaleLowerCase('ru-RU');
  return members
    .filter((m) => {
      if (m.isService) return false;
      if (filter.candidates === 'inGame' && m.status !== 'IN_GAME') return false;
      if (filter.candidates === 'excluded' && m.status !== 'EXCLUDED') return false;
      if (filter.candidates === 'all' && m.status === 'LEFT') return false;
      return role === '' || (m.role ?? '').trim().toLocaleLowerCase('ru-RU') === role;
    })
    .map((m) => m.id);
}

export interface Tally {
  /** Votes by candidate; a candidate nobody voted for has 0. */
  counts: Record<string, number>;
  total: number;
  /** TR-18 · one winner, a tie of the first places, or nobody voted. */
  outcome: VoteOutcome;
  winners: string[];
}

/** Counts the ballots (a ballot for somebody who is not a candidate is not counted) and says how the vote ended. */
export function tallyVote(candidates: readonly string[], ballots: ReadonlyArray<{ candidate: string }>): Tally {
  const counts: Record<string, number> = Object.fromEntries(candidates.map((c) => [c, 0]));
  let total = 0;
  for (const b of ballots) {
    if (!(b.candidate in counts)) continue;
    counts[b.candidate] = (counts[b.candidate] ?? 0) + 1;
    total += 1;
  }
  if (total === 0) return { counts, total, outcome: 'none', winners: [] };
  const top = Math.max(...Object.values(counts));
  const winners = candidates.filter((c) => counts[c] === top);
  return { counts, total, outcome: winners.length === 1 ? 'winner' : 'tie', winners };
}

/** Whole percents that add up to 100 (the biggest remainders get the spare points); all 0 when nobody voted. */
export function percents(counts: Record<string, number>): Record<string, number> {
  const ids = Object.keys(counts);
  const total = ids.reduce((n, id) => n + (counts[id] ?? 0), 0);
  const out: Record<string, number> = Object.fromEntries(ids.map((id) => [id, 0]));
  if (total === 0) return out;
  const parts = ids.map((id) => ({ id, floor: Math.floor(((counts[id] ?? 0) * 100) / total), rest: ((counts[id] ?? 0) * 100) % total }));
  let spare = 100 - parts.reduce((n, p) => n + p.floor, 0);
  for (const p of [...parts].sort((a, b) => b.rest - a.rest)) {
    out[p.id] = p.floor + (spare > 0 && p.rest > 0 ? 1 : 0);
    if (spare > 0 && p.rest > 0) spare -= 1;
  }
  return out;
}

/** What `{{итог}}`-like captions of the results say for the organizer's journal and the system message. */
export const OUTCOME_NOTE: Record<VoteOutcome, string> = { winner: 'есть победитель', tie: 'ничья', none: 'никто не проголосовал' };

export const EXCLUDE_NOTE = 'Исключение из игры';
export const RETURN_NOTE = 'Возвращение в игру';

export interface ExclusionInput {
  variables: Variable[];
  state: RoomState;
  members: readonly RoomMemberInfo[];
  targetId: string;
  mode: 'exclude' | 'return';
  /** `reset` — the numbers of the member («у каждого своя») go back to the starting ones when excluded; `freeze` — they stay as they were. */
  points: 'freeze' | 'reset';
}

export type ExclusionResult = { ok: true; status: 'EXCLUDED' | 'IN_GAME'; state: RoomState; changes: RoomChange[] } | { ok: false; error: string };

/**
 * AC-24 · the exclusion of a member and the return. An excluded member stays a viewer: sees the feed and the results, neither plays nor
 * votes; the numbers of the member are frozen (they cannot be changed by a rule) or reset. A service member is never excluded (PL-31).
 */
export function excludeMember(input: ExclusionInput): ExclusionResult {
  const m = input.members.find((x) => x.id === input.targetId);
  if (!m) return { ok: false, error: 'Такого участника в игре нет' };
  if (m.isService) return { ok: false, error: 'Служебного участника нельзя исключить' };
  if (input.mode === 'return') {
    if (m.status !== 'EXCLUDED') return { ok: false, error: `«${m.name}» не исключён — возвращать некого` };
    return { ok: true, status: 'IN_GAME', state: input.state, changes: [] };
  }
  if (m.status === 'EXCLUDED') return { ok: false, error: `«${m.name}» уже исключён` };
  let state = input.state;
  const changes: RoomChange[] = [];
  if (input.points === 'reset') {
    for (const def of input.variables) {
      if (def.room?.scope !== 'member' || def.type !== 'number') continue;
      const before = roomValue(def, state, m.id);
      const after = structuredClone(def.initial);
      if (JSON.stringify(before) === JSON.stringify(after)) continue;
      state = { shared: state.shared, members: { ...state.members, [m.id]: { ...(state.members[m.id] ?? {}), [def.id]: after } } };
      changes.push({ variableId: def.id, memberId: m.id, before, after, note: `${EXCLUDE_NOTE}: баллы обнулены`, noteHidden: false });
    }
  }
  return { ok: true, status: 'EXCLUDED', state, changes };
}
