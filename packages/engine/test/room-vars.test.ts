import { type Variable, toPublicDocument } from '@blokum/schema';
import { describe, expect, it } from 'vitest';
import { type RoomState, actionAt, actionRefs, applyRoomAction, createRng, emptyRoomState, roomChangeFor, roomValuesFor } from '../src/index.js';
import { b, buildDoc, ev, num, list, play, rule, on } from './runtime-helpers.js';

const shared = (id: string, initial = 0, extra: Partial<NonNullable<Variable['room']>> = {}): Variable => ({ ...num(id, initial), room: { scope: 'shared', public: false, hidden: false, ...extra } });
const own = (id: string, initial = 0, extra: Partial<NonNullable<Variable['room']>> = {}): Variable => ({ ...num(id, initial), room: { scope: 'member', public: false, hidden: false, ...extra } });

const plus = (variableId: string, value = 1, note?: string, noteHidden?: boolean) => ({ kind: 'setVariable' as const, variableId, op: 'add' as const, value, ...(note ? { note } : {}), ...(noteHidden ? { noteHidden } : {}) });

/** A room document: a button «knopka» that adds 1 to the shared «obshchii» and 5 to the own «svoi», and 1 to the local «mestnyi». */
const world = () => ({
  vars: [shared('obshchii'), own('svoiball'), num('mestnyi')],
  blocks: [b('button', 'knopka')],
  rules: [rule(on.tap('knopka'), [plus('obshchii', 1, 'за нажатие'), plus('svoiball', 5), plus('mestnyi')], { id: 'pravilo_k' })],
});

describe('VR-05 · переменные комнаты в движке', () => {
  it('VR-05 · правило не меняет переменную комнаты в браузере, а сообщает место действия; обычная переменная меняется как прежде', () => {
    const o = play(world(), [ev.tap('knopka')]);
    expect(o.v('obshchii')).toBe(0);
    expect(o.v('svoiball')).toBe(0);
    expect(o.v('mestnyi')).toBe(1);
    expect(o.of('roomVariable')).toEqual([
      { type: 'roomVariable', variableId: 'obshchii', ref: { ruleId: 'pravilo_k', path: [0] } },
      { type: 'roomVariable', variableId: 'svoiball', ref: { ruleId: 'pravilo_k', path: [1] } },
    ]);
  });

  it('VR-05 · значение комнаты, пришедшее с сервера, ставится в состояние и запускает «переменная изменилась»', () => {
    const o = play({ ...world(), rules: [rule(on.change('obshchii'), [plus('mestnyi', 10)])] }, [(rt) => rt.setVariableValue('obshchii', 7)]);
    expect(o.v('obshchii')).toBe(7);
    expect(o.v('mestnyi')).toBe(10);
  });

  it('VR-05 · место действия находится и в «Если/иначе», и в «Повторить»; неверное место — null', () => {
    const doc = buildDoc({
      vars: [shared('obshchii')],
      blocks: [b('button', 'knopka', { rules: [rule(on.tap('knopka'), [{ kind: 'if', if: { kind: 'variable', variableId: 'obshchii', op: 'gt', value: 0 }, then: [plus('obshchii', 2)], else: [{ kind: 'repeat', times: 2, do: [plus('obshchii', 3)] }] }], { id: 'pravilo_v' })] })],
    });
    const refs = [...actionRefs(doc).values()];
    expect(refs).toEqual([
      { ruleId: 'pravilo_v', path: [0, 0, 0] },
      { ruleId: 'pravilo_v', path: [0, 1, 0, 0] },
    ]);
    expect(actionAt(doc, refs[0]!)?.value).toBe(2);
    expect(actionAt(doc, refs[1]!)?.value).toBe(3);
    for (const path of [[], [0], [0, 2, 0], [0, 0, 5], [9], [0, 1, 0, 0, 0], [-1], [0.5]]) expect(actionAt(doc, { ruleId: 'pravilo_v', path })).toBeNull();
    expect(actionAt(doc, { ruleId: 'netakogo', path: [0, 0, 0] })).toBeNull();
  });
});

describe('VR-05, VR-06 · изменение на сервере', () => {
  const doc = buildDoc(world());
  const rng = createRng(1);

  it('VR-05 · 10 «+1» подряд по одному состоянию дают ровно +10; у каждого своя переменная', () => {
    let state: RoomState = emptyRoomState();
    for (let i = 0; i < 10; i++) {
      const r = applyRoomAction(doc, state, { ruleId: 'pravilo_k', path: [0] }, `uchastnik${i % 3}`, rng);
      if (!r.ok) throw new Error(r.error);
      expect(r.change).toMatchObject({ variableId: 'obshchii', memberId: null, before: i, after: i + 1, note: 'за нажатие', noteHidden: false });
      state = r.state;
    }
    expect(state.shared.obshchii).toBe(10);
    const a = applyRoomAction(doc, state, { ruleId: 'pravilo_k', path: [1] }, 'uchastnik1', rng);
    if (!a.ok) throw new Error(a.error);
    expect(a.change).toMatchObject({ variableId: 'svoiball', memberId: 'uchastnik1', before: 0, after: 5 });
    expect(a.state.members).toEqual({ uchastnik1: { svoiball: 5 } });
  });

  it('VR-05 · браузер не может изменить обычную переменную или указать несуществующее действие', () => {
    expect(applyRoomAction(doc, emptyRoomState(), { ruleId: 'pravilo_k', path: [2] }, 'u1', rng)).toEqual({ ok: false, error: 'Это не переменная комнаты' });
    expect(applyRoomAction(doc, emptyRoomState(), { ruleId: 'pravilo_k', path: [7] }, 'u1', rng)).toEqual({ ok: false, error: 'Такого действия в сборке нет' });
  });

  it('VR-05 · «записать» то же значение — изменения нет; «случайный элемент» берёт список комнаты', () => {
    const d = buildDoc({
      vars: [shared('obshchii'), { ...list('spisok', [4]), room: { scope: 'shared', public: false, hidden: false } }],
      blocks: [b('button', 'knopka', { rules: [rule(on.tap('knopka'), [{ kind: 'setVariable', variableId: 'obshchii', op: 'set', value: 0 }, { kind: 'setVariable', variableId: 'obshchii', op: 'pickRandom', value: 'spisok' }], { id: 'pravilo_s' })] })],
    });
    const same = applyRoomAction(d, emptyRoomState(), { ruleId: 'pravilo_s', path: [0] }, 'u1', rng);
    expect(same).toMatchObject({ ok: true, change: null });
    const picked = applyRoomAction(d, { shared: { spisok: [9] }, members: {} }, { ruleId: 'pravilo_s', path: [1] }, 'u1', rng);
    expect(picked).toMatchObject({ ok: true, change: { after: 9 } });
  });
});

