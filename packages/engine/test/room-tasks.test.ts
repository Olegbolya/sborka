import { type Rule, type Variable } from '@blokum/schema';
import { describe, expect, it } from 'vitest';
import { createRuntime, createRng, emptyRoomState, expireTimer, roomDateCheck, roomEventMatches, runRoomRule, screenTimer, startFlow, startJobs, taskDueAt, type RoomClock, type RoomEvent, type RoomMemberInfo, type TaskInfo } from '../src/index.js';
import { b, buildDoc } from './runtime-helpers.js';
import { doc as flowDoc, env, screen } from './helpers.js';

const points: Variable = { id: 'ochki', name: 'очки', type: 'number', initial: 0, saveToAnswers: false, room: { scope: 'member', public: true, hidden: false } } as never;
const people = (): RoomMemberInfo[] => [
  { id: 'a', name: 'Аня', status: 'IN_GAME', isService: false, serviceRef: null, role: 'detektiv' },
  { id: 'b', name: 'Боря', status: 'IN_GAME', isService: false, serviceRef: null, role: null },
  { id: 'c', name: 'Вера', status: 'EXCLUDED', isService: false, serviceRef: null, role: null },
  { id: 's', name: 'Ноль', status: 'IN_GAME', isService: true, serviceRef: 'nol', role: null },
];
const rule = (partial: Partial<Rule>): Rule => ({ id: 'r', enabled: true, priority: 0, once: false, when: { kind: 'room', event: 'gathered', count: 2 }, do: [], ...partial });
const NOW = Date.UTC(2026, 11, 24, 12, 0, 0);
const issue = { kind: 'task', command: 'issue', key: 'yolochka', text: 'Найдите ёлку', to: 'all', due: 'deadline', points: 5, variableId: 'ochki', selfComplete: true, who: 'subject' } as const;
const run = (r: Rule, extra: Partial<Parameters<typeof runRoomRule>[0]> = {}, event: Partial<RoomEvent> = {}) =>
  runRoomRule({ doc: { variables: [points], rules: [], screens: [] }, rule: r, event: { kind: 'joined', actor: 'a', subject: 'a', ...event }, state: emptyRoomState(), members: people(), rng: createRng(4), now: NOW, timeZone: 'Europe/Moscow', deadlineAt: NOW + 3_600_000, ...extra });
const open = (id: string, memberId: string, extra: Partial<TaskInfo> = {}): TaskInfo => ({ id, key: 'yolochka', memberId, text: 'Найдите ёлку', dueAt: NOW + 3_600_000, points: 5, variableId: 'ochki', selfComplete: true, status: 'OPEN', ...extra });

