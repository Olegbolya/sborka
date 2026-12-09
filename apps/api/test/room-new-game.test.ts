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

describe('AC-23, TPL-05, Q-06 · «Новая игра»: кнопка-ссылка в сообщении и метки точек доступа', () => {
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

  /** A published game whose rule sends a message with a button to a template at the moment a member comes in. */
  async function startGame(link: Record<string, unknown> | null = { templateSlug: 'ofis-kvest', linkLabel: 'Собрать такую же' }) {
    const owner = await login();
    const created = (await call(owner.cookie, 'post', '/projects', { title: 'Офисный квест' }).expect(200)).body as { id: string; document: ProjectDocument; draftVersionNumber: number };
    const doc = created.document;
    doc.settings.room = { enabled: true, maxMembers: 30, journal: 'organizer' } as never;
    (doc as unknown as { rules: unknown[] }).rules.push({
      id: 'pravilo_privet',
      name: 'Привет с кнопкой',
      enabled: true,
      priority: 0,
      once: false,
      when: { kind: 'room', event: 'joined' },
      do: [{ kind: 'sendMessage', to: 'actor', from: 'system', text: 'Понравилась игра? Сделайте свою.', ...(link ?? {}) }],
    });
    const saved = await call(owner.cookie, 'put', `/projects/${created.id}/draft`, { document: doc }).set('If-Match', String(created.draftVersionNumber));
    if (saved.status !== 200) throw new Error(JSON.stringify(saved.body).slice(0, 1500));
    await call(owner.cookie, 'patch', `/projects/${created.id}/operator-info`, OPERATOR).expect(200);
    await call(owner.cookie, 'post', `/projects/${created.id}/dpa-accept`).expect(200);
    await call(owner.cookie, 'post', `/projects/${created.id}/operator-ack`).expect(200);
    const pub = await call(owner.cookie, 'post', `/projects/${created.id}/publish`);
    if (pub.status !== 200) throw new Error(JSON.stringify(pub.body));
    const { code } = (await call(owner.cookie, 'post', `/projects/${created.id}/rooms`).expect(201)).body as { code: string };
    // Several access points (a place each) are a matter of the tariff.
    await db.db.insert(schema.subscriptions).values({ userId: owner.id, planCode: 'PRO', period: 'MONTH', status: 'ACTIVE', currentPeriodStart: new Date(Date.now() - 86_400_000), currentPeriodEnd: new Date(Date.now() + 29 * 86_400_000) });
    return { owner, id: created.id, code, doc, draft: created.draftVersionNumber };
  }

  const join = async (code: string, name: string, source?: string) => {
    const res = await browser('post', `/rooms/${code}/join`, undefined, { name, consent: true, ...(source ? { source } : {}) }).expect(200);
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

  type StateAnswer = { events: Array<{ kind: string; text?: string; link?: { slug: string; label: string } }> };
  const stateOf = async (code: string, key: string) => (await browser('get', `/rooms/${code}/state?since=0`, key).expect(200)).body as StateAnswer;

  it('AC-23, TPL-05 · сообщение правила приходит участнику с кнопкой на /t/{адрес}; подпись и адрес — из правила', async () => {
    const { code } = await startGame();
    const a = await join(code, 'Аня');
    const msg = (await stateOf(code, a.key)).events.find((e) => e.kind === 'MESSAGE');
    expect(msg?.text).toBe('Понравилась игра? Сделайте свою.');
    expect(msg?.link).toEqual({ slug: 'ofis-kvest', label: 'Собрать такую же' });
  });

  it('AC-23 · сообщение без кнопки приходит без ссылки; личное сообщение с кнопкой не видно другому участнику', async () => {
    const plain = await startGame(null);
    const p = await join(plain.code, 'Аня');
    const pm = (await stateOf(plain.code, p.key)).events.find((e) => e.kind === 'MESSAGE');
    expect(pm?.text).toBe('Понравилась игра? Сделайте свою.');
    expect(pm).not.toHaveProperty('link');

    const { code } = await startGame();
    const a = await join(code, 'Аня');
    const b = await join(code, 'Борис');
    expect((await stateOf(code, a.key)).events.filter((e) => e.kind === 'MESSAGE')).toHaveLength(1);
    expect((await stateOf(code, b.key)).events.filter((e) => e.kind === 'MESSAGE')).toHaveLength(1);
    // The message of Аня is hers alone: Борис sees only his own, with the same button.
    expect((await stateOf(code, b.key)).events.filter((e) => e.kind === 'MESSAGE')[0]?.link?.slug).toBe('ofis-kvest');
  });

  it('AC-23 · адрес шаблона без подписи (или наоборот) и адрес не из латиницы не сохраняются', async () => {
    const { owner, id, doc, draft } = await startGame();
    const rule = (doc as unknown as { rules: Array<{ do: Array<Record<string, unknown>> }> }).rules.at(-1)!;
    const bad = async (patch: Record<string, unknown>, version: number) => {
      const action = rule.do[0]!;
      const before = { ...action };
      delete action.linkLabel;
      delete action.templateSlug;
      Object.assign(action, patch);
      const res = await call(owner.cookie, 'put', `/projects/${id}/draft`, { document: doc }).set('If-Match', String(version));
      Object.assign(action, before);
      return res;
    };
    expect((await bad({ templateSlug: 'ofis-kvest' }, draft + 1)).status).toBeGreaterThanOrEqual(400);
    expect((await bad({ linkLabel: 'Собрать' }, draft + 1)).status).toBeGreaterThanOrEqual(400);
    expect((await bad({ templateSlug: 'Офис квест', linkLabel: 'Собрать' }, draft + 1)).status).toBeGreaterThanOrEqual(400);
  });

  it('Q-06 · вход по QR с меткой точки доступа считается открытием этой точки и проекта; чужой и неизвестный код не считается', async () => {
    const { owner, id, code } = await startGame();
    const point = (await call(owner.cookie, 'post', `/projects/${id}/access-points`, { label: 'serial-office-3', kind: 'QR' }).expect(200)).body as { id: string; code: string };
    const other = (await call(owner.cookie, 'post', `/projects/${id}/access-points`, { label: 'serial-office-4', kind: 'QR' }).expect(200)).body as { id: string; code: string };
    await join(code, 'Аня', point.code);
    await join(code, 'Борис', point.code);
    await join(code, 'Вера', other.code);
    await join(code, 'Гена', 'net-takogo-koda');
    await join(code, 'Даша');
    const rows = await db.db.select().from(schema.projectStatsDaily).where(eq(schema.projectStatsDaily.projectId, id));
    const opens = (apId: string) => rows.filter((r) => r.accessPointId === apId).reduce((s, r) => s + r.opens, 0);
    expect(opens(point.id)).toBe(2);
    expect(opens(other.id)).toBe(1);
    expect(opens('')).toBe(3);
  });

  it('Q-06 · возвращение того же браузера входом не считается; QR комнаты с меткой кодирует /g/{код}?s={метка}, чужая метка отвергается без ошибки', async () => {
    const { owner, id, code } = await startGame();
    const point = (await call(owner.cookie, 'post', `/projects/${id}/access-points`, { label: 'serial-office-3', kind: 'QR' }).expect(200)).body as { id: string; code: string };
    const a = await join(code, 'Аня', point.code);
    await browser('post', `/rooms/${code}/leave`, a.key).expect(200);
    await browser('post', `/rooms/${code}/join`, a.key, { source: point.code }).expect(200);
    const rows = await db.db.select().from(schema.projectStatsDaily).where(eq(schema.projectStatsDaily.projectId, id));
    expect(rows.filter((r) => r.accessPointId === point.id).reduce((s, r) => s + r.opens, 0)).toBe(1);

    const withPoint = await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}/qr.svg?point=${point.code}`).expect(200);
    const plain = await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}/qr.svg`).expect(200);
    const unknown = await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}/qr.svg?point=net-takogo`).expect(200);
    // The pictures of two different addresses differ; an unknown label gives the plain QR.
    const picture = (r: request.Response) => Buffer.from(r.body as Buffer).toString('utf8');
    expect(picture(withPoint)).not.toBe(picture(plain));
    expect(picture(unknown)).toBe(picture(plain));
  });

  it('Q-06 · начатые и завершённые прохождения участника комнаты идут в статистику точки (source у начала прохождения)', async () => {
    const { owner, id, code } = await startGame();
    const point = (await call(owner.cookie, 'post', `/projects/${id}/access-points`, { label: 'serial-office-3', kind: 'QR' }).expect(200)).body as { id: string; code: string };
    const a = await join(code, 'Аня', point.code);
    const started = await browser('post', `/play/${id}/sessions`, a.key, { source: point.code, room: code, deviceToken: 'dev-room-1' });
    expect([200, 201]).toContain(started.status);
    const [session] = await db.db.select().from(schema.participantSessions).where(eq(schema.participantSessions.projectId, id));
    expect(session?.accessPointId).toBe(point.id);
  });
});
