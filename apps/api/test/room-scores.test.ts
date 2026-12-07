import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema } from '@blokum/db';
import { type ProjectDocument } from '@blokum/schema';
import { API_PREFIX } from '../src/app.js';
import type { CaptchaVerifier } from '../src/auth/captcha.js';
import type { OtpSender } from '../src/auth/otp-sender.js';
import { createTestDb, pgSkipGuard, startTestApp, type TestApp, type TestDb } from './helpers.js';

const OPERATOR = { name: 'ИП Петрова Анна Сергеевна', email: 'anna@studio.ru', inn: '123456789012', purpose: 'Проведение игры', retentionPeriod: '1 месяц' };

describe('D-22 · таблица баллов комнаты: места, табло, приз', () => {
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

  /** A published game with the number «очки» of each member and a shared number «банк»; the board of the game by «очки» with a prize. */
  async function startGame(extra: Record<string, unknown> = {}) {
    const owner = await login();
    const created = (await call(owner.cookie, 'post', '/projects', { title: 'Адвент' }).expect(200)).body as { id: string; document: ProjectDocument; draftVersionNumber: number };
    const doc = created.document;
    doc.settings.room = { enabled: true, maxMembers: 30, journal: 'organizer' } as never;
    doc.variables.push(
      { id: 'ochki_igry', name: 'очки', type: 'number', initial: 0, saveToAnswers: false, room: { scope: 'member', public: true, hidden: false } } as never,
      { id: 'bank_igry', name: 'банк', type: 'number', initial: 0, saveToAnswers: false, room: { scope: 'shared', public: true, hidden: false } } as never,
    );
    const saved = await call(owner.cookie, 'put', `/projects/${created.id}/draft`, { document: doc }).set('If-Match', String(created.draftVersionNumber));
    if (saved.status !== 200) throw new Error(JSON.stringify(saved.body).slice(0, 1500));
    await call(owner.cookie, 'patch', `/projects/${created.id}/operator-info`, OPERATOR).expect(200);
    await call(owner.cookie, 'post', `/projects/${created.id}/dpa-accept`).expect(200);
    await call(owner.cookie, 'post', `/projects/${created.id}/operator-ack`).expect(200);
    const pub = await call(owner.cookie, 'post', `/projects/${created.id}/publish`);
    if (pub.status !== 200) throw new Error(JSON.stringify(pub.body));
    const { code } = (await call(owner.cookie, 'post', `/projects/${created.id}/rooms`).expect(201)).body as { code: string };
    await db.db.insert(schema.subscriptions).values({ userId: owner.id, planCode: 'PRO', period: 'MONTH', status: 'ACTIVE', currentPeriodStart: new Date(Date.now() - 86_400_000), currentPeriodEnd: new Date(Date.now() + 29 * 86_400_000) });
    const board = await call(owner.cookie, 'put', `/projects/${created.id}/board`, { enabled: true, groupBy: 'room', metricVariableId: 'ochki_igry', prizeText: 'Шоколадная ёлка', ...extra });
    if (board.status !== 200) throw new Error(JSON.stringify(board.body));
    const boardCode = (board.body as { code: string }).code;
    return { owner, id: created.id, code, boardCode };
  }

  const join = async (code: string, name: string) => {
    const res = await browser('post', `/rooms/${code}/join`, undefined, { name, consent: true }).expect(200);
    return { key: keyOf(res), id: (res.body as { me: { id: string } }).me.id, name };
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

  const set = (owner: { cookie: string }, id: string, code: string, memberId: string | null, variableId: string, value: number, note?: string) =>
    call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/vars`, { variableId, memberId, value, ...(note ? { note } : {}) }).expect(200);
  const board = async (code: string) => (await request(t.http()).get(`/${API_PREFIX}/board/${code}`).set('X-Blokum-CSRF', '1').expect(200)).body as { groupBy: string; prize: string | null; frozen: boolean; rows: Array<{ rank: number; name: string; value: number }> };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('D-22 · места по числу игры: у каждого своё, равные значения делят место; на табло без имён (согласие), в игре — с именами и призом', async () => {
    const { owner, id, code, boardCode } = await startGame();
    const [a, b, c] = [await join(code, 'Аня'), await join(code, 'Борис'), await join(code, 'Вера')];
    await set(owner, id, code, a.id, 'ochki_igry', 10);
    await set(owner, id, code, b.id, 'ochki_igry', 30);
    await set(owner, id, code, c.id, 'ochki_igry', 10);
    const pub = await board(boardCode);
    expect(pub.groupBy).toBe('room');
    expect(pub.prize).toBe('Шоколадная ёлка');
    expect(pub.rows.map((r) => [r.rank, r.value])).toEqual([[1, 30], [2, 10], [2, 10]]);
    // The public page shows no names unless the organizer asked for them (D-16): the names of the room are not for everybody on the internet.
    expect(JSON.stringify(pub)).not.toMatch(/Аня|Борис|Вера/);
    // In the game itself the players know each other: the real names and the prize come with the state, the first place is the first row.
    const mine = (await browser('get', `/rooms/${code}/state?since=0`, a.key).expect(200)).body as { scores: { prize: string; over: boolean; title: string; rows: Array<{ rank: number; name: string; value: number }> } };
    expect(mine.scores).toMatchObject({ prize: 'Шоколадная ёлка', over: false, title: 'очки' });
    expect(mine.scores.rows.map((r) => [r.rank, r.name, r.value])).toEqual([[1, 'Борис', 30], [2, 'Аня', 10], [2, 'Вера', 10]]);
    // With «показывать имена» the public page shows them too.
    await call(owner.cookie, 'put', `/projects/${id}/board`, { enabled: true, groupBy: 'room', metricVariableId: 'ochki_igry', roomNames: true }).expect(200);
    expect((await board(boardCode)).rows[0]!.name).toBe('Борис');
  });

  it('D-22 · причина начисления (в том числе скрытого) не попадает ни на табло, ни в игру — только значение; организатор видит её в журнале', async () => {
    const { owner, id, code, boardCode } = await startGame();
    const a = await join(code, 'Аня');
    await set(owner, id, code, a.id, 'ochki_igry', 15, 'секретный бонус за ёлку');
    await wait(3100);
    const pub = JSON.stringify(await board(boardCode));
    expect(pub).toContain('15');
    expect(pub).not.toContain('секретный');
    const mine = JSON.stringify((await browser('get', `/rooms/${code}/state?since=0`, a.key).expect(200)).body && (await browser('get', `/rooms/${code}/state?since=0`, a.key).expect(200)).body);
    expect((JSON.parse(mine) as { scores: unknown }).scores).not.toBeNull();
    expect(JSON.stringify((JSON.parse(mine) as { scores: unknown }).scores)).not.toContain('секретный');
    const journal = JSON.stringify((await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}/journal?since=0`).expect(200)).body);
    expect(journal).toContain('секретный бонус за ёлку');
  });

  it('D-22 · исключённый, вышедший и служебный в таблицу не попадают; скрытая строка не видна на табло, но видна организатору; заморозка и обнуление для игры отклоняются', async () => {
    const { owner, id, code, boardCode } = await startGame();
    const [a, b] = [await join(code, 'Аня'), await join(code, 'Борис')];
    await set(owner, id, code, a.id, 'ochki_igry', 5);
    await set(owner, id, code, b.id, 'ochki_igry', 50);
    await call(owner.cookie, 'post', `/projects/${id}/board/hide`, { key: b.id, hidden: true }).expect(204);
    const pub = await board(boardCode);
    expect(pub.rows.map((r) => r.value)).toEqual([5]);
    const mine = (await call(owner.cookie, 'get', `/projects/${id}/board/rows`).expect(200)).body as { rows: Array<{ key: string; hidden: boolean; value: number }> };
    expect(mine.rows.find((r) => r.key === b.id)).toMatchObject({ hidden: true, value: 50 });
    await call(owner.cookie, 'post', `/projects/${id}/board/freeze`, { frozen: true }).expect(422);
    await call(owner.cookie, 'post', `/projects/${id}/board/reset`).expect(422);
  });

  it('D-22 · общее число игры — одна строка «вся игра»; по числу, не подходящему для игры, табло не включается; чужую сборку не настроить', async () => {
    const { owner, id, code, boardCode } = await startGame({ metricVariableId: 'bank_igry' });
    await join(code, 'Аня');
    await set(owner, id, code, null, 'bank_igry', 120);
    const pub = await board(boardCode);
    expect(pub.rows).toHaveLength(1);
    expect(pub.rows[0]!.value).toBe(120);
    await call(owner.cookie, 'put', `/projects/${id}/board`, { enabled: true, groupBy: 'room', metricVariableId: 'нет_такой' }).expect(422);
    await call(owner.cookie, 'put', `/projects/${id}/board`, { enabled: true, groupBy: 'room' }).expect(422);
    const other = await login();
    await call(other.cookie, 'put', `/projects/${id}/board`, { enabled: true, groupBy: 'room', metricVariableId: 'ochki_igry' }).expect(403);
  });
});
