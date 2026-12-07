import { type Condition, type Rule, type RoomRole, type Variable } from '@blokum/schema';
import { describe, expect, it } from 'vitest';
import { createRng, dealRoles, emptyRoomState, roleVisibleTo, runRoomRule, visibleRoles, fillRoomText, type RoomEvent, type RoomMemberInfo } from '../src/index.js';

const role = (id: string, extra: Partial<RoomRole> = {}): RoomRole => ({ id, name: id.toUpperCase(), description: '', secret: true, service: false, ...extra });
const holder = (id: string, extra: Partial<{ role: string | null; roleRevealed: boolean; status: 'IN_GAME' | 'LEFT' | 'EXCLUDED'; isService: boolean }> = {}) => ({ id, isService: false, status: 'IN_GAME' as const, role: null, roleRevealed: false, ...extra });
const ten = Array.from({ length: 10 }, (_, i) => holder(`m${i}`));

describe('AC-21 · раздача ролей', () => {
  it('AC-21 · «2 Заговорщика из 10»: ровно двое, остальные — «оставшиеся»; нет двух ролей у одного', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const r = dealRoles([role('zagovor', { count: 2 }), role('mirny')], ten, createRng(seed));
      expect(r.problems).toEqual([]);
      expect(r.assignments).toHaveLength(10);
      expect(new Set(r.assignments.map((a) => a.memberId)).size).toBe(10);
      expect(r.assignments.filter((a) => a.role === 'zagovor')).toHaveLength(2);
      expect(r.assignments.filter((a) => a.role === 'mirny')).toHaveLength(8);
    }
  });
  it('AC-21 · раздача случайна: за 200 раздач каждый участник хоть раз был Заговорщиком', () => {
    const seen = new Set<string>();
    for (let seed = 1; seed <= 200; seed++) for (const a of dealRoles([role('zagovor', { count: 2 })], ten, createRng(seed)).assignments) if (a.role === 'zagovor') seen.add(a.memberId);
    expect(seen.size).toBe(10);
  });
  it('AC-21 · служебных и исключённых не раздают; служебная роль не раздаётся случайно и остаётся у владельца', () => {
    const list = [holder('a'), holder('b', { status: 'EXCLUDED' }), holder('s', { isService: true }), holder('c', { status: 'LEFT' }), holder('v', { role: 'vedushchii' }), holder('d')];
    const r = dealRoles([role('vedushchii', { service: true, count: 1 }), role('igrok')], list, createRng(5));
    expect(r.assignments.map((x) => x.memberId).sort()).toEqual(['a', 'd']);
    expect(r.assignments.every((x) => x.role === 'igrok')).toBe(true);
  });
  it('AC-21 · ролей с числом больше, чем людей — сообщается, лишние остаются без хозяина', () => {
    const r = dealRoles([role('a', { count: 3 }), role('b', { count: 3 })], [holder('x'), holder('y')], createRng(1));
    expect(r.assignments).toHaveLength(2);
    expect(r.problems[0]).toMatch(/больше, чем участников/);
  });
  it('AC-21 · несколько «оставшихся» делят остаток по очереди', () => {
    const r = dealRoles([role('a', { count: 1 }), role('b'), role('c')], ten, createRng(3));
    const n = (id: string) => r.assignments.filter((x) => x.role === id).length;
    expect([n('a'), n('b') + n('c')]).toEqual([1, 9]);
    expect(Math.abs(n('b') - n('c'))).toBeLessThanOrEqual(1);
  });
});

