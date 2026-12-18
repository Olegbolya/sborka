import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { PLANS, schema } from '@blokum/db';
import { type ProjectDocument } from '@blokum/schema';
import { API_PREFIX } from '../src/app.js';
import type { CaptchaVerifier } from '../src/auth/captcha.js';
import type { OtpSender } from '../src/auth/otp-sender.js';
import { EntitlementsService } from '../src/entitlements/entitlements.service.js';
import { FeatureFlagsService } from '../src/admin/feature-flags.service.js';
import { RetentionService } from '../src/admin/retention.service.js';
import { createTestDb, pgSkipGuard, startTestApp, type TestApp, type TestDb } from './helpers.js';

const OPERATOR = { name: 'ИП Петрова Анна Сергеевна', email: 'anna@studio.ru', inn: '123456789012', purpose: 'Проведение игры', retentionPeriod: '1 месяц' };

describe('D-25 · хранение комнаты, тарифы и выгрузка итогов', () => {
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

  /** A published game with a number «очки» of each member. */
  async function startGame(startRoom = true) {
    const owner = await login();
    const created = (await call(owner.cookie, 'post', '/projects', { title: 'Адвент' }).expect(200)).body as { id: string; document: ProjectDocument; draftVersionNumber: number };
    const doc = created.document;
    doc.settings.room = { enabled: true, maxMembers: 30, journal: 'organizer' } as never;
    doc.variables.push({ id: 'ochki_igry', name: 'очки', type: 'number', initial: 0, saveToAnswers: false, room: { scope: 'member', public: true, hidden: false } } as never);
    const saved = await call(owner.cookie, 'put', `/projects/${created.id}/draft`, { document: doc }).set('If-Match', String(created.draftVersionNumber));
    if (saved.status !== 200) throw new Error(JSON.stringify(saved.body).slice(0, 1500));
    await call(owner.cookie, 'patch', `/projects/${created.id}/operator-info`, OPERATOR).expect(200);
    await call(owner.cookie, 'post', `/projects/${created.id}/dpa-accept`).expect(200);
    await call(owner.cookie, 'post', `/projects/${created.id}/operator-ack`).expect(200);
    const pub = await call(owner.cookie, 'post', `/projects/${created.id}/publish`);
    if (pub.status !== 200) throw new Error(JSON.stringify(pub.body));
    const code = startRoom ? ((await call(owner.cookie, 'post', `/projects/${created.id}/rooms`).expect(201)).body as { code: string }).code : '';
    return { owner, id: created.id, code };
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

  it('D-25 · на тарифе без совместной игры POST /rooms → 402 с предложением перейти на другой тариф; на другом тарифе игра начинается', async () => {
    await db.db.insert(schema.plans).values({ code: 'NOGAME', title: 'Без игры', limits: { ...PLANS.find((p) => p.code === 'FREE')!.limits, rooms: false }, sort: 99, public: false }).onConflictDoNothing();
    const { owner, id } = await startGame(false);
    await db.db.insert(schema.subscriptions).values({ userId: owner.id, planCode: 'NOGAME', period: 'MONTH', status: 'ACTIVE', currentPeriodStart: new Date(Date.now() - 86_400_000), currentPeriodEnd: new Date(Date.now() + 29 * 86_400_000) });
    const refused = await call(owner.cookie, 'post', `/projects/${id}/rooms`).expect(402);
    expect(refused.body.error.code).toBe('PLAN_LIMIT');
    expect(refused.body.error.message).toMatch(/недоступна на тарифе «Без игры»[\s\S]*Перейдите на другой тариф/u);
    await db.db.delete(schema.subscriptions).where(eq(schema.subscriptions.userId, owner.id));
    await call(owner.cookie, 'post', `/projects/${id}/rooms`).expect(201);
  });

  it('D-25 · одновременных игр владельца не больше лимита тарифа; завершённая игра место освобождает', async () => {
    await db.db.insert(schema.plans).values({ code: 'ONEGAME', title: 'Одна игра', limits: { ...PLANS.find((p) => p.code === 'FREE')!.limits, roomsConcurrent: 1 }, sort: 98, public: false }).onConflictDoNothing();
    const { owner, id, code } = await startGame();
    await db.db.insert(schema.subscriptions).values({ userId: owner.id, planCode: 'ONEGAME', period: 'MONTH', status: 'ACTIVE', currentPeriodStart: new Date(Date.now() - 86_400_000), currentPeriodEnd: new Date(Date.now() + 29 * 86_400_000) });
    const refused = await call(owner.cookie, 'post', `/projects/${id}/rooms`).expect(402);
    expect(refused.body.error.message).toMatch(/одновременно идёт не больше 1 игры/u);
    await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/finish`).expect(200);
    await call(owner.cookie, 'post', `/projects/${id}/rooms`).expect(201);
  });

  it('D-25 · комната старше срока удаляется вместе с участниками, перепиской и журналом; свежая и идущая — нет; доказательство согласия остаётся', async () => {
    const { owner, id, code } = await startGame();
    const a = await join(code, 'Аня');
    await browser('post', `/rooms/${code}/messages`, a.key, { text: 'Привет всем' });
    await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/finish`).expect(200);
    const fresh = await startGame();
    const fa = await join(fresh.code, 'Боря');
    await call(fresh.owner.cookie, 'post', `/projects/${fresh.id}/rooms/${fresh.code}/finish`).expect(200);
    const running = await startGame();
    await join(running.code, 'Вера');

    const [old] = await db.db.select().from(schema.rooms).where(eq(schema.rooms.code, code));
    const retention = new RetentionService(db.db, t.app.get(EntitlementsService), t.app.get(FeatureFlagsService), { mediaDir: '' } as never);
    const now = new Date(old!.finishedAt!.getTime() + 31 * 86_400_000);
    // The finished game of «now − 1 day» is fresh at that moment; the running one is not finished at all.
    await db.db.update(schema.rooms).set({ finishedAt: new Date(now.getTime() - 86_400_000) }).where(eq(schema.rooms.code, fresh.code));
    const done = await retention.run(now);
    expect(done.find((d) => d.kind === 'ROOMS')?.count ?? 0).toBeGreaterThanOrEqual(1);
    expect(await db.db.select().from(schema.rooms).where(eq(schema.rooms.code, code))).toHaveLength(0);
    expect(await db.db.select().from(schema.roomMembers).where(eq(schema.roomMembers.id, a.id))).toHaveLength(0);
    expect(await db.db.select().from(schema.roomEvents).where(eq(schema.roomEvents.roomId, old!.id))).toHaveLength(0);
    expect(await db.db.select().from(schema.rooms).where(eq(schema.rooms.code, fresh.code))).toHaveLength(1);
    expect(await db.db.select().from(schema.rooms).where(eq(schema.rooms.code, running.code))).toHaveLength(1);
    // The evidence of the consent of the removed member is kept, marked as ended.
    const [consent] = await db.db.select().from(schema.consentRecords).where(eq(schema.consentRecords.subjectId, a.id));
    expect(consent?.withdrawnAt).not.toBeNull();
    expect(fa.id).toBeTruthy();
    // The destruction journal says what and on what ground — not whose.
    const [line] = await db.db.select().from(schema.destructionLog).where(eq(schema.destructionLog.kind, 'ROOMS'));
    expect(line?.basis).toContain('30 дней после завершения игры');
  });

  it('D-25 · комната под удержанием (legal hold) проекта не удаляется', async () => {
    const { owner, id, code } = await startGame();
    await join(code, 'Аня');
    await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/finish`).expect(200);
    await db.db.update(schema.projects).set({ legalHold: true }).where(eq(schema.projects.id, id));
    const retention = new RetentionService(db.db, t.app.get(EntitlementsService), t.app.get(FeatureFlagsService), { mediaDir: '' } as never);
    await retention.run(new Date(Date.now() + 40 * 86_400_000));
    expect(await db.db.select().from(schema.rooms).where(eq(schema.rooms.code, code))).toHaveLength(1);
  });

  it('D-25 · игра без действий 30 дней завершается сама, потом удаляется; игра с недавним действием и игра под удержанием не трогаются', async () => {
    const quiet = await startGame();
    await join(quiet.code, 'Аня');
    const busy = await startGame();
    await join(busy.code, 'Боря');
    const held = await startGame();
    await db.db.update(schema.projects).set({ legalHold: true }).where(eq(schema.projects.id, held.id));
    const retention = new RetentionService(db.db, t.app.get(EntitlementsService), t.app.get(FeatureFlagsService), { mediaDir: '' } as never);
    const day = 86_400_000;
    // Через 31 день у «busy» появляется действие участника: она моложе срока простоя, остальные — старше.
    const later = new Date(Date.now() + 31 * day);
    await db.db.update(schema.roomMembers).set({ lastSeenAt: new Date(later.getTime() - day) }).where(eq(schema.roomMembers.roomId, (await db.db.select().from(schema.rooms).where(eq(schema.rooms.code, busy.code)))[0]!.id));
    const done = await retention.run(later);
    expect(done.find((d) => d.kind === 'ROOMS_IDLE')?.count).toBeGreaterThanOrEqual(1);
    const [q] = await db.db.select().from(schema.rooms).where(eq(schema.rooms.code, quiet.code));
    expect(q?.status).toBe('FINISHED');
    expect((await db.db.select().from(schema.rooms).where(eq(schema.rooms.code, busy.code)))[0]?.status).toBe('ACTIVE');
    expect((await db.db.select().from(schema.rooms).where(eq(schema.rooms.code, held.code)))[0]?.status).toBe('ACTIVE');
    // Завершённая сама — ещё 30 дней хранится, потом уничтожается.
    await retention.run(new Date(later.getTime() + 31 * day));
    expect(await db.db.select().from(schema.rooms).where(eq(schema.rooms.code, quiet.code))).toHaveLength(0);
  });

  it('D-25 · вместе с игрой удаляется фото участника (файл организатора) и пишется в журнал уничтожения; чужие файлы и файлы под удержанием остаются', async () => {
    const { owner, id, code } = await startGame();
    const a = await join(code, 'Аня');
    const [photo] = await db.db.insert(schema.media).values({ ownerId: owner.id, kind: 'IMAGE', mime: 'image/webp', bytes: 100, sha256: `ph${Date.now()}`, status: 'READY', variants: {} }).returning();
    const [other] = await db.db.insert(schema.media).values({ ownerId: owner.id, kind: 'IMAGE', mime: 'image/webp', bytes: 100, sha256: `ot${Date.now()}`, status: 'READY', variants: {} }).returning();
    await db.db.update(schema.roomMembers).set({ avatarMediaId: photo!.id, avatarSource: 'media' }).where(eq(schema.roomMembers.id, a.id));
    await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/finish`).expect(200);
    const retention = new RetentionService(db.db, t.app.get(EntitlementsService), t.app.get(FeatureFlagsService), { mediaDir: '' } as never);
    const done = await retention.run(new Date(Date.now() + 40 * 86_400_000));
    expect(done.find((d) => d.kind === 'ROOM_PHOTOS')?.count).toBeGreaterThanOrEqual(1);
    expect(await db.db.select().from(schema.media).where(eq(schema.media.id, photo!.id))).toHaveLength(0);
    expect(await db.db.select().from(schema.media).where(eq(schema.media.id, other!.id))).toHaveLength(1);

    // Файл под удержанием остаётся, даже когда игра уничтожена.
    const held = await startGame();
    const b = await join(held.code, 'Боря');
    const [kept] = await db.db.insert(schema.media).values({ ownerId: held.owner.id, kind: 'IMAGE', mime: 'image/webp', bytes: 100, sha256: `kp${Date.now()}`, status: 'READY', variants: {}, legalHold: true }).returning();
    await db.db.update(schema.roomMembers).set({ avatarMediaId: kept!.id, avatarSource: 'media' }).where(eq(schema.roomMembers.id, b.id));
    await call(held.owner.cookie, 'post', `/projects/${held.id}/rooms/${held.code}/finish`).expect(200);
    await retention.run(new Date(Date.now() + 40 * 86_400_000));
    const later = new Date(Date.now() + 80 * 86_400_000);
    await retention.run(later);
    expect(await db.db.select().from(schema.media).where(eq(schema.media.id, kept!.id))).toHaveLength(1);
    await db.db.update(schema.media).set({ legalHold: false }).where(eq(schema.media.id, kept!.id));
    await retention.run(later);
    expect(await db.db.select().from(schema.media).where(eq(schema.media.id, kept!.id))).toHaveLength(0);
  });

  it.each(['project', 'account'])('D-25 · удаление %s раньше срока игры учитывает удержание, фото и согласия', async (parent) => {
    const { owner, id, code } = await startGame();
    const a = await join(code, 'Аня');
    const [photo] = await db.db.insert(schema.media).values({ ownerId: owner.id, kind: 'IMAGE', mime: 'image/webp', bytes: 100, sha256: `cascade-${a.id}`, status: 'READY', variants: {} }).returning();
    await db.db.update(schema.roomMembers).set({ avatarMediaId: photo!.id, avatarSource: 'media' }).where(eq(schema.roomMembers.id, a.id));
    const retention = new RetentionService(db.db, t.app.get(EntitlementsService), t.app.get(FeatureFlagsService), { mediaDir: '' } as never);
    const now = new Date();
    const deletedAt = new Date(now.getTime() - 31 * 86_400_000);
    if (parent === 'project') await db.db.update(schema.projects).set({ deletedAt }).where(eq(schema.projects.id, id));
    else await db.db.update(schema.users).set({ deletedAt }).where(eq(schema.users.id, owner.id));
    const consent = async () => (await db.db.select().from(schema.consentRecords).where(eq(schema.consentRecords.subjectId, a.id)))[0]?.withdrawnAt;
    await db.db.update(schema.projects).set({ legalHold: true }).where(eq(schema.projects.id, id));
    await retention.run(now);
    expect(await consent()).toBeNull();
    expect(await db.db.select().from(schema.media).where(eq(schema.media.id, photo!.id))).toHaveLength(1);
    await db.db.update(schema.projects).set({ legalHold: false }).where(eq(schema.projects.id, id));
    const done = await retention.run(now);
    expect(done.find((d) => d.kind === 'ROOMS_PARENT')?.count).toBe(1);
    expect(done.find((d) => d.kind === 'ROOM_PHOTOS')?.count).toBe(1);
    expect(await consent()).toEqual(now);
    expect(await db.db.select().from(schema.media).where(eq(schema.media.id, photo!.id))).toHaveLength(0);
    expect(await db.db.select().from(schema.projects).where(eq(schema.projects.id, id))).toHaveLength(0);
  });

  it('D-25 · отказ удаления аккаунта сохраняет игру и согласие', async () => {
    const { owner, code } = await startGame();
    const a = await join(code, 'Аня');
    const [asset] = await db.db.insert(schema.media).values({ kind: 'IMAGE', mime: 'image/webp', bytes: 100, sha256: `asset-${a.id}`, status: 'READY', variants: {} }).returning();
    const [collection] = await db.db.insert(schema.libraryCollections).values({ kind: 'STICKERS', title: 'Проверка прав' }).returning();
    await db.db.insert(schema.libraryItems).values({ collectionId: collection!.id, mediaId: asset!.id, title: 'Стикер', license: 'OWN', author: 'Тест', source: 'Тест', rightsConfirmedById: owner.id });
    const [photo] = await db.db.insert(schema.media).values({
      ownerId: owner.id, kind: 'IMAGE', mime: 'image/webp', bytes: 4, sha256: `refusal-photo-${a.id}`, status: 'READY', variants: {},
    }).returning();
    await db.db.update(schema.roomMembers).set({ avatarMediaId: photo!.id, avatarSource: 'media' }).where(eq(schema.roomMembers.id, a.id));
    await db.db.update(schema.users).set({ deletedAt: new Date(Date.now() - 31 * 86_400_000) }).where(eq(schema.users.id, owner.id));
    const mediaDir = await mkdtemp(path.join(os.tmpdir(), 'blokum-retention-refusal-'));
    try {
      const file = path.join(mediaDir, owner.id, photo!.id);
      const bytes = Buffer.from([1, 2, 3, 4]); // File deletion treats fixture content as opaque bytes.
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, bytes);
      const retention = new RetentionService(db.db, t.app.get(EntitlementsService), t.app.get(FeatureFlagsService), { mediaDir } as never);
      const done = await retention.run();
      expect(done.some((line) => line.kind === 'ROOMS_PARENT')).toBe(false);
      expect(await db.db.select().from(schema.rooms).where(eq(schema.rooms.code, code))).toHaveLength(1);
      expect((await db.db.select().from(schema.consentRecords).where(eq(schema.consentRecords.subjectId, a.id)))[0]?.withdrawnAt).toBeNull();
      expect(await db.db.select().from(schema.media).where(eq(schema.media.id, photo!.id))).toHaveLength(1);
      expect(await readFile(file)).toEqual(bytes);
    } finally {
      await rm(mediaDir, { recursive: true, force: true });
    }
  });

  it('D-25 · выгрузка итогов: CSV с BOM — по строке на игрока с числами «у каждого своя», служебных нет; XLSX открывается; чужой организатор — отказ', async () => {
    const { owner, id, code } = await startGame();
    await db.db.insert(schema.subscriptions).values({ userId: owner.id, planCode: 'PRO', period: 'MONTH', status: 'ACTIVE', currentPeriodStart: new Date(Date.now() - 86_400_000), currentPeriodEnd: new Date(Date.now() + 29 * 86_400_000) });
    const a = await join(code, 'Аня');
    await join(code, '=HYPERLINK("http://x")');
    await call(owner.cookie, 'post', `/projects/${id}/rooms/${code}/vars`, { variableId: 'ochki_igry', memberId: a.id, value: 7 }).expect(200);
    const csv = await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}/export.csv`).buffer(true).parse((res, cb) => { const parts: Buffer[] = []; res.on('data', (c: Buffer) => parts.push(c)); res.on('end', () => cb(null, Buffer.concat(parts))); }).expect(200);
    const text = (csv.body as Buffer).toString('utf8');
    expect(text.startsWith('﻿Имя,Статус,Вошёл (МСК),Вышел (МСК),Роль,очки')).toBe(true);
    const lines = text.slice(1).split('\r\n');
    expect(lines).toHaveLength(3);
    expect(lines.find((l) => l.startsWith('Аня,'))).toMatch(/,в игре,.*,,7$/u);
    // A name that would run as a formula in a spreadsheet is written as text.
    expect(lines.some((l) => l.startsWith(`"'=HYPERLINK`) || l.startsWith(`'=HYPERLINK`))).toBe(true);
    const xlsx = await call(owner.cookie, 'get', `/projects/${id}/rooms/${code}/export.xlsx`).buffer(true).parse((res, cb) => { const parts: Buffer[] = []; res.on('data', (c: Buffer) => parts.push(c)); res.on('end', () => cb(null, Buffer.concat(parts))); }).expect(200);
    expect((xlsx.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    const stranger = await login();
    expect([403, 404]).toContain((await call(stranger.cookie, 'get', `/projects/${id}/rooms/${code}/export.csv`)).status);
  });
});
