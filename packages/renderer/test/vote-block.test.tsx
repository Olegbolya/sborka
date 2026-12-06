import { describe, expect, it } from 'vitest';
import { outcomeText } from '../src/blocks/vote.js';

const card = (over: Record<string, unknown>) => ({ id: 'v', title: 'Кого?', status: 'CLOSED', anonymous: true, resultsShown: true, closesAt: null, candidates: [{ id: 'a', name: 'Аня', votes: 2, percent: 100 }], voted: 2, myVote: null, canVote: false, outcome: 'winner', winners: ['a'], ballots: [], ...over }) as never;

describe('B-28 · итог голосования словами', () => {
  it('TR-18 · победитель назван по имени', () => {
    expect(outcomeText(card({}))).toContain('Аня');
  });
  it('TR-18 · ничья и «никто не проголосовал» говорят об этом прямо', () => {
    expect(outcomeText(card({ outcome: 'tie', winners: ['a', 'b'], candidates: [{ id: 'a', name: 'Аня', votes: 1, percent: 50 }, { id: 'b', name: 'Борис', votes: 1, percent: 50 }] }))).toMatch(/ничья/iu);
    expect(outcomeText(card({ outcome: 'none', winners: [] }))).toMatch(/никто не проголосовал/iu);
  });
});