describe('AC-21 · кто что знает о роли', () => {
  const defs = [role('tainaya'), role('yavnaya', { secret: false })];
  it('AC-21 · своя роль видна всегда, явная — всем, тайная чужая — нет, раскрытая — да', () => {
    expect(roleVisibleTo(defs, { id: 'a', role: 'tainaya', roleRevealed: false }, 'a')).toBe(true);
    expect(roleVisibleTo(defs, { id: 'a', role: 'tainaya', roleRevealed: false }, 'b')).toBe(false);
    expect(roleVisibleTo(defs, { id: 'a', role: 'tainaya', roleRevealed: false }, null)).toBe(false);
    expect(roleVisibleTo(defs, { id: 'a', role: 'yavnaya', roleRevealed: false }, 'b')).toBe(true);
    expect(roleVisibleTo(defs, { id: 'a', role: 'tainaya', roleRevealed: true }, 'b')).toBe(true);
    expect(roleVisibleTo(defs, { id: 'a', role: null, roleRevealed: false }, 'a')).toBe(false);
  });
  it('AC-21 · список для участника не содержит чужих тайных ролей', () => {
    const list = [holder('a', { role: 'tainaya' }), holder('b', { role: 'tainaya' }), holder('c', { role: 'yavnaya' }), holder('d', { role: 'tainaya', roleRevealed: true })];
    expect(visibleRoles(defs, list, 'a').map((x) => x.memberId)).toEqual(['a', 'c', 'd']);
    expect(JSON.stringify(visibleRoles(defs, list, 'b'))).not.toContain('"memberId":"a"');
  });
});

const points: Variable = { id: 'ochki', name: 'очки', type: 'number', initial: 0, saveToAnswers: false, room: { scope: 'member', public: true, hidden: false } } as never;
const people = (): RoomMemberInfo[] => [
  { id: 'a', name: 'Аня', status: 'IN_GAME', isService: false, serviceRef: null, role: null },
  { id: 'b', name: 'Боря', status: 'IN_GAME', isService: false, serviceRef: null, role: null },
  { id: 'c', name: 'Вера', status: 'EXCLUDED', isService: false, serviceRef: null, role: null },
  { id: 's', name: 'Ноль', status: 'IN_GAME', isService: true, serviceRef: 'nol', role: null },
];
const rule = (partial: Partial<Rule>): Rule => ({ id: 'r', enabled: true, priority: 0, once: false, when: { kind: 'room', event: 'voteClosed' }, do: [], ...partial });
const run = (r: Rule, event: Partial<RoomEvent>, members = people(), roles: RoomRole[] = [role('zagovor'), role('mirny', { secret: false })], now?: number) =>
  runRoomRule({ doc: { variables: [points], rules: [], screens: [] }, rule: r, event: { kind: 'voteClosed', actor: null, subject: 'a', ...event }, state: emptyRoomState(), members, rng: createRng(9), roles, now, timeZone: 'Europe/Moscow' });

describe('AC-21 · действие «Роли» в правиле комнаты', () => {
  it('AC-21 · «раздать» пишет роли игрокам; служебного и исключённого не трогает', () => {
    const r = run(rule({ do: [{ kind: 'roles', command: 'deal', who: 'subject' }] }), {});
    expect(r.roles.map((x) => x.memberId).sort()).toEqual(['a', 'b']);
    expect(r.roles.every((x) => x.how === 'deal' && !x.revealed)).toBe(true);
  });
  it('AC-21 · «сменить роль» тому, о ком событие; «раскрыть» делает роль известной; у исключённого роль не меняют', () => {
    const change = run(rule({ do: [{ kind: 'roles', command: 'change', roleId: 'zagovor', who: 'subject' }] }), {});
    expect(change.roles).toEqual([{ memberId: 'a', role: 'zagovor', revealed: false, how: 'change' }]);
    const members = people();
    members[0]!.role = 'zagovor';
    const reveal = run(rule({ do: [{ kind: 'roles', command: 'reveal', who: 'subject' }] }), {}, members);
    expect(reveal.roles).toEqual([{ memberId: 'a', role: 'zagovor', revealed: true, how: 'reveal' }]);
    const refused = run(rule({ do: [{ kind: 'roles', command: 'change', roleId: 'zagovor', who: 'subject' }] }), { subject: 'c' });
    expect(refused.roles).toEqual([]);
    expect(refused.problems[0]).toMatch(/исключённого/);
  });
  it('AC-21 · «раскрыть всем» — роли всех, у кого они есть; «раскрыть» без роли — сообщение, а не тишина', () => {
    const members = people();
    members[0]!.role = 'zagovor';
    members[1]!.role = 'mirny';
    const all = run(rule({ do: [{ kind: 'roles', command: 'reveal', who: 'all' }] }), {}, members);
    expect(all.roles.map((x) => x.memberId)).toEqual(['a', 'b']);
    const none = run(rule({ do: [{ kind: 'roles', command: 'reveal', who: 'subject' }] }), {});
    expect(none.problems[0]).toMatch(/нет роли/);
  });
});