describe('VR-05, VR-06, PL-28 · что видит участник', () => {
  const vars: Variable[] = [shared('obshchii', 1), shared('tainaya', 2, { hidden: true }), own('svoiball', 3), own('otkryt', 4, { public: true }), num('mestnyi')];
  const state: RoomState = { shared: { obshchii: 10, tainaya: 99 }, members: { anna: { svoiball: 30, otkryt: 40 }, boris: { svoiball: 31, otkryt: 41 } } };

  it('VR-05 · участник видит общую, свою и чужую открытую; скрытую и чужую личную — нет; организатор — всё', () => {
    expect(roomValuesFor(vars, state, ['anna', 'boris'], { kind: 'member', memberId: 'anna' })).toEqual({ shared: { obshchii: 10 }, mine: { svoiball: 30, otkryt: 40 }, members: { boris: { otkryt: 41 } } });
    expect(roomValuesFor(vars, state, ['anna', 'boris'], { kind: 'organizer' })).toEqual({ shared: { obshchii: 10, tainaya: 99 }, mine: {}, members: { anna: { svoiball: 30, otkryt: 40 }, boris: { svoiball: 31, otkryt: 41 } } });
    expect(roomValuesFor(vars, { shared: {}, members: {} }, ['vera'], { kind: 'member', memberId: 'vera' })).toEqual({ shared: { obshchii: 1 }, mine: { svoiball: 3, otkryt: 4 }, members: {} });
  });

  it('VR-06 · журнал: скрытое значение без «было → стало», скрытая подпись — «скрыто»; чужая личная переменная не видна вовсе', () => {
    const def = (id: string) => vars.find((v) => v.id === id);
    const hidden = { variableId: 'tainaya', memberId: null, before: 2, after: 17, note: 'за предательство', noteHidden: true };
    expect(roomChangeFor(def('tainaya'), hidden, { kind: 'member', memberId: 'anna' })).toEqual({ variableId: 'tainaya', memberId: null, before: null, after: null, valueHidden: true, note: null, noteHidden: true });
    expect(roomChangeFor(def('tainaya'), hidden, { kind: 'organizer' })).toEqual({ ...hidden, valueHidden: false });
    const plus15 = { variableId: 'obshchii', memberId: null, before: 10, after: 25, note: 'за ответ', noteHidden: true };
    expect(roomChangeFor(def('obshchii'), plus15, { kind: 'member', memberId: 'anna' })).toEqual({ variableId: 'obshchii', memberId: null, before: 10, after: 25, valueHidden: false, note: null, noteHidden: true });
    const borisOwn = { variableId: 'svoiball', memberId: 'boris', before: 3, after: 31, note: null, noteHidden: false };
    expect(roomChangeFor(def('svoiball'), borisOwn, { kind: 'member', memberId: 'anna' })).toBeNull();
    expect(roomChangeFor(def('svoiball'), borisOwn, { kind: 'member', memberId: 'boris' })).toMatchObject({ before: 3, after: 31 });
    expect(roomChangeFor(def('otkryt'), { ...borisOwn, variableId: 'otkryt' }, { kind: 'member', memberId: 'anna' })).toMatchObject({ before: 3, after: 31 });
    expect(roomChangeFor(def('mestnyi'), { ...borisOwn, variableId: 'mestnyi' }, { kind: 'organizer' })).toBeNull();
  });

  it('VR-05 · в браузер участника не уходят скрытые подпись «за что» и начальное значение скрытой переменной', () => {
    const doc = buildDoc({
      vars: [shared('tainaya', 77, { hidden: true }), shared('obshchii')],
      blocks: [b('button', 'knopka', { rules: [rule(on.tap('knopka'), [plus('obshchii', 15, 'тайная причина', true), { kind: 'if', if: { kind: 'variable', variableId: 'obshchii', op: 'gte', value: 0 }, then: [plus('obshchii', 1, 'видная причина')], else: [] }])] })],
    });
    const text = JSON.stringify(toPublicDocument(doc));
    expect(text).not.toContain('тайная причина');
    expect(text).toContain('видная причина');
    expect(text).toContain('"noteHidden":true');
    expect(toPublicDocument(doc).variables.find((v) => v.id === 'tainaya')?.initial).toBe(0);
  });
});