describe('AC-25 · задания в правиле комнаты', () => {
  it('AC-25 · «выдать всем» — каждому игроку в игре; служебному и исключённому не выдаётся; срок — срок комнаты', () => {
    const r = run(rule({ do: [issue] }));
    expect(r.tasks.map((t) => t.memberId).sort()).toEqual(['a', 'b']);
    expect(r.tasks.every((t) => t.op === 'issue' && t.dueAt === NOW + 3_600_000 && t.points === 5)).toBe(true);
  });
  it('AC-25 · «роли» — только участникам с этой ролью; «тому, о ком событие» — одному', () => {
    expect(run(rule({ do: [{ ...issue, to: 'role', roleId: 'detektiv' }] })).tasks.map((t) => t.memberId)).toEqual(['a']);
    expect(run(rule({ do: [{ ...issue, to: 'subject' }] }), {}, { subject: 'b' }).tasks.map((t) => t.memberId)).toEqual(['b']);
    expect(run(rule({ do: [{ ...issue, to: 'role', roleId: 'net_takoi' }] })).problems[0]).toMatch(/некому выдать/);
  });
  it('AC-25 · то же задание тому же участнику второй раз не выдаётся — ни в этом запуске, ни если оно уже есть', () => {
    const twice = run(rule({ do: [issue, issue] }));
    expect(twice.tasks).toHaveLength(2);
    const had = run(rule({ do: [issue] }), { tasks: [open('t1', 'a')] });
    expect(had.tasks.map((t) => t.memberId)).toEqual(['b']);
  });
  it('AC-25 · срок «через N часов» и «в момент» считается от часов сервера и пояса игры', () => {
    const zoned = (local: string) => Date.parse(`${local}:00+03:00`);
    const ctx = { now: NOW, deadlineAt: null, timeZone: 'Europe/Moscow', zoned };
    expect(taskDueAt({ due: 'after', amount: 2, unit: 'hours' }, ctx)).toBe(NOW + 7_200_000);
    expect(taskDueAt({ due: 'at', at: '2026-12-24T18:00' }, ctx)).toBe(Date.parse('2026-12-24T18:00:00+03:00'));
    expect(taskDueAt({ due: 'none' }, ctx)).toBeNull();
    expect(run(rule({ do: [issue] }), { deadlineAt: null }).problems[0]).toMatch(/нет общего срока/);
  });
  it('AC-25 · «отметить выполненным» правилом: баллы идут в переменную того, кто сделал, и пишется событие «Задание выполнено»', () => {
    const r = run(rule({ when: { kind: 'room', event: 'message' }, do: [{ kind: 'task', command: 'complete', key: 'yolochka', to: 'all', due: 'none', selfComplete: true, who: 'subject' }] }), { tasks: [open('t1', 'a'), open('t2', 'b')] }, { kind: 'message', subject: 'a' });
    expect(r.tasks).toEqual([{ op: 'complete', key: 'yolochka', memberId: 'a', text: 'Найдите ёлку' }]);
    expect(r.state.members.a?.ochki).toBe(5);
    expect(r.state.members.b).toBeUndefined();
    expect(r.changes[0]).toMatchObject({ variableId: 'ochki', memberId: 'a', before: 0, after: 5, noteHidden: false });
    expect(r.changes[0]!.note).toContain('Найдите ёлку');
    expect(r.events).toContainEqual({ kind: 'taskDone', actor: null, subject: 'a', taskKey: 'yolochka' });
  });
  it('AC-25 · «отметить всем» закрывает все открытые; выполненное и чужое задание не трогает; нечего отмечать — сообщение', () => {
    const all = run(rule({ do: [{ kind: 'task', command: 'complete', key: 'yolochka', to: 'all', due: 'none', selfComplete: true, who: 'all' }] }), { tasks: [open('t1', 'a'), open('t2', 'b'), open('t3', 'a', { key: 'drugoe' }), open('t4', 'b', { status: 'DONE' })] });
    expect(all.tasks.map((t) => t.memberId).sort()).toEqual(['a', 'b']);
    const none = run(rule({ do: [{ kind: 'task', command: 'complete', key: 'yolochka', to: 'all', due: 'none', selfComplete: true, who: 'subject' }] }), { tasks: [] });
    expect(none.problems[0]).toMatch(/Отмечать некому/);
  });
  it('AC-25 · баллы исключённому не начисляются (его числа заморожены), задание всё равно закрывается', () => {
    const r = run(rule({ do: [{ kind: 'task', command: 'complete', key: 'yolochka', to: 'all', due: 'none', selfComplete: true, who: 'all' }] }), { tasks: [open('t1', 'c')] });
    expect(r.tasks).toHaveLength(1);
    expect(r.state.members.c).toBeUndefined();
    expect(r.problems[0]).toMatch(/исключён/);
  });
  it('AC-25 · событие «Задание выполнено» будит правило с тем же ключом или без ключа, чужое — нет', () => {
    const ev: RoomEvent = { kind: 'taskDone', actor: null, subject: 'a', taskKey: 'yolochka' };
    expect(roomEventMatches({ event: 'taskDone' }, ev)).toBe(true);
    expect(roomEventMatches({ event: 'taskDone', taskKey: 'yolochka' }, ev)).toBe(true);
    expect(roomEventMatches({ event: 'taskDone', taskKey: 'drugoe' }, ev)).toBe(false);
    expect(roomEventMatches({ event: 'taskDone' }, { kind: 'joined', actor: 'a', subject: 'a' })).toBe(false);
  });
});

