import { type Variable } from '@blokum/schema';
import { describe, expect, it } from 'vitest';
import { emptyRoomState, excludeMember, percents, roomEventMatches, tallyVote, voteCandidates } from '../src/index.js';

const m = (id: string, status: 'IN_GAME' | 'LEFT' | 'EXCLUDED' = 'IN_GAME', extra: { isService?: boolean; role?: string | null } = {}) => ({ id, name: `Имя ${id}`, status, isService: extra.isService ?? false, serviceRef: null, role: extra.role ?? null });

describe('B-28 · подсчёт голосов', () => {
  it('B-28 · победитель — у кого больше голосов; голос за того, кого нет среди кандидатов, не считается', () => {
    const t = tallyVote(['a', 'b', 'c'], [{ candidate: 'a' }, { candidate: 'b' }, { candidate: 'a' }, { candidate: 'zz' }]);
    expect(t).toEqual({ counts: { a: 2, b: 1, c: 0 }, total: 3, outcome: 'winner', winners: ['a'] });
  });
  it('TR-18 · равенство вершины — ничья, и победителями названы все лидеры', () => {
    const t = tallyVote(['a', 'b', 'c'], [{ candidate: 'a' }, { candidate: 'b' }, { candidate: 'c' }]);
    expect(t.outcome).toBe('tie');
    expect(t.winners).toEqual(['a', 'b', 'c']);
  });
  it('TR-18 · никто не проголосовал — итог «нет голосов», победителей нет', () => {
    expect(tallyVote(['a', 'b'], [])).toEqual({ counts: { a: 0, b: 0 }, total: 0, outcome: 'none', winners: [] });
  });
  it('B-28 · проценты целые и в сумме дают 100 (наибольшие остатки)', () => {
    const p = percents({ a: 1, b: 1, c: 1 });
    expect(Object.values(p).reduce((x, y) => x + y, 0)).toBe(100);
    expect(percents({ a: 6, b: 3, c: 1 })).toEqual({ a: 60, b: 30, c: 10 });
    expect(percents({ a: 0, b: 0 })).toEqual({ a: 0, b: 0 });
  });
  it('B-28 · кандидаты: служебных нет никогда, «в игре / исключённые / все» и роль', () => {
    const list = [m('a'), m('b', 'EXCLUDED'), m('c', 'LEFT'), m('s', 'IN_GAME', { isService: true }), m('d', 'IN_GAME', { role: 'Мафия' })];
    expect(voteCandidates(list, { candidates: 'inGame', role: '' })).toEqual(['a', 'd']);
    expect(voteCandidates(list, { candidates: 'excluded', role: '' })).toEqual(['b']);
    expect(voteCandidates(list, { candidates: 'all', role: '' })).toEqual(['a', 'b', 'd']);
    expect(voteCandidates(list, { candidates: 'inGame', role: ' мафия ' })).toEqual(['d']);
  });
});

describe('TR-18 · событие «голосование закрылось»', () => {
  const event = { kind: 'voteClosed' as const, outcome: 'winner' as const, voteBlockId: 'golos' };
  it('TR-18 · правило с итогом и блоком срабатывает только на свой итог и своё голосование; без уточнений — на любое', () => {
    const base = event as never;
    expect(roomEventMatches({ event: 'voteClosed' }, base)).toBe(true);
    expect(roomEventMatches({ event: 'voteClosed', outcome: 'winner' }, base)).toBe(true);
    expect(roomEventMatches({ event: 'voteClosed', outcome: 'tie' }, base)).toBe(false);
    expect(roomEventMatches({ event: 'voteClosed', voteBlockId: 'drugoe' }, base)).toBe(false);
    expect(roomEventMatches({ event: 'voteCast' }, base)).toBe(false);
  });
});

describe('AC-24 · исключение и возврат', () => {
  const points: Variable = { id: 'ochki', name: 'очки', type: 'number', initial: 3, saveToAnswers: false, room: { scope: 'member', public: false, hidden: false } } as never;
  const run = (over: Partial<Parameters<typeof excludeMember>[0]>) => excludeMember({ variables: [points], state: emptyRoomState(), members: [m('a'), m('s', 'IN_GAME', { isService: true }), m('x', 'EXCLUDED')], targetId: 'a', mode: 'exclude', points: 'freeze', ...over });
  it('AC-24 · исключить обычного участника можно; «заморозить» не меняет его баллы', () => {
    const r = run({});
    expect(r).toMatchObject({ ok: true, status: 'EXCLUDED', changes: [] });
  });
  it('AC-24 · служебного участника исключить нельзя; исключённого повторно и неисключённого вернуть — ошибка с понятным текстом', () => {
    expect(run({ targetId: 's' })).toEqual({ ok: false, error: 'Служебного участника нельзя исключить' });
    expect(run({ targetId: 'x' })).toEqual({ ok: false, error: '«Имя x» уже исключён' });
    expect(run({ mode: 'return' })).toEqual({ ok: false, error: '«Имя a» не исключён — возвращать некого' });
    expect(run({ targetId: 'нет' })).toEqual({ ok: false, error: 'Такого участника в игре нет' });
  });
  it('AC-24 · исключённого можно вернуть', () => {
    expect(run({ targetId: 'x', mode: 'return' })).toMatchObject({ ok: true, status: 'IN_GAME' });
  });
});
