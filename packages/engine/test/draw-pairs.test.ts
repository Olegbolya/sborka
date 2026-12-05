import { ProjectDocument, type RuleInput, type Variable, validateDocument } from '@blokum/schema';
import { describe, expect, it } from 'vitest';
import { type DrawMember, type RoomMemberInfo, createRng, derangement, drawKey, drawLabels, drawSites, emptyRoomState, runDraw, runRoomRule, swapPairs } from '../src/index.js';
import { num, rule, txt } from './runtime-helpers.js';

/*
 * AC-22 · «Жеребьёвка пар» (ADR-187): nobody draws themselves, each member has exactly one pair and is drawn exactly once, the pair goes
 * into the member's own variable of the room, a draw run again is made anew, and the organizer's exchange keeps all of that.
 */

const pair = (id = 'paravar', extra: Partial<NonNullable<Variable['room']>> = {}): Variable => ({ ...txt(id), room: { scope: 'member', public: false, hidden: false, ...extra } });
const role = (): Variable => ({ ...txt('rolvar', 'мирный'), room: { scope: 'member', public: false, hidden: true } });
const people = (n: number): DrawMember[] => Array.from({ length: n }, (_, i) => ({ id: `m_${i}`, name: `Участник ${i + 1}`, status: 'IN_GAME' as const, isService: false }));

function roomDoc(rules: RuleInput[], vars: Variable[]): ProjectDocument {
  return ProjectDocument.parse({
    schemaVersion: 1,
    variables: vars,
    rules,
    settings: { room: { enabled: true, journal: 'organizer', serviceMembers: [{ id: 'sluzh_nol', name: 'Ноль', avatar: null }] } },
    screens: [{ id: 'ekran1', name: 'Экран 1', blocks: [], rules: [] }],
  });
}

