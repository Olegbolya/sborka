import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { runRoomEvent, schema } from '@blokum/db';
import { type ProjectDocument } from '@blokum/schema';
import { API_PREFIX } from '../src/app.js';
import type { CaptchaVerifier } from '../src/auth/captcha.js';
import type { OtpSender } from '../src/auth/otp-sender.js';
import { type RoomEventView, type RoomJournal, type RoomMessageView, type RoomStateAnswer, STATE_CACHE_MS } from '../src/rooms/room-state.service.js';
import { type RoomClockView, type RoomTaskRow } from '../src/rooms/room-tasks.service.js';
import { createTestDb, pgSkipGuard, startTestApp, type TestApp, type TestDb } from './helpers.js';

const OPERATOR = { name: 'ИП Петрова Анна Сергеевна', email: 'anna@studio.ru', inn: '123456789012', purpose: 'Проведение игры', retentionPeriod: '1 месяц' };
const messages = (events: RoomEventView[]): RoomMessageView[] => events.filter((e): e is RoomMessageView => e.kind === 'MESSAGE');
const NAMES = ['Аня', 'Борис', 'Вера', 'Глеб', 'Дина', 'Егор', 'Жанна', 'Зина', 'Илья', 'Кира'];

describe('AC-25 · задания и общий срок комнаты на сервере', () => {
  const pg = pgSkipGuard();
  let t: TestApp;
  let db: TestDb;
  let phoneCounter = 0;
  let ipCounter = 0;
  const sentCodes: { phone: string; code: string }[] = [];

  const call = (cookie: string, method: 'get' | 'post' | 'put' | 'patch', url: string, body?: unknown) => {
    const r = request(t.http())[method](`/${API_PREFIX}${url}`).set('Cookie', cookie).set('X-Blokum-CSRF', '1');
    return body === undefined ? r : r.send(body as object);
  };
  const browser = (method: 'get' | 'post' | 'delete', url: string, key?: string, body?: unknown) => {
    const r = request(t.http())[method](`/${API_PREFIX}${url}`).set('X-Blokum-CSRF', '1').set('X-Forwarded-For', `10.8.${Math.floor(++ipCounter / 250)}.${(ipCounter % 250) + 1}`);
    if (key) r.set('Cookie', key);
    return body === undefined ? r : r.send(body as object);
  };
  const keyOf = (res: request.Response): string => ((res.headers['set-cookie'] ?? []) as unknown as string[]).find((c) => c.startsWith('bk_room_'))!.split(';')[0]!;

  async function login(): Promise<{ cookie: string; id: string }> {
    await db.db.delete(schema.otpRequests);
    const phone = `+7907${String(5000000 + ++phoneCounter).slice(-7)}`;
    await request(t.http()).post(`/${API_PREFIX}/auth/otp/request`).set('X-Blokum-CSRF', '1').send({ phone, captchaToken: 'ok' }).expect(200);
    const { code } = sentCodes.pop()!;
    const res = await request(t.http()).post(`/${API_PREFIX}/auth/otp/verify`).set('X-Blokum-CSRF', '1').send({ phone, code }).expect(200);
    const cookie = ((res.headers['set-cookie'] ?? []) as string[]).find((c) => c.startsWith('session='))!.split(';')[0]!;
    const [u] = await db.db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.phoneE164, phone));
    return { cookie, id: u!.id };
  }

  /**
   * A published game with a deadline «через 2 часа», a number «очки» of each member and the rules: three members gathered — everyone gets the
   * task «найдите ёлку» (term — the deadline, 5 points, the member marks it done), and «покажите ёлку» (no points, only the organizer marks it);
   * «Задание выполнено» says it in the feed; the deadline of the room says «время вышло» by itself.
   */
  async function startRoom() {
    const owner = await login();
    const created = (await call(owner.cookie, 'post', '/projects', { title: 'Адвент' }).expect(200)).body as { id: string; document: ProjectDocument; draftVersionNumber: number };
    const doc = created.document;
    doc.settings.room = { enabled: true, maxMembers: 30, journal: 'organizer', deadline: { mode: 'afterStart', amount: 2, unit: 'hours' } } as never;
    doc.variables.push({ id: 'ochki_igry', name: 'очки', type: 'number', initial: 0, saveToAnswers: false, room: { scope: 'member', public: true, hidden: false } } as never);
    (doc as unknown as { rules: unknown[] }).rules.push(
      { id: 'pravilo_vydat', name: 'Выдать задания', enabled: true, priority: 0, once: false, when: { kind: 'room', event: 'gathered', count: 3 }, do: [
        { kind: 'task', command: 'issue', key: 'yolochka', text: 'Найдите ёлку до конца игры', to: 'all', due: 'deadline', points: 5, variableId: 'ochki_igry', selfComplete: true, who: 'subject' },
        { kind: 'task', command: 'issue', key: 'pokazat', text: 'Покажите ёлку организатору', to: 'all', due: 'after', amount: 30, unit: 'minutes', selfComplete: false, who: 'subject' },
      ] },
      { id: 'pravilo_gotovo', name: 'Ёлка найдена', enabled: true, priority: 0, once: false, when: { kind: 'room', event: 'taskDone', taskKey: 'yolochka' }, do: [{ kind: 'sendMessage', to: 'feed', from: 'system', text: 'Ёлку нашёл(а) {{о_ком}}' }] },
      { id: 'pravilo_srok', name: 'Время вышло', enabled: true, priority: 0, once: false, when: { kind: 'roomTime', mode: 'deadline' }, do: [{ kind: 'sendMessage', to: 'feed', from: 'system', text: 'Время вышло' }] },
    );
    const saved = await call(owner.cookie, 'put', `/projects/${created.id}/draft`, { document: doc }).set('If-Match', String(created.draftVersionNumber));
    if (saved.status !== 200) throw new Error(JSON.stringify(saved.body).slice(0, 1500));
    await call(owner.cookie, 'patch', `/projects/${created.id}/operator-info`, OPERATOR).expect(200);
    await call(owner.cookie, 'post', `/projects/${created.id}/dpa-accept`).expect(200);
    await call(owner.cookie, 'post', `/projects/${created.id}/operator-ack`).expect(200);
    const pub = await call(owner.cookie, 'post', `/projects/${created.id}/publish`);
    if (pub.status !== 200) throw new Error(JSON.stringify(pub.body));
    const { code } = (await call(owner.cookie, 'post', `/projects/${created.id}/rooms`).expect(201)).body as { code: string };
    const [room] = await db.db.select({ id: schema.rooms.id, startedAt: schema.rooms.startedAt }).from(schema.rooms).where(eq(schema.rooms.code, code));
    return { owner, id: created.id, code, roomId: room!.id, startedAt: room!.startedAt };
  }

  const join = async (code: string, name: string) => {
    const res = await browser('post', `/rooms/${code}/join`, undefined, { name, consent: true }).expect(200);
    return { key: keyOf(res), id: (res.body as { me: { id: string } }).me.id, name };
  };
  const crowd = async (code: string, n: number) => {
    const out = [];
    for (const name of NAMES.slice(0, n)) out.push(await join(code, name));
    return out;
  };
  beforeAll(async () => {
    try {
      db = await createTestDb();
      const otpSender: OtpSender = { sendCode: vi.fn((phone: string, code: string) => (sentCodes.push({ phone, code }), Promise.resolve())) };
      const captchaVerifier: CaptchaVerifier = { verify: () => Promise.resolve(true) };
      t = await startTestApp({ db: db.db, otpSender, captchaVerifier }, { phoneLogin: true, playLimits: { startsPerHourPerIp: 1000, answersPerMinutePerSession: 1000, roomJoinsPerHourPerIp: 1000, reportsPerHourPerIp: 1000 } });
    } catch (e) {
      if ((e as { code?: string }).code === 'ECONNREFUSED') pg.skip();
    }
  });
  afterAll(async () => {
    await t?.app.close();
    await db?.drop();
  });

  const lastAsked = new Map<string, number>();
  const state = async (code: string, key: string) => {
    const wait = (lastAsked.get(`${code}${key}`) ?? 0) + STATE_CACHE_MS + 30 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastAsked.set(`${code}${key}`, Date.now());
    return (await browser('get', `/rooms/${code}/state?since=0`, key).expect(200)).body as RoomStateAnswer & { tasks: Array<{ id: string; text: string; status: string; dueAt: number | null; points: number | null; selfComplete: boolean; overdue: boolean }>; clock: RoomClockView };
  };
  const panel = async (owner: { cookie: string }, id: string, code: string) => (await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}/tasks`).expect(200)).body as { tasks: RoomTaskRow[]; clock: RoomClockView };

  it('AC-25 · задания выдаются всем, когда собрались трое; у каждого — только свои; срок комнаты и срок задания одинаковы у всех, время сервера приходит с ответом', async () => {
    const { owner, id, code, startedAt } = await startRoom();
    const people = await crowd(code, 3);
    const answers = [];
    for (const p of people) answers.push(await state(code, p.key));
    for (const s of answers) {
      expect(s.tasks.map((x) => x.text).sort()).toEqual(['Найдите ёлку до конца игры', 'Покажите ёлку организатору']);
      expect(s.tasks.every((x) => x.status === 'OPEN' && !x.overdue)).toBe(true);
    }
    const deadline = startedAt.getTime() + 2 * 3_600_000;
    expect(answers.map((s) => s.clock.deadlineAt)).toEqual([deadline, deadline, deadline]);
    expect(answers.every((s) => Math.abs(s.clock.now - Date.now()) < 5000)).toBe(true);
    // The term of the first task is the deadline of the room, the term of the second — half an hour after it was given: the same for all.
    expect(new Set(answers.map((s) => s.tasks.find((x) => x.text.startsWith('Найдите'))!.dueAt)).size).toBe(1);
    expect(answers[0]!.tasks.find((x) => x.text.startsWith('Найдите'))!.dueAt).toBe(deadline);
    // Nobody sees the task of another member: the ids of the tasks differ and the organizer's panel has all six.
    expect(new Set(answers.flatMap((s) => s.tasks.map((x) => x.id))).size).toBe(6);
    const all = await panel(owner, id, code);
    expect(all.tasks).toHaveLength(6);
    expect(all.clock.deadlineAt).toBe(deadline);
    // A fourth member who comes later does not get the tasks again (they were given when three had gathered).
    const late = await join(code, 'Глеб');
    expect((await state(code, late.key)).tasks).toEqual([]);
  });

  it('AC-25 · участник сам отмечает задание: баллы идут ему, правило «Задание выполнено» пишет в ленту; повторно, чужое и «только организатор» — отказ', async () => {
    const { owner, id, code } = await startRoom();
    const people = await crowd(code, 3);
    const [a, b] = people as [typeof people[number], typeof people[number]];
    const sa = await state(code, a.key);
    const sb = await state(code, b.key);
    const tree = sa.tasks.find((x) => x.text.startsWith('Найдите'))!;
    const show = sa.tasks.find((x) => x.text.startsWith('Покажите'))!;
    // Somebody else's task is not found; a task that only the organizer marks is refused.
    await browser('post', `/rooms/${code}/tasks/${tree.id}/complete`, b.key).expect(404);
    await browser('post', `/rooms/${code}/tasks/${show.id}/complete`, a.key).expect(403);
    await browser('post', `/rooms/${code}/tasks/${sb.tasks[0]!.id}/complete`, undefined).expect((r) => expect([401, 403]).toContain(r.status));
    const done = (await browser('post', `/rooms/${code}/tasks/${tree.id}/complete`, a.key).expect(200)).body as { task: { status: string } };
    expect(done.task.status).toBe('DONE');
    await browser('post', `/rooms/${code}/tasks/${tree.id}/complete`, a.key).expect(409);
    const after = await state(code, a.key);
    expect(after.tasks.find((x) => x.id === tree.id)!.status).toBe('DONE');
    expect(after.values.members[a.id]?.ochki_igry ?? after.values.mine?.ochki_igry).toBe(5);
    const other = await state(code, b.key);
    expect(other.tasks.find((x) => x.text.startsWith('Найдите'))!.status).toBe('OPEN');
    expect(messages(other.events).map((m) => m.text)).toContain('Ёлку нашёл(а) Аня');
    // The journal of the organizer tells it; a member never gets a line «TASK».
    const journal = (await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}/journal`).expect(200)).body as RoomJournal;
    expect(journal.events.filter((e) => e.kind === 'TASK').map((e) => (e as { text: string }).text).join('\n')).toContain('выполнено — отметил(а) сам(а)');
    expect(JSON.stringify(after.events)).not.toContain('"kind":"TASK"');
  });

  it('AC-25 · организатор отмечает любое задание; исключённому баллы не начисляются, но задание закрывается; чужой организатор — 404; в завершённой игре нельзя', async () => {
    const { owner, id, code } = await startRoom();
    const people = await crowd(code, 3);
    const before = await panel(owner, id, code);
    const taskOf = (memberId: string, start: string) => before.tasks.find((x) => x.memberId === memberId && x.text.startsWith(start))!;
    const shown = (await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/tasks/${taskOf(people[0]!.id, 'Покажите').id}/complete`).expect(200)).body as { task: { status: string } };
    expect(shown.task.status).toBe('DONE');
    // The member is out of the game: the task closes, the points do not go.
    await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/member-status`, { memberId: people[1]!.id, mode: 'exclude', points: 'freeze' }).expect(200);
    await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/tasks/${taskOf(people[1]!.id, 'Найдите').id}/complete`).expect(200);
    const journal = (await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}/journal`).expect(200)).body as RoomJournal;
    const text = journal.events.filter((e) => e.kind === 'TASK').map((e) => (e as { text: string }).text).join('\n');
    expect(text).toContain('отметил организатор');
    expect(text).toContain('баллы не начислены');
    expect(journal.values.members[people[1]!.id]?.ochki_igry ?? 0).toBe(0);
    const stranger = await login();
    await call(stranger.cookie, 'get', `/projects/${id}/rooms/${code}/tasks`).expect(404);
    await call(stranger.cookie, 'post', `/projects/${id}/rooms/${code}/tasks/${taskOf(people[2]!.id, 'Найдите').id}/complete`).expect(404);
    await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/finish`).expect(200);
    await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/tasks/${taskOf(people[2]!.id, 'Найдите').id}/complete`).expect(403);
  });

  it('AC-25 · правило «в срок комнаты» срабатывает ровно один раз, когда срок наступил; после срока невыполненное задание «просрочено»', async () => {
    const { id, owner, code, roomId, startedAt } = await startRoom();
    const people = await crowd(code, 3);
    const deadline = startedAt.getTime() + 2 * 3_600_000;
    const event = { kind: 'time' as const, actor: null, subject: null, ruleId: 'pravilo_srok' };
    expect((await runRoomEvent(db.db, roomId, event, { at: deadline })).ran).toBe(1);
    expect((await runRoomEvent(db.db, roomId, event, { at: deadline })).ran).toBe(0);
    const s = await state(code, people[0]!.key);
    expect(messages(s.events).filter((m) => m.text === 'Время вышло')).toHaveLength(1);
    // The clock of the server decides what is overdue: a minute after the deadline the first task is, the one of half an hour is too.
    await db.db.update(schema.roomTasks).set({ dueAt: new Date(Date.now() - 60_000) }).where(eq(schema.roomTasks.memberId, people[0]!.id));
    const late = await state(code, people[0]!.key);
    expect(late.tasks.every((x) => x.overdue)).toBe(true);
    expect((await state(code, people[1]!.key)).tasks.every((x) => !x.overdue)).toBe(true);
    expect((await panel(owner, id, code)).tasks.filter((x) => x.overdue)).toHaveLength(2);
  });
});
