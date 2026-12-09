import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema } from '@blokum/db';
import { type ProjectDocument, createBlock } from '@blokum/schema';
import { API_PREFIX } from '../src/app.js';
import type { CaptchaVerifier } from '../src/auth/captcha.js';
import type { OtpSender } from '../src/auth/otp-sender.js';
import { type RoomEventView, type RoomJournal, type RoomMessageView, type RoomStateAnswer, STATE_CACHE_MS } from '../src/rooms/room-state.service.js';
import { type RoomKeysPanel } from '../src/rooms/room-keys.service.js';
import { createTestDb, pgSkipGuard, startTestApp, type TestApp, type TestDb } from './helpers.js';

const OPERATOR = { name: 'ИП Петрова Анна Сергеевна', email: 'anna@studio.ru', inn: '123456789012', purpose: 'Проведение игры', retentionPeriod: '1 месяц' };

describe('D-23 · D-24 · ключи служебного участника и блокировка', { timeout: 30_000 }, () => {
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

  async function startGame() {
    const owner = await login();
    const created = (await call(owner.cookie, 'post', '/projects', { title: 'Адвент' }).expect(200)).body as { id: string; document: ProjectDocument; draftVersionNumber: number };
    const doc = created.document;
    doc.settings.room = { enabled: true, maxMembers: 30, journal: 'organizer', serviceMembers: [{ id: 'sluzh_nol', name: 'Ноль', avatar: null }] } as never;
    doc.screens[0]!.blocks.push(createBlock('feed', { props: { show: 'all', allowSend: true, allowPersonal: true, allowReplies: true, sound: true, notifications: true } }));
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
    return { key: keyOf(res), id: (res.body as { me: { id: string } }).me.id, name };
  };
  const lastAsked = new Map<string, number>();
  const state = async (code: string, key: string) => {
    const wait = (lastAsked.get(`${code}${key}`) ?? 0) + STATE_CACHE_MS + 30 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastAsked.set(`${code}${key}`, Date.now());
    return (await browser('get', `/rooms/${code}/state?since=0`, key).expect(200)).body as RoomStateAnswer & { keys: Array<{ serviceId: string; name: string }> };
  };
  const base = (id: string, code: string) => `/projects/${id}/rooms/${code}`;
  const panel = async (owner: { cookie: string }, id: string, code: string) => (await call(owner.cookie, 'get', `${base(id, code)}/keys`).expect(200)).body as RoomKeysPanel;
  const journal = async (owner: { cookie: string }, id: string, code: string) => (await call(owner.cookie, 'get', `${base(id, code)}/journal?since=0`).expect(200)).body as RoomJournal;
  const say = (code: string, key: string, text: string, asService?: string) => browser('post', `/rooms/${code}/messages`, key, { text, ...(asService ? { asService } : {}) });
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('D-24 · ключ выдан: сообщение игрока подписано «Ноль», в журнале — «ключом: <имя>»; остальные видят только «Ноль»; после отзыва сервер отказывает', async () => {
    const { owner, id, code } = await startGame();
    const [anna, boris] = [await join(code, 'Аня'), await join(code, 'Борис')];
    const nol = (await panel(owner, id, code)).services[0]!;
    expect(nol.name).toBe('Ноль');
    // Without a key the server refuses, however the page asks.
    await say(code, anna.key, 'Я Ноль', nol.id).expect(403);
    const given = await call(owner.cookie, 'post', `${base(id, code)}/keys`, { serviceId: nol.id, memberId: anna.id }).expect(200);
    const keys = (given.body as RoomKeysPanel).keys;
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatchObject({ holderName: 'Аня', serviceName: 'Ноль', revokedAt: null });
    expect((await state(code, anna.key)).keys).toEqual([{ serviceId: nol.id, name: 'Ноль' }]);
    expect((await state(code, boris.key)).keys).toEqual([]);
    await say(code, anna.key, 'Нас уже двое.', nol.id).expect(200);
    // The others read it as a message of «Ноль»: not a word about the holder.
    const seen = (await state(code, boris.key)).events.find((e): e is RoomMessageView => e.kind === 'MESSAGE' && e.text === 'Нас уже двое.')!;
    expect(seen.from).toMatchObject({ kind: 'SERVICE', name: 'Ноль' });
    expect(JSON.stringify(await state(code, boris.key))).not.toContain('Аня');
    expect(seen.via).toBeUndefined();
    // The organizer's journal signs it with the key.
    const mine = (await journal(owner, id, code)).events.find((e): e is RoomMessageView => e.kind === 'MESSAGE' && e.text === 'Нас уже двое.')!;
    expect(mine.via).toBe('Аня');
    expect((await journal(owner, id, code)).events.map((e: RoomEventView) => ('text' in e ? e.text : '')).join('|')).toContain('Ключ служебного участника «Ноль» выдан');
    // A second live key for the same pair is refused; a key for a player who is not a player, too.
    await call(owner.cookie, 'post', `${base(id, code)}/keys`, { serviceId: nol.id, memberId: anna.id }).expect(409);
    await call(owner.cookie, 'post', `${base(id, code)}/keys`, { serviceId: nol.id, memberId: nol.id }).expect(400);
    // Taken back: from this moment the server refuses, at once.
    await call(owner.cookie, 'post', `${base(id, code)}/keys/${keys[0]!.id}/revoke`).expect(200);
    await wait(2100);
    await say(code, anna.key, 'Ещё раз', nol.id).expect(403);
    expect((await state(code, anna.key)).keys).toEqual([]);
    await call(owner.cookie, 'post', `${base(id, code)}/keys/${keys[0]!.id}/revoke`).expect(409);
  });

  it('D-23 · организатор пишет от имени служебного участника: всем и лично; сообщение подписано «организатором» только в его журнале', async () => {
    const { owner, id, code } = await startGame();
    const [anna, boris] = [await join(code, 'Аня'), await join(code, 'Борис')];
    const nol = (await panel(owner, id, code)).services[0]!;
    await call(owner.cookie, 'post', `${base(id, code)}/say`, { serviceId: nol.id, text: 'Всем привет' }).expect(200);
    await call(owner.cookie, 'post', `${base(id, code)}/say`, { serviceId: nol.id, text: 'Только Ане', to: anna.id }).expect(200);
    const fromAnna = (await state(code, anna.key)).events.filter((e): e is RoomMessageView => e.kind === 'MESSAGE').map((e) => e.text);
    const fromBoris = (await state(code, boris.key)).events.filter((e): e is RoomMessageView => e.kind === 'MESSAGE').map((e) => e.text);
    expect(fromAnna).toEqual(['Всем привет', 'Только Ане']);
    expect(fromBoris).toEqual(['Всем привет']);
    const jr = (await journal(owner, id, code)).events.filter((e): e is RoomMessageView => e.kind === 'MESSAGE');
    expect(jr.map((e) => e.via)).toEqual(['организатор', 'организатор']);
    await call(owner.cookie, 'post', `${base(id, code)}/say`, { serviceId: anna.id, text: 'не служебный' }).expect(400);
    await call(owner.cookie, 'post', `${base(id, code)}/say`, { serviceId: nol.id, text: '' }).expect(422);
  });

  it('D-23 · заблокированный не входит и не пишет, в том числе владелец ключа; ключи заблокированного отзываются; после разблокировки доступ возвращается', async () => {
    const { owner, id, code } = await startGame();
    const [anna, boris] = [await join(code, 'Аня'), await join(code, 'Борис')];
    const nol = (await panel(owner, id, code)).services[0]!;
    await call(owner.cookie, 'post', `${base(id, code)}/keys`, { serviceId: nol.id, memberId: anna.id }).expect(200);
    await say(code, anna.key, 'От ключа', nol.id).expect(200);
    const blocked = (await call(owner.cookie, 'post', `${base(id, code)}/member-block`, { memberId: anna.id, blocked: true }).expect(200)).body as RoomKeysPanel;
    expect(blocked.members.find((m) => m.id === anna.id)!.blocked).toBe(true);
    expect(blocked.keys.every((k) => k.revokedAt !== null)).toBe(true);
    // The browser of the blocked: no state, no message (own or in the name of a character), no way back with the same key.
    await browser('get', `/rooms/${code}/state?since=0`, anna.key).expect(403);
    await say(code, anna.key, 'Пишу', undefined).expect(403);
    await say(code, anna.key, 'Пишу', nol.id).expect(403);
    await browser('post', `/rooms/${code}/join`, anna.key, { name: 'Аня', consent: true }).expect(403);
    // The others are not touched.
    expect((await state(code, boris.key)).me.status).toBe('IN_GAME');
    // A service member cannot be blocked; a stranger's browser cannot touch the panel.
    await call(owner.cookie, 'post', `${base(id, code)}/member-block`, { memberId: nol.id, blocked: true }).expect(400);
    // Open again: the access is back, the key is not (the organizer gives it anew).
    await call(owner.cookie, 'post', `${base(id, code)}/member-block`, { memberId: anna.id, blocked: false }).expect(200);
    expect((await state(code, anna.key)).keys).toEqual([]);
    await wait(2100);
    await say(code, anna.key, 'Снова я').expect(200);
    const text = (await journal(owner, id, code)).events.map((e: RoomEventView) => ('text' in e ? e.text : '')).join('|');
    expect(text).toContain('Вход закрыт организатором');
    expect(text).toContain('Вход снова открыт организатором');
  });

  it('D-24 · IDOR: чужой организатор и игрок не открывают панель ключей, не выдают и не отзывают ключи, не блокируют и не пишут от служебного', async () => {
    const { owner, id, code } = await startGame();
    const anna = await join(code, 'Аня');
    const nol = (await panel(owner, id, code)).services[0]!;
    const given = (await call(owner.cookie, 'post', `${base(id, code)}/keys`, { serviceId: nol.id, memberId: anna.id }).expect(200)).body as RoomKeysPanel;
    const other = await login();
    for (const [method, path, body] of [
      ['get', '/keys'], ['post', '/keys', { serviceId: nol.id, memberId: anna.id }], ['post', `/keys/${given.keys[0]!.id}/revoke`], ['post', '/member-block', { memberId: anna.id, blocked: true }], ['post', '/say', { serviceId: nol.id, text: 'чужой' }],
    ] as const) {
      const res = await call(other.cookie, method, `${base(id, code)}${path}`, body);
      expect([403, 404], `${method} ${path}`).toContain(res.status);
    }
    // A player (a browser with a room key but no session of an organizer) has no way in either.
    const asPlayer = await request(t.http()).get(`/${API_PREFIX}${base(id, code)}/keys`).set('Cookie', anna.key).set('X-Blokum-CSRF', '1');
    expect([401, 403]).toContain(asPlayer.status);
    expect((await panel(owner, id, code)).keys[0]!.revokedAt).toBeNull();
  });
});