describe('AC-22 · жеребьёвка пар: никто не вытягивает себя', () => {
  it('AC-22 · 10 000 жеребьёвок по 2…50 участников: никто не вытянул себя, у каждого ровно один получатель и один даритель', () => {
    const rng = createRng(20261205);
    for (let k = 0; k < 10_000; k++) {
      const n = 2 + (k % 49);
      const ids = Array.from({ length: n }, (_, i) => `m${i}`);
      const known = new Set(ids);
      const pairs = derangement(ids, rng);
      if (!pairs) throw new Error(`жеребьёвка ${k}: нет результата`);
      if (pairs.size !== n) throw new Error(`жеребьёвка ${k}: пар ${pairs.size} из ${n}`);
      const receivers = new Set<string>();
      for (const [giver, receiver] of pairs) {
        if (giver === receiver) throw new Error(`жеребьёвка ${k}: ${giver} вытянул себя`);
        if (!known.has(receiver)) throw new Error(`жеребьёвка ${k}: чужой получатель ${receiver}`);
        receivers.add(receiver);
      }
      if (receivers.size !== n) throw new Error(`жеребьёвка ${k}: получателей ${receivers.size} из ${n}`);
    }
  }, 60_000);

  it('AC-22 · случайно: у 4 участников за 6 000 жеребьёвок выпадают все 9 возможных раскладов, примерно поровну', () => {
    const rng = createRng(7);
    const seen = new Map<string, number>();
    for (let k = 0; k < 6000; k++) {
      const p = derangement(['a', 'b', 'c', 'd'], rng)!;
      const key = ['a', 'b', 'c', 'd'].map((id) => p.get(id)).join('');
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
    expect(seen.size).toBe(9);
    for (const n of seen.values()) expect(n).toBeGreaterThan(500);
  });

  it('AC-22 · меньше двух участников — жеребьёвки нет; повтор участника — ошибка', () => {
    expect(derangement([], createRng(1))).toBeNull();
    expect(derangement(['a'], createRng(1))).toBeNull();
    expect(() => derangement(['a', 'a'], createRng(1))).toThrow('Повторяющийся участник');
  });
});

describe('AC-22 · пары в личной переменной, фильтр, повторная жеребьёвка', () => {
  const vars = [pair(), role()];

  it('AC-22: в жеребьёвке только играющие и прошедшие фильтр; имя пары — в своей переменной, «Тебе выпал …» — лично', () => {
    const members: DrawMember[] = [
      ...people(4),
      { id: 'm_left', name: 'Ушедший', status: 'LEFT', isService: false },
      { id: 'm_out', name: 'Исключённый', status: 'EXCLUDED', isService: false },
      { id: 'm_srv', name: 'Ноль', status: 'IN_GAME', isService: true },
    ];
    const state = { shared: {}, members: { m_3: { rolvar: 'наблюдатель' } } };
    const filter = { kind: 'variable' as const, variableId: 'rolvar', op: 'ne' as const, value: 'наблюдатель' };
    const r = runDraw({ variables: vars, action: { variableId: 'paravar', filter, notify: true, text: 'Тебе выпал {{пара}}. Лимит подарка — 500 ₽' }, state, members, rng: createRng(3) });
    expect(r.problems).toEqual([]);
    expect([...r.pairs.keys()].sort()).toEqual(['m_0', 'm_1', 'm_2']);
    const names = new Map(members.map((m) => [m.id, m.name]));
    for (const [giver, receiver] of r.pairs) {
      expect(r.state.members[giver]?.paravar).toBe(names.get(receiver));
      expect(r.messages).toContainEqual({ to: giver, text: `Тебе выпал ${names.get(receiver)}. Лимит подарка — 500 ₽` });
    }
    expect(r.changes.every((c) => c.note === 'Жеребьёвка' && c.before === '')).toBe(true);
    expect(r.state.members.m_3).toEqual({ rolvar: 'наблюдатель' });
  });

  it('AC-22: повторная жеребьёвка тянет заново; выбывший теряет старую пару (с записью в журнал)', () => {
    const members = people(5);
    const first = runDraw({ variables: vars, action: { variableId: 'paravar', notify: false, text: 'x' }, state: emptyRoomState(), members, rng: createRng(11) });
    expect(first.messages).toEqual([]);
    const after = members.map((m, i) => (i === 4 ? { ...m, status: 'LEFT' as const } : m));
    let again = runDraw({ variables: vars, action: { variableId: 'paravar', notify: false, text: 'x' }, state: first.state, members: after, rng: createRng(12) });
    expect(again.pairs.size).toBe(4);
    expect(again.state.members.m_4?.paravar).toBe('');
    expect(again.changes).toContainEqual({ variableId: 'paravar', memberId: 'm_4', before: first.state.members.m_4?.paravar, after: '', note: 'Жеребьёвка', noteHidden: false });
    for (const [g, r] of again.pairs) {
      expect(r).not.toBe('m_4');
      expect(g).not.toBe('m_4');
    }
    // A few draws more: at least one gives a different set of pairs.
    const firstKey = JSON.stringify([...again.pairs]);
    let differs = false;
    for (let s = 13; s < 20 && !differs; s++) {
      again = runDraw({ variables: vars, action: { variableId: 'paravar', notify: false, text: 'x' }, state: again.state, members: after, rng: createRng(s) });
      differs = JSON.stringify([...again.pairs]) !== firstKey;
    }
    expect(differs).toBe(true);
  });

  it('AC-22: подходит один участник — жеребьёвки нет, организатору видна причина; переменная не «у каждого своя» — отказ', () => {
    const one = runDraw({ variables: vars, action: { variableId: 'paravar', notify: true, text: 'x' }, state: emptyRoomState(), members: people(1), rng: createRng(1) });
    expect(one.problems).toEqual(['Для жеребьёвки нужно хотя бы 2 участника, а подходит 1']);
    expect(one.changes).toEqual([]);
    const wrong = runDraw({ variables: [{ ...txt('obshvar'), room: { scope: 'shared', public: true, hidden: false } }], action: { variableId: 'obshvar', notify: true, text: 'x' }, state: emptyRoomState(), members: people(3), rng: createRng(1) });
    expect(wrong.problems[0]).toContain('у каждого своя');
  });
});

describe('AC-22 · одинаковые имена', () => {
  const vars = [pair()];
  const twins: DrawMember[] = [
    { id: 'm_anya1', name: 'Аня', status: 'IN_GAME', isService: false },
    { id: 'm_anya2', name: 'Аня', status: 'IN_GAME', isService: false },
    { id: 'm_boris', name: 'Борис', status: 'IN_GAME', isService: false },
    { id: 'm_glebb', name: 'Глеб', status: 'IN_GAME', isService: false },
  ];

  it('AC-22: две «Ани» — в паре «Аня (1)» и «Аня (2)», никто не видит своего же имени; пары по id хранятся скрыто', () => {
    expect([...drawLabels(twins).values()]).toEqual(['Аня (1)', 'Аня (2)', 'Борис', 'Глеб']);
    const labels = drawLabels(twins);
    for (let seed = 1; seed <= 200; seed++) {
      const r = runDraw({ variables: vars, action: { variableId: 'paravar', notify: true, text: 'Тебе выпал {{пара}}' }, state: emptyRoomState(), members: twins, rng: createRng(seed) });
      for (const [giver, receiver] of r.pairs) {
        expect(r.state.members[giver]?.paravar).toBe(labels.get(receiver));
        expect(r.state.members[giver]?.paravar).not.toBe(labels.get(giver));
      }
      expect(r.state.shared[drawKey('paravar')]).toEqual(Object.fromEntries(r.pairs));
    }
  });

  it('AC-22: обмен проверяет «вытянул себя» по участнику, а не по имени', () => {
    // Аня(1) → Аня(2), Аня(2) → Борис, Борис → Глеб, Глеб → Аня(1).
    const state = {
      shared: { [drawKey('paravar')]: { m_anya1: 'm_anya2', m_anya2: 'm_boris', m_boris: 'm_glebb', m_glebb: 'm_anya1' } as never },
      members: { m_anya1: { paravar: 'Аня (2)' }, m_anya2: { paravar: 'Борис' }, m_boris: { paravar: 'Глеб' }, m_glebb: { paravar: 'Аня (1)' } },
    };
    // Аня(1) ↔ Борис: Аня(1) gets Глеб, Борис gets Аня(2) — allowed, and the map by id follows.
    const ok = swapPairs({ variables: vars, variableId: 'paravar', state, members: twins, a: 'm_anya1', b: 'm_boris', notify: false, text: '' });
    if (!ok.ok) throw new Error(ok.error);
    expect(ok.state.shared[drawKey('paravar')]).toEqual({ m_anya1: 'm_glebb', m_anya2: 'm_boris', m_boris: 'm_anya2', m_glebb: 'm_anya1' });
    // Аня(1) ↔ Аня(2): Аня(2) would get herself.
    expect(swapPairs({ variables: vars, variableId: 'paravar', state, members: twins, a: 'm_anya1', b: 'm_anya2', notify: false, text: '' })).toEqual({ ok: false, error: 'После замены участник вытянул бы сам себя' });
  });
});

describe('AC-22 · замена получателя организатором', () => {
  const vars = [pair()];
  const members = people(4);
  const base = runDraw({ variables: vars, action: { variableId: 'paravar', notify: false, text: 'x' }, state: emptyRoomState(), members, rng: createRng(5) });

  it('AC-22: обмен пар двух участников — у каждого по-прежнему одна пара, никто не тянет себя; в журнале было → стало', () => {
    // Pick two givers whose exchange is allowed (neither would get themselves).
    const ids = members.map((m) => m.id);
    const name = (id: string) => members.find((m) => m.id === id)!.name;
    let done = false;
    for (const a of ids) {
      for (const b of ids) {
        if (a >= b || done) continue;
        const pa = base.state.members[a]!.paravar;
        const pb = base.state.members[b]!.paravar;
        if (pb === name(a) || pa === name(b)) {
          expect(swapPairs({ variables: vars, variableId: 'paravar', state: base.state, members, a, b, notify: true, text: 'Тебе выпал {{пара}}' })).toEqual({ ok: false, error: 'После замены участник вытянул бы сам себя' });
          continue;
        }
        const r = swapPairs({ variables: vars, variableId: 'paravar', state: base.state, members, a, b, notify: true, text: 'Тебе выпал {{пара}}' });
        if (!r.ok) throw new Error(r.error);
        expect(r.state.members[a]!.paravar).toBe(pb);
        expect(r.state.members[b]!.paravar).toBe(pa);
        expect(r.changes).toEqual([
          { variableId: 'paravar', memberId: a, before: pa, after: pb, note: 'Замена получателя', noteHidden: false },
          { variableId: 'paravar', memberId: b, before: pb, after: pa, note: 'Замена получателя', noteHidden: false },
        ]);
        expect(r.messages).toEqual([
          { to: a, text: `Тебе выпал ${String(pb)}` },
          { to: b, text: `Тебе выпал ${String(pa)}` },
        ]);
        const all = ids.map((id) => r.state.members[id]!.paravar);
        expect(new Set(all).size).toBe(4);
        for (const id of ids) expect(r.state.members[id]!.paravar).not.toBe(name(id));
        done = true;
      }
    }
    expect(done).toBe(true);
  });

  it('AC-22: замена без жеребьёвки, с самим собой и с чужим участником отклоняется', () => {
    expect(swapPairs({ variables: vars, variableId: 'paravar', state: emptyRoomState(), members, a: 'm_0', b: 'm_1', notify: false, text: '' })).toEqual({ ok: false, error: 'У одного из участников ещё нет пары — сначала проведите жеребьёвку' });
    expect(swapPairs({ variables: vars, variableId: 'paravar', state: base.state, members, a: 'm_0', b: 'm_0', notify: false, text: '' })).toEqual({ ok: false, error: 'Выберите двух разных участников' });
    expect(swapPairs({ variables: vars, variableId: 'paravar', state: base.state, members, a: 'm_0', b: 'm_x', notify: false, text: '' })).toEqual({ ok: false, error: 'Такого участника в игре нет' });
    expect(swapPairs({ variables: [num('nomer1')], variableId: 'nomer1', state: base.state, members, a: 'm_0', b: 'm_1', notify: false, text: '' }).ok).toBe(false);
  });
});

describe('AC-22 · жеребьёвка в правиле комнаты', () => {
  const members: RoomMemberInfo[] = [
    { id: 'pr_m_nol', name: 'Ноль', status: 'IN_GAME', isService: true, serviceRef: 'sluzh_nol' },
    { id: 'm_anya', name: 'Аня', status: 'IN_GAME', isService: false, serviceRef: null },
    { id: 'm_boris', name: 'Борис', status: 'IN_GAME', isService: false, serviceRef: null },
    { id: 'm_vera', name: 'Вера', status: 'IN_GAME', isService: false, serviceRef: null },
  ];
  const draw = { kind: 'drawPairs' as const, variableId: 'paravar' };

  it('AC-22: «через 1 минуту от начала → жеребьёвка пар» — пары, изменения с событиями и личные сообщения от «Системы»', () => {
    const doc = roomDoc([rule({ kind: 'roomTime', mode: 'afterStart', amount: 1, unit: 'minutes' }, [draw], { id: 'pr_draw' })], [pair()]);
    expect(validateDocument(doc).filter((i) => i.severity === 'error')).toEqual([]);
    const r = runRoomRule({ doc, rule: doc.rules[0]!, event: { kind: 'time', actor: null, subject: null, ruleId: 'pr_draw' }, state: emptyRoomState(), members, rng: createRng(9) });
    expect(r.problems).toEqual([]);
    expect(r.changes).toHaveLength(3);
    expect(r.changes.every((c) => c.ruleId === 'pr_draw')).toBe(true);
    expect(r.events).toEqual(r.changes.map((c) => ({ kind: 'variableChange', actor: null, subject: c.memberId, variableId: 'paravar' })));
    expect(r.messages).toHaveLength(3);
    for (const m of r.messages) {
      expect(m.from).toBe('system');
      expect(m.text).toBe(`Тебе выпал ${String(r.state.members[m.to!]!.paravar)}`);
      expect(r.state.members[m.to!]!.paravar).not.toBe(members.find((x) => x.id === m.to)!.name);
    }
    expect(r.state.members.pr_m_nol).toBeUndefined();
  });

  it('AC-22: жеребьёвка вне правила комнаты, в переменную не «у каждого своя», не текст или с фильтром по ответам — отклоняется до публикации', () => {
    const codes = (d: ProjectDocument) => validateDocument(d).filter((i) => i.code === 'ROOM_RULE').map((i) => i.message);
    const here = roomDoc([rule({ kind: 'screen' }, [draw])], [pair()]);
    expect(codes(here)).toEqual(['Жеребьёвку проводит только правило комнаты: выберите в «Когда» «Событие в игре» или «Время игры»']);
    const time = { kind: 'roomTime' as const, mode: 'afterStart' as const, amount: 1, unit: 'minutes' as const };
    expect(codes(roomDoc([rule(time, [draw])], [{ ...txt('paravar'), room: { scope: 'shared', public: true, hidden: false } }]))[0]).toContain('«у каждого своя»');
    expect(codes(roomDoc([rule(time, [draw])], [{ ...num('paravar'), room: { scope: 'member', public: false, hidden: false } }]))[0]).toContain('нужен тип «текст»');
    const byAnswer = { ...draw, filter: { kind: 'answer' as const, questionBlockId: 'vopros1', op: 'empty' as const } };
    expect(codes(roomDoc([rule(time, [byAnswer])], [pair()]))[0]).toContain('решают только переменные комнаты');
    // A filter on «у каждого своя» is fine even for a rule of time: it is read for each member.
    expect(codes(roomDoc([rule(time, [{ ...draw, filter: { kind: 'variable', variableId: 'rolvar', op: 'ne', value: 'наблюдатель' } }])], [pair(), role()]))).toEqual([]);
  });

  it('AC-22: панель организатора находит жеребьёвки документа — по одной на переменную', () => {
    const doc = roomDoc(
      [
        rule({ kind: 'roomTime', mode: 'afterStart', amount: 1, unit: 'minutes' }, [draw], { id: 'pr_santa', name: 'Тайный Санта' }),
        rule({ kind: 'room', event: 'gathered', count: 3 }, [{ kind: 'if', if: { kind: 'chance', percent: 50, affectsResult: false }, then: [draw], else: [] }], { id: 'pr_sbor3' }),
      ],
      [pair()],
    );
    const sites = drawSites(doc);
    expect(sites.map((s) => [s.ruleId, s.ruleName, s.action.variableId, s.action.text, s.action.notify])).toEqual([['pr_santa', 'Тайный Санта', 'paravar', 'Тебе выпал {{пара}}', true]]);
  });
});