describe('CN-07 · условия комнаты', () => {
  const members = people();
  members[0]!.role = 'zagovor';
  const gate = (c: Condition, event: Partial<RoomEvent> = {}, now?: number) => run(rule({ if: c, do: [{ kind: 'sendMessage', to: 'feed', from: 'system', text: 'прошло' }] }), event, members, undefined, now).messages.length === 1;
  it('CN-07 · роль того, о ком событие, и того, кто сделал', () => {
    expect(gate({ kind: 'roomMember', of: 'subject', field: 'role', op: 'eq', value: 'zagovor' })).toBe(true);
    expect(gate({ kind: 'roomMember', of: 'subject', field: 'role', op: 'eq', value: 'mirny' })).toBe(false);
    expect(gate({ kind: 'roomMember', of: 'actor', field: 'role', op: 'eq', value: 'zagovor' }, { actor: 'b' })).toBe(false);
    expect(gate({ kind: 'roomMember', of: 'actor', field: 'role', op: 'eq', value: 'none' }, { actor: 'b' })).toBe(true);
    expect(gate({ kind: 'roomMember', of: 'subject', field: 'role', op: 'ne', value: 'zagovor' })).toBe(false);
  });
  it('CN-07 · статус: в игре, исключён, служебный', () => {
    expect(gate({ kind: 'roomMember', of: 'subject', field: 'status', op: 'eq', value: 'IN_GAME' })).toBe(true);
    expect(gate({ kind: 'roomMember', of: 'subject', field: 'status', op: 'eq', value: 'EXCLUDED' }, { subject: 'c' })).toBe(true);
    expect(gate({ kind: 'roomMember', of: 'subject', field: 'status', op: 'eq', value: 'SERVICE' }, { subject: 's' })).toBe(true);
  });
  it('CN-07 · «сейчас позже / раньше даты» — по часам сервера (moment of the run), а не телефона', () => {
    const at = '2026-12-24T00:00';
    const before = Date.UTC(2026, 11, 20);
    const after = Date.UTC(2026, 11, 25);
    expect(gate({ kind: 'roomDate', op: 'after', at }, {}, before)).toBe(false);
    expect(gate({ kind: 'roomDate', op: 'after', at }, {}, after)).toBe(true);
    expect(gate({ kind: 'roomDate', op: 'before', at }, {}, before)).toBe(true);
  });
  it('CN-07 · значение «у каждого своя» того, кто сделал, и того, о ком событие', () => {
    const doc = { variables: [points], rules: [], screens: [] } as never;
    const state = { shared: {}, members: { a: { ochki: 5 }, b: { ochki: 50 } } };
    const r = (of: 'actor' | 'subject') =>
      runRoomRule({ doc, rule: rule({ if: { kind: 'variable', variableId: 'ochki', op: 'gte', value: 10, of }, do: [{ kind: 'sendMessage', to: 'feed', from: 'system', text: 'да' }] }), event: { kind: 'voteClosed', actor: 'b', subject: 'a' }, state, members, rng: createRng(1) }).messages.length;
    expect([r('actor'), r('subject')]).toEqual([1, 0]);
  });
});

describe('AC-21 · {{моя_роль}}', () => {
  const members = people();
  members[0]!.role = 'zagovor';
  const roles = [role('zagovor', { name: 'Заговорщик' })];
  const fill = (to: string | null) => fillRoomText('Ты — {{моя_роль}}', { variables: [], state: emptyRoomState(), members, event: { kind: 'voteClosed', actor: null, subject: 'a' }, to, roles });
  it('AC-21 · в личном сообщении — название роли получателя; в ленту и чужому — пусто (тайная роль не раскрывается подстановкой)', () => {
    expect(fill('a')).toBe('Ты — Заговорщик');
    expect(fill('b')).toBe('Ты — ');
    expect(fill(null)).toBe('Ты — ');
  });
});
