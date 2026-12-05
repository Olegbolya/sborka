import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema } from '@blokum/db';
import { type ProjectDocument } from '@blokum/schema';
import { API_PREFIX } from '../src/app.js';
import type { CaptchaVerifier } from '../src/auth/captcha.js';
import type { OtpSender } from '../src/auth/otp-sender.js';
import { type RoomDrawView } from '../src/rooms/room-draw.service.js';
import { type RoomEventView, type RoomJournal, type RoomMessageView, type RoomStateAnswer, type RoomVariableEventView } from '../src/rooms/room-state.service.js';
import { createTestDb, pgSkipGuard, startTestApp, type TestApp, type TestDb } from './helpers.js';

const OPERATOR = { name: 'ИП Петрова Анна Сергеевна', email: 'anna@studio.ru', inn: '123456789012', purpose: 'Проведение игры', retentionPeriod: '1 месяц' };
const messages = (events: RoomEventView[]): RoomMessageView[] => events.filter((e): e is RoomMessageView => e.kind === 'MESSAGE');

describe('AC-22 · жеребьёвка пар на сервере: пары в личной переменной, «Тебе выпал …», замена и повтор организатором', () => {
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
  const browser = (method: 'get' | 'post' | 'delete', url: string, key?: string, body?: unknown, ip?: string) => {
    const r = request(t.http())[method](`/${API_PREFIX}${url}`).set('X-Blokum-CSRF', '1').set('X-Forwarded-For', ip ?? `10.9.${Math.floor(++ipCounter / 250)}.${(ipCounter % 250) + 1}`);
    if (key) r.set('Cookie', key);
    return body === undefined ? r : r.send(body as object);
  };
  const keyOf = (res: request.Response): string => ((res.headers['set-cookie'] ?? []) as unknown as string[]).find((c) => c.startsWith('bk_room_'))!.split(';')[0]!;

  async function login(role: 'USER' | 'MODERATOR' = 'USER'): Promise<{ cookie: string; id: string }> {
    await db.db.delete(schema.otpRequests);
    const phone = `+7906${String(5000000 + ++phoneCounter).slice(-7)}`;
    await request(t.http()).post(`/${API_PREFIX}/auth/otp/request`).set('X-Blokum-CSRF', '1').send({ phone, captchaToken: 'ok' }).expect(200);
    const { code } = sentCodes.pop()!;
    const res = await request(t.http()).post(`/${API_PREFIX}/auth/otp/verify`).set('X-Blokum-CSRF', '1').send({ phone, code }).expect(200);
    const cookie = ((res.headers['set-cookie'] ?? []) as string[]).find((c) => c.startsWith('session='))!.split(';')[0]!;
    const [u] = await db.db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.phoneE164, phone));
    if (role !== 'USER') await db.db.update(schema.users).set({ role }).where(eq(schema.users.id, u!.id));
    return { cookie, id: u!.id };
  }

  /** A published game: the room on, a variable «кому_дарю» (у каждого своя) and «собралось 4 → жеребьёвка пар». */
  async function startRoom() {
    const owner = await login();
    const created = (await call(owner.cookie, 'post', '/projects', { title: 'Тридцать дней' }).expect(200)).body as { id: string; document: ProjectDocument; draftVersionNumber: number };
    const doc = created.document;
    doc.settings.room = { enabled: true, maxMembers: 20, journal: 'organizer' };
    doc.variables.push({ id: 'komu_daryu', name: 'кому_дарю', type: 'text', initial: '', saveToAnswers: false, room: { scope: 'member', public: false, hidden: false } });
    doc.rules.push({ id: 'pravilo_santa', name: 'Тайный Санта', enabled: true, priority: 0, once: false, when: { kind: 'room', event: 'gathered', count: 4 }, do: [{ kind: 'drawPairs', variableId: 'komu_daryu', notify: true, text: 'Тебе выпал {{пара}}. Лимит подарка — 1000 ₽' }] } as never);
    const saved = await call(owner.cookie, 'put', `/projects/${created.id}/draft`, { document: doc }).set('If-Match', String(created.draftVersionNumber));
    if (saved.status !== 200) throw new Error(JSON.stringify(saved.body).slice(0, 1500));
    await call(owner.cookie, 'patch', `/projects/${created.id}/operator-info`, OPERATOR).expect(200);
    await call(owner.cookie, 'post', `/projects/${created.id}/dpa-accept`).expect(200);
    await call(owner.cookie, 'post', `/projects/${created.id}/operator-ack`).expect(200);
    const pub = await call(owner.cookie, 'post', `/projects/${created.id}/publish`);
    if (pub.status !== 200) throw new Error(JSON.stringify(pub.body));
    const { code } = (await call(owner.cookie, 'post', `/projects/${created.id}/rooms`).expect(201)).body as { code: string };
    return { owner, id: created.id, code };
  }

  const join = async (code: string, name: string) => {
    const res = await browser('post', `/rooms/${code}/join`, undefined, { name, consent: true }).expect(200);
    return { key: keyOf(res), id: (res.body as { me: { id: string } }).me.id };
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

  const state = async (code: string, key: string) => (await browser('get', `/rooms/${code}/state?since=0`, key).expect(200)).body as RoomStateAnswer;
  const draws = async (owner: { cookie: string }, id: string, code: string) => ((await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}/draws`).expect(200)).body as { draws: RoomDrawView[] }).draws;
  const pairsOf = (d: RoomDrawView[]) => new Map(d[0]!.pairs.map((p) => [p.memberId, p.pair]));

  it('AC-22 · собралось 4 → каждому выпал другой, имя пары только в своей переменной, «Тебе выпал …» лично', async () => {
    const { owner, id, code } = await startRoom();
    const people = [await join(code, 'Аня'), await join(code, 'Борис'), await join(code, 'Вера'), await join(code, 'Глеб')];
    const names = new Map(people.map((p, i) => [p.id, ['Аня', 'Борис', 'Вера', 'Глеб'][i]!]));
    const got = new Set<string>();
    for (const p of people) {
      const s = await state(code, p.key);
      const pair = s.values.mine.komu_daryu as string;
      expect(pair).not.toBe(names.get(p.id));
      expect([...names.values()]).toContain(pair);
      got.add(pair);
      // Only the own pair: the others' pairs are not in the answer.
      expect(Object.keys(s.values.members)).toEqual([]);
      expect(messages(s.events).filter((m) => m.to === p.id).map((m) => [m.from.kind, m.text])).toEqual([['SYSTEM', `Тебе выпал ${pair}. Лимит подарка — 1000 ₽`]]);
    }
    expect(got.size).toBe(4);
    const d = await draws(owner, id, code);
    expect(d).toMatchObject([{ variableId: 'komu_daryu', variableName: 'кому_дарю', ruleName: 'Тайный Санта' }]);
    expect(new Set(d[0]!.pairs.map((p) => p.pair)).size).toBe(4);
  });

  it('AC-22 · замена организатором: обмен пар двух участников, в журнале «организатор, когда, было → стало», себя вытянуть нельзя', async () => {
    const { owner, id, code } = await startRoom();
    const people = [await join(code, 'Аня'), await join(code, 'Борис'), await join(code, 'Вера'), await join(code, 'Глеб')];
    const name = (mid: string) => ['Аня', 'Борис', 'Вера', 'Глеб'][people.findIndex((p) => p.id === mid)]!;
    const before = pairsOf(await draws(owner, id, code));
    // A pair of members whose exchange is allowed, and one that is not (if it exists for this draw).
    const ids = people.map((p) => p.id);
    let ok: [string, string] | null = null;
    let bad: [string, string] | null = null;
    for (const a of ids) for (const b of ids) {
      if (a >= b) continue;
      const self = before.get(b) === name(a) || before.get(a) === name(b);
      if (self) bad ??= [a, b];
      else ok ??= [a, b];
    }
    expect(ok).not.toBeNull();
    const [a, b] = ok!;
    const after = pairsOf(((await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/draws/swap`, { variableId: 'komu_daryu', a, b }).expect(200)).body as { draws: RoomDrawView[] }).draws);
    expect(after.get(a)).toBe(before.get(b));
    expect(after.get(b)).toBe(before.get(a));
    const journal = (await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}/journal`).expect(200)).body as RoomJournal;
    const swaps = journal.events.filter((e): e is RoomVariableEventView => e.kind === 'VARIABLE' && e.note === 'Замена получателя');
    expect(swaps.map((e) => [e.actor.kind, e.memberId, e.before, e.after])).toEqual([
      ['ORGANIZER', a, before.get(a), before.get(b)],
      ['ORGANIZER', b, before.get(b), before.get(a)],
    ]);
    for (const e of swaps) expect(Number.isNaN(Date.parse(e.at))).toBe(false);
    // The member learns the new pair personally.
    const sa = await state(code, people[ids.indexOf(a)]!.key);
    expect(sa.values.mine.komu_daryu).toBe(before.get(b));
    expect(messages(sa.events).at(-1)?.text).toBe(`Тебе выпал ${before.get(b)}. Лимит подарка — 1000 ₽`);
    if (bad) {
      const fresh = pairsOf(await draws(owner, id, code));
      const [x, y] = bad;
      const stillBad = fresh.get(y) === name(x) || fresh.get(x) === name(y);
      if (stillBad) expect((await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/draws/swap`, { variableId: 'komu_daryu', a: x, b: y }).expect(400)).body.error.message).toBe('После замены участник вытянул бы сам себя.');
    }
    expect((await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/draws/swap`, { variableId: 'komu_daryu', a, b: a }).expect(400)).body.error.message).toBe('Выберите двух разных участников.');
    expect((await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/draws/swap`, { variableId: 'chuzhaya', a, b }).expect(400)).body.error.message).toBe('В этой игре нет такой жеребьёвки.');
  });

  it('AC-22 · повторная жеребьёвка организатором: снова у каждого другой, записи «Жеребьёвка» от организатора; ушедший без пары; после конца игры — нельзя', async () => {
    const { owner, id, code } = await startRoom();
    const people = [await join(code, 'Аня'), await join(code, 'Борис'), await join(code, 'Вера'), await join(code, 'Глеб'), await join(code, 'Дина')];
    expect(pairsOf(await draws(owner, id, code)).get(people[4]!.id)).toBe('');
    // Дина came after the draw: the draw made again includes her.
    const again = pairsOf(((await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/draws/redraw`, { variableId: 'komu_daryu' }).expect(200)).body as { draws: RoomDrawView[] }).draws);
    expect([...again.values()].filter((v) => v !== '')).toHaveLength(5);
    expect(new Set(again.values()).size).toBe(5);
    const journal = (await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}/journal`).expect(200)).body as RoomJournal;
    expect(journal.events.some((e) => e.kind === 'VARIABLE' && e.actor.kind === 'ORGANIZER' && e.note === 'Жеребьёвка')).toBe(true);
    await browser('post', `/rooms/${code}/leave`, people[4]!.key).expect(200);
    const third = pairsOf(((await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/draws/redraw`, { variableId: 'komu_daryu' }).expect(200)).body as { draws: RoomDrawView[] }).draws);
    expect(third.has(people[4]!.id)).toBe(false);
    expect((await state(code, people[0]!.key)).values.mine.komu_daryu).not.toBe('Дина');
    await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/finish`).expect(200);
    expect((await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/draws/redraw`, { variableId: 'komu_daryu' }).expect(403)).body.error.message).toBe('Игра завершена — изменить уже ничего нельзя.');
  });

  it('AC-22 · чужой организатор жеребьёвку не видит и не меняет', async () => {
    const { id, code } = await startRoom();
    const stranger = await login();
    await call(stranger.cookie, 'get', `/projects/${id}/rooms/${code}/draws`).expect(404);
    await call(stranger.cookie, 'post', `/projects/${id}/rooms/${code}/draws/redraw`, { variableId: 'komu_daryu' }).expect(404);
  });
});
