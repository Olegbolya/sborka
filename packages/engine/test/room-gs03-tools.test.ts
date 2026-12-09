import { type Rule, type Variable } from '@blokum/schema';
import { describe, expect, it } from 'vitest';
import { createRng, emptyRoomState, runRoomRule, type RoomEvent, type RoomMemberInfo } from '../src/index.js';

const points: Variable = { id: 'ochki', name: 'баллы', type: 'number', initial: 0, saveToAnswers: false, room: { scope: 'member', public: true, hidden: false } } as never;
const budget: Variable = { id: 'byudzhet', name: 'бюджет', type: 'number', initial: 100, saveToAnswers: false, room: { scope: 'shared', public: true, hidden: false } } as never;
const people = (): RoomMemberInfo[] => [
  { id: 'a', name: 'Аня', status: 'IN_GAME', isService: false, serviceRef: null, role: 'mirnyj' },
  { id: 'b', name: 'Боря', status: 'IN_GAME', isService: false, serviceRef: null, role: 'mirnyj' },
  { id: 'c', name: 'Вера', status: 'IN_GAME', isService: false, serviceRef: null, role: 'zagovorshchik' },
  { id: 'd', name: 'Глеб', status: 'EXCLUDED', isService: false, serviceRef: null, role: 'mirnyj' },
  { id: 's', name: 'Ноль', status: 'IN_GAME', isService: true, serviceRef: 'nol', role: null },
];
const rule = (partial: Partial<Rule>): Rule => ({ id: 'r', enabled: true, priority: 0, once: false, when: { kind: 'room', event: 'voteClosed' }, do: [], ...partial });
const run = (r: Rule, state = emptyRoomState(), event: Partial<RoomEvent> = {}) =>
  runRoomRule({ doc: { variables: [points, budget], rules: [], screens: [] }, rule: r, event: { kind: 'voteClosed', actor: null, subject: 'c', ...event }, state, members: people(), rng: createRng(1) });
const mirnyj = { kind: 'roomMember', of: 'subject', field: 'role', op: 'eq', value: 'mirnyj' } as const;

describe('GS-03 · AC-04 · «для всех, кто подходит» в правиле комнаты', () => {
  it('GS-03 · «всем мирным +10»: получают играющие с этой ролью; заговорщик, исключённый мирный и служебный участник — нет', () => {
    const r = run(rule({ do: [{ kind: 'setVariable', variableId: 'ochki', op: 'add', value: 10, who: 'all', filter: mirnyj, note: 'заговорщик разоблачён' }] }));
    expect(r.changes.map((c) => [c.memberId, c.before, c.after, c.note]).sort()).toEqual([['a', 0, 10, 'заговорщик разоблачён'], ['b', 0, 10, 'заговорщик разоблачён']]);
    expect(r.state.members.c?.ochki).toBeUndefined();
    expect(r.state.members.d?.ochki).toBeUndefined();
  });
  it('GS-03 · без фильтра «для всех» — каждый, кто играет; в журнал идёт по записи на участника', () => {
    const r = run(rule({ do: [{ kind: 'setVariable', variableId: 'ochki', op: 'add', value: 1, who: 'all' }] }));
    expect(r.changes.map((c) => c.memberId).sort()).toEqual(['a', 'b', 'c']);
  });
  it('GS-03 · фильтр читает значения каждого участника: «у кого баллов больше 5» — только он', () => {
    const state = { shared: {}, members: { a: { ochki: 7 }, b: { ochki: 2 } } };
    const r = run(rule({ do: [{ kind: 'setVariable', variableId: 'ochki', op: 'add', value: 1, who: 'all', filter: { kind: 'variable', variableId: 'ochki', op: 'gt', value: 5, of: 'subject' } }] }), state);
    expect(r.changes.map((c) => [c.memberId, c.after])).toEqual([['a', 8]]);
  });
  it('GS-03 · общая переменная «для всех» меняется один раз, как обычная', () => {
    const r = run(rule({ do: [{ kind: 'setVariable', variableId: 'byudzhet', op: 'sub', value: 5, who: 'all' }] }));
    expect(r.changes).toHaveLength(1);
    expect(r.changes[0]).toMatchObject({ memberId: null, before: 100, after: 95 });
  });
  it('GS-03 · «Если исключённый — заговорщик → всем мирным +10»: условие и «для всех» работают вместе', () => {
    const act = { kind: 'if', if: { kind: 'roomMember', of: 'subject', field: 'role', op: 'eq', value: 'zagovorshchik' }, then: [{ kind: 'setVariable', variableId: 'ochki', op: 'add', value: 10, who: 'all', filter: mirnyj }], else: [] } as never;
    expect(run(rule({ do: [act] })).changes).toHaveLength(2);
    expect(run(rule({ do: [act] }), emptyRoomState(), { subject: 'a' }).changes).toHaveLength(0);
  });
});

describe('GS-03 · AC-23 · сообщение лично лидеру', () => {
  const state = { shared: {}, members: { a: { ochki: 3 }, b: { ochki: 9 }, c: { ochki: 9 }, d: { ochki: 50 } } };
  const leader = { kind: 'sendMessage', to: 'leader', variableId: 'ochki', from: 'service', serviceId: 'nol', text: '{{кто}}, вы впереди: {{баллы}}' } as never;
  it('GS-03 · у кого баллов больше всех, тому и приходит; исключённый (50) и служебный не считаются; ничья — обоим', () => {
    const r = run(rule({ when: { kind: 'roomTime', mode: 'afterStart', amount: 1, unit: 'minutes' } as never, do: [leader] }), state, { kind: 'time', actor: null, subject: null } as never);
    expect(r.messages.map((m) => m.to).sort()).toEqual(['b', 'c']);
    expect(r.messages.every((m) => m.from === 'service' && m.speakerId !== null)).toBe(true);
    expect(r.problems).toEqual([]);
  });
  it('GS-03 · один лидер — одно личное сообщение, число лидера в тексте видит только он', () => {
    const one = { shared: {}, members: { a: { ochki: 12 }, b: { ochki: 9 } } };
    const r = run(rule({ do: [{ ...(leader as object), text: 'У вас {{баллы}}' } as never] }), one);
    expect(r.messages).toHaveLength(1);
    expect(r.messages[0]).toMatchObject({ to: 'a', text: 'У вас 12' });
  });
  it('GS-03 · никого нет в игре — сообщения нет, причина названа', () => {
    const r = runRoomRule({ doc: { variables: [points], rules: [], screens: [] }, rule: rule({ do: [{ ...(leader as object), from: 'system' } as never] }), event: { kind: 'voteClosed', actor: null, subject: null }, state: emptyRoomState(), members: [], rng: createRng(1) });
    expect(r.messages).toEqual([]);
    expect(r.problems[0]).toContain('Лидера нет');
  });
});