describe('AC-25 · общий срок комнаты', () => {
  const doc = { rules: [rule({ id: 'finish', when: { kind: 'roomTime', mode: 'deadline' } })], screens: [] };
  it('AC-25 · правило «в срок комнаты» ставится на момент срока; без срока — не ставится', () => {
    expect(startJobs(doc, 'Europe/Moscow', NOW, NOW + 7_200_000)).toEqual([{ ruleId: 'finish', at: NOW + 7_200_000, actor: null, subject: null }]);
    expect(startJobs(doc, 'Europe/Moscow', NOW)).toEqual([]);
  });
  it('AC-25 · таймер экрана «до срока комнаты» кончается в момент срока, а не через свои секунды; без срока идёт свои секунды', () => {
    const s = screen('Поиск', [], { timer: { seconds: 60, onExpire: { kind: 'finish' }, toRoomDeadline: true } });
    const d = flowDoc([s]);
    const state = startFlow(d, NOW);
    expect(screenTimer(d, state, NOW + 600_000)).toMatchObject({ endsAt: NOW + 600_000, seconds: 600 });
    expect(screenTimer(d, state)).toMatchObject({ endsAt: NOW + 60_000, seconds: 60 });
    expect(() => expireTimer(d, state, env(NOW + 598_000), NOW + 600_000)).toThrow(/ещё не вышло/);
    expect(expireTimer(d, state, env(NOW + 600_000), NOW + 600_000).to).toBeNull();
  });
  it('AC-25 · таймер-блок «до срока комнаты»: у двух участников с разными часами остаток отличается не больше секунды', () => {
    const d = buildDoc({ blocks: [b('timer', 'taimer', { props: { mode: 'roomDeadline', seconds: 30 } })] });
    const server = NOW;
    const deadlineAt = server + 90_000;
    const mk = (skew: number) => {
      // The page of a member knows how far its own clock is from the server's and corrects it: the same server time for both.
      let local = server + skew;
      const clock: RoomClock = { now: () => local - skew, timeZone: 'Europe/Moscow', deadlineAt };
      const rt = createRuntime(d, { seed: 1 });
      rt.setRoomClock(clock);
      rt.enterScreen('ekran1');
      return { rt, pass: (ms: number) => { local += ms; rt.tick(ms); } };
    };
    const one = mk(0);
    const two = mk(-4 * 60_000);
    one.pass(30_000);
    two.pass(30_300);
    expect(Math.abs(one.rt.timerRemaining('taimer')! - two.rt.timerRemaining('taimer')!)).toBeLessThanOrEqual(1000);
    expect(one.rt.timerRemaining('taimer')).toBe(60_000);
    one.pass(60_000);
    expect(one.rt.timerRemaining('taimer')).toBe(0);
  });
  it('AC-25 · по истечении срока таймер-блока срабатывает правило «таймер истёк»', () => {
    const d = buildDoc({ blocks: [b('timer', 'taimer', { props: { mode: 'roomDeadline', seconds: 30 } })], rules: [{ id: 'konec_1', enabled: true, priority: 0, once: false, when: { kind: 'timer', mode: 'timerEnd', timerBlockId: 'taimer' }, do: [{ kind: 'finish' }] } as never] });
    let now = NOW;
    const rt = createRuntime(d, { seed: 1 });
    rt.setRoomClock({ now: () => now, timeZone: 'Europe/Moscow', deadlineAt: NOW + 5000 });
    rt.enterScreen('ekran1');
    expect(rt.tick(1000).effects).toEqual([]);
    now += 6000;
    expect(JSON.stringify(rt.tick(100).effects)).toContain('finish');
  });
  it('AC-25 · без часов комнаты таймер-блок идёт свои секунды', () => {
    const d = buildDoc({ blocks: [b('timer', 'taimer', { props: { mode: 'roomDeadline', seconds: 30 } })] });
    const rt = createRuntime(d, { seed: 1 });
    rt.enterScreen('ekran1');
    expect(rt.timerRemaining('taimer')).toBe(30_000);
    rt.tick(1000);
    expect(rt.timerRemaining('taimer')).toBe(29_000);
  });
});

describe('CN-07 · окно «по датам» по часам сервера', () => {
  it('CN-07 · телефон переведён на год вперёд — окно календаря не открывается: считаются часы сервера', () => {
    const at = '2026-12-24T00:00';
    const server = Date.UTC(2026, 11, 20, 12);
    const phone = server + 365 * 86_400_000;
    const skew = phone - server;
    const byServer = roomDateCheck({ now: () => phone - skew, timeZone: 'Europe/Moscow' });
    const byPhone = roomDateCheck({ now: () => phone, timeZone: 'Europe/Moscow' });
    expect(byServer({ kind: 'roomDate', op: 'after', at })).toBe(false);
    expect(byPhone({ kind: 'roomDate', op: 'after', at })).toBe(true);
    expect(roomDateCheck({ now: () => Date.UTC(2026, 11, 23, 21, 0, 1), timeZone: 'Europe/Moscow' })({ kind: 'roomDate', op: 'after', at })).toBe(true);
    expect(roomDateCheck({ now: () => Date.UTC(2026, 11, 23, 20, 59, 59), timeZone: 'Europe/Moscow' })({ kind: 'roomDate', op: 'after', at })).toBe(false);
  });
});
