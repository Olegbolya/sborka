import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { HttpException } from '@nestjs/common';
import { AccountMergeService } from '../src/auth/account-merge.service.js';
import { createBlock, createId, type ProjectDocument } from '@blokum/schema';
import { FileCopierService } from '../src/projects/file-copier.service.js';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema } from '@blokum/db';
import { API_PREFIX } from '../src/app.js';
import { BlockedIdentitiesService } from '../src/admin/blocked-identities.service.js';
import { createTestDb, startTestApp, type TestApp, type TestDb, oauthStateCookie, setsSession } from './helpers.js';

type Provider = 'vk' | 'yandex';

/** A-06 · ADR-117 · привязка второго способа входа и объединение аккаунтов одного человека (настоящая база, эмулятор входа). */
describe('A-06 · способы входа и объединение аккаунтов', () => {
  let db: TestDb;
  let t: TestApp;
  let mediaDir: string;
  const http = () => request(t.http());
  const payload = (id: string, name: string) => Buffer.from(JSON.stringify({ userId: id, displayName: name })).toString('base64url');
  const stateOf = (url: string) => new URL(url, 'http://127.0.0.1').searchParams.get('state')!;

  async function loginAs(provider: Provider, id: string, name = `Человек ${id}`): Promise<{ cookie: string; userId: string }> {
    const init = await http().get(`/${API_PREFIX}/auth/oauth/${provider}/init`).redirects(0);
    const cb = await http().get(`/${API_PREFIX}/auth/oauth/${provider}/callback?code=dev-code-${provider}.${payload(id, name)}&state=${stateOf(init.headers['location'] as string)}`).set('Cookie', oauthStateCookie(init)).redirects(0).expect(302);
    const cookie = (cb.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('session='))!.split(';')[0]!;
    const me = await http().get(`/${API_PREFIX}/auth/me`).set('Cookie', cookie).expect(200);
    return { cookie, userId: (me.body as { id: string }).id };
  }

  /** Binding the way a person does it: the button in the account → the provider → back to the account page. */
  async function link(cookie: string, provider: Provider, id: string): Promise<{ location: string; newSession: boolean }> {
    const started = await http().post(`/${API_PREFIX}/auth/account/identities/${provider}/link`).set('Cookie', cookie).set('X-Blokum-CSRF', '1').send({}).expect(200);
    const url = (started.body as { url: string }).url;
    expect(url).toContain(`/dev/oauth/${provider}/authorize`);
    const cb = await http().get(`/${API_PREFIX}/auth/oauth/${provider}/callback?code=dev-code-${provider}.${payload(id, 'Кто угодно')}&state=${stateOf(url)}`).set('Cookie', `${cookie}; ${oauthStateCookie(started)}`).redirects(0).expect(302);
    return { location: cb.headers['location'] as string, newSession: setsSession(cb) };
  }
  const identities = async (cookie: string) => ((await http().get(`/${API_PREFIX}/auth/account/identities`).set('Cookie', cookie).expect(200)).body as { identities: Array<{ provider: string }> }).identities.map((i) => i.provider);
  const tokenOf = (location: string) => new URL(location).searchParams.get('merge')!;

  beforeAll(async () => {
    db = await createTestDb();
    mediaDir = await mkdtemp(join(tmpdir(), 'blokum-merge-media-'));
    t = await startTestApp({ db: db.db }, { mediaDir });
  });
  afterAll(async () => {
    await t?.app.close();
    if (mediaDir) await rm(mediaDir, { recursive: true, force: true });
    await db?.drop();
  });

  it('P2.3 · PNG и WebP после двух объединений и повторного запуска с закрытой мутацией', async () => {
    const a = await loginAs('vk', '812345');
    const b = await loginAs('yandex', '987654');
    const c = await loginAs('vk', '812346');
    const copyOwner = await loginAs('vk', '812347');
    // Simulate only the release-A mutation gate; all HTTP readers and DB operations are real.
    const blockMerge = () => vi.spyOn(t.app.get(AccountMergeService), 'merge').mockImplementation(() => {
      throw new HttpException({ error: { code: 'ACCOUNT_MERGE_TEMPORARILY_UNAVAILABLE', message: 'Объединение аккаунтов временно недоступно. Попробуйте позже.' } }, 503);
    });
    const mergeUrl = '/' + API_PREFIX + '/auth/account/merge';
    const postMerge = (cookie: string, token: string) => http().post(mergeUrl)
      .set('Cookie', cookie).set('X-Blokum-CSRF', '1').send({ token });
    const preview = (cookie: string, token: string) => http().get(mergeUrl + '/' + token).set('Cookie', cookie).expect(200);
    const picture = sharp({ create: { width: 5, height: 3, channels: 3, background: 'red' } });
    const original = await picture.clone().png().toBuffer();
    const webp = await picture.webp().toBuffer();
    const files = [
      { id: createId(), ext: '', mime: 'image/png', bytes: original },
      { id: createId(), ext: '.webp', mime: 'image/webp', bytes: webp },
    ];
    await mkdir(join(mediaDir, b.userId), { recursive: true });
    const endpoint = (id: string) => '/' + API_PREFIX + '/media/' + id + '/file';
    for (const f of files) {
      const file = join(b.userId, f.id + f.ext);
      await writeFile(join(mediaDir, file), f.bytes);
      await db.db.insert(schema.media).values({
        id: f.id, ownerId: b.userId, kind: 'IMAGE', status: 'READY', mime: f.mime,
        bytes: f.bytes.length, sha256: createHash('sha256').update(f.bytes).digest('hex'),
        variants: f.ext ? { original: file } : {},
      });
      expect((await http().get(endpoint(f.id)).set('Cookie', b.cookie).expect(200)).body).toEqual(f.bytes);
    }

    const { body: created } = await http().post('/' + API_PREFIX + '/projects')
      .set('Cookie', b.cookie).set('X-Blokum-CSRF', '1').send({ title: 'Перенос медиа' }).expect(200);
    const doc = created.document as ProjectDocument;
    for (const f of files) doc.screens[0]!.blocks.push(createBlock('image', { props: { media: { source: 'media', id: f.id } } }));
    const projectUrl = '/' + API_PREFIX + '/projects/' + created.id;
    await http().put(projectUrl + '/draft').set('Cookie', b.cookie).set('X-Blokum-CSRF', '1')
      .set('If-Match', String(created.draftVersionNumber)).send({ document: doc }).expect(200);
    await http().post(projectUrl + '/publish').set('Cookie', b.cookie).set('X-Blokum-CSRF', '1').expect(200);

    const firstToken = tokenOf((await link(a.cookie, 'yandex', '987654')).location);
    const beforeGate = (await preview(a.cookie, firstToken)).body as unknown;
    const gate = blockMerge();
    try {
      expect((await postMerge(a.cookie, firstToken).expect(503)).body).toMatchObject({
        error: { code: 'ACCOUNT_MERGE_TEMPORARILY_UNAVAILABLE' },
      });
      expect((await preview(a.cookie, firstToken)).body).toEqual(beforeGate);
      for (const f of files) {
        const [row] = await db.db.select().from(schema.media).where(eq(schema.media.id, f.id));
        expect(row).toMatchObject({ ownerId: b.userId, storagePrefix: null });
        expect((await http().get(endpoint(f.id)).set('Cookie', b.cookie).expect(200)).body).toEqual(f.bytes);
      }
    } finally {
      gate.mockRestore();
    }

    for (const target of [a, c]) {
      const token = target === a ? firstToken : tokenOf((await link(target.cookie, 'yandex', '987654')).location);
      await postMerge(target.cookie, token).expect(200);
      for (const f of files) {
        const [row] = await db.db.select().from(schema.media).where(eq(schema.media.id, f.id));
        expect(row).toMatchObject({ ownerId: target.userId, storagePrefix: b.userId });
        expect(await readFile(join(mediaDir, b.userId, f.id + f.ext))).toEqual(f.bytes);
        expect((await http().get(endpoint(f.id)).set('Cookie', target.cookie).expect(200)).body).toEqual(f.bytes);
        expect((await http().get('/' + API_PREFIX + '/play/' + created.slug + '/media/' + f.id).expect(200)).body).toEqual(f.bytes);
      }
    }

    await t.app.close();
    t = await startTestApp({ db: db.db }, { mediaDir });
    const rollbackGate = blockMerge();
    try {
      const next = await loginAs('vk', '812348');
      const token = tokenOf((await link(next.cookie, 'yandex', '987654')).location);
      const before = (await preview(next.cookie, token)).body as unknown;
      expect((await postMerge(next.cookie, token).expect(503)).body).toMatchObject({
        error: { code: 'ACCOUNT_MERGE_TEMPORARILY_UNAVAILABLE' },
      });
      expect((await preview(next.cookie, token)).body).toEqual(before);
      for (const f of files) {
        const [row] = await db.db.select().from(schema.media).where(eq(schema.media.id, f.id));
        expect(row).toMatchObject({ ownerId: c.userId, storagePrefix: b.userId });
        expect((await http().get(endpoint(f.id)).set('Cookie', c.cookie).expect(200)).body).toEqual(f.bytes);
        expect((await http().get('/' + API_PREFIX + '/play/' + created.slug + '/media/' + f.id).expect(200)).body).toEqual(f.bytes);
      }
    } finally {
      rollbackGate.mockRestore();
    }

    await t.app.get(FileCopierService).bring(c.userId, copyOwner.userId, doc);
    const copies = await db.db.select().from(schema.media).where(eq(schema.media.ownerId, copyOwner.userId));
    expect(copies).toHaveLength(2);
    for (const f of files) {
      const copy = copies.find((m) => m.mime === f.mime)!;
      expect(copy.storagePrefix).toBeNull();
      expect((await http().get(endpoint(copy.id)).set('Cookie', copyOwner.cookie).expect(200)).body).toEqual(f.bytes);
      await http().delete('/' + API_PREFIX + '/media/' + f.id + '?confirm=true').set('Cookie', c.cookie).set('X-Blokum-CSRF', '1').expect(200);
      await expect(readFile(join(mediaDir, b.userId, f.id + f.ext))).rejects.toMatchObject({ code: 'ENOENT' });
      expect((await http().get(endpoint(copy.id)).set('Cookie', copyOwner.cookie).expect(200)).body).toEqual(f.bytes);
    }
  });

  it('A-06 · свободный Яндекс ID привязывается к аккаунту ВК: вход через любой из них — в тот же аккаунт; сеанс не меняется', async () => {
    const a = await loginAs('vk', '810001');
    const r = await link(a.cookie, 'yandex', '910001');
    expect(r.location).toBe('http://localhost:3110/account?linked=yandex');
    expect(r.newSession).toBe(false);
    expect(await identities(a.cookie)).toEqual(['vk', 'yandex']);
    expect((await loginAs('yandex', '910001')).userId).toBe(a.userId);
    // Привязать ещё раз тот же вход — ничего не меняется.
    expect((await link(a.cookie, 'yandex', '910001')).location).toBe('http://localhost:3110/account?linked=yandex');
    // Другой Яндекс ID при уже привязанном — «занято»: сначала отвязать.
    expect((await link(a.cookie, 'yandex', '910002')).location).toBe('http://localhost:3110/account?link_error=taken');
  });

  it('A-01 · A-06 · К-1 · ссылка привязки, отправленная другому человеку, ничего не привязывает: его вход ВК не ведёт в чужой аккаунт', async () => {
    const attacker = await loginAs('yandex', '910101');
    const started = await http().post(`/${API_PREFIX}/auth/account/identities/vk/link`).set('Cookie', attacker.cookie).set('X-Blokum-CSRF', '1').send({}).expect(200);
    const state = stateOf((started.body as { url: string }).url);
    const victimCode = `dev-code-vk.${payload('810101', 'Жертва')}`;
    // 1. Браузер жертвы: ни cookie состояния, ни сеанса злоумышленника — отказ, состояние не израсходовано впустую на привязку.
    const foreign = await http().get(`/${API_PREFIX}/auth/oauth/vk/callback?code=${victimCode}&state=${state}`).redirects(0).expect(302);
    expect(foreign.headers['location']).toBe('http://localhost:3110/login?error=oauth');
    // 2. У жертвы своя cookie состояния (она сама начинала вход), но состояние в адресе — чужое: отказ.
    const own = await http().get(`/${API_PREFIX}/auth/oauth/vk/init`).redirects(0);
    const mixed = await http().get(`/${API_PREFIX}/auth/oauth/vk/callback?code=${victimCode}&state=${state}`).set('Cookie', oauthStateCookie(own)).redirects(0).expect(302);
    expect(mixed.headers['location']).toBe('http://localhost:3110/login?error=oauth');
    // 3. Даже с cookie состояния привязка заканчивается только в сеансе того, кто её начал (сеанса нет — ошибка привязки).
    const noSession = await http().get(`/${API_PREFIX}/auth/oauth/vk/callback?code=${victimCode}&state=${state}`).set('Cookie', oauthStateCookie(started)).redirects(0).expect(302);
    expect(noSession.headers['location']).toBe('http://localhost:3110/account?link_error=oauth');
    expect(await identities(attacker.cookie)).toEqual(['yandex']);
    // Вход жертвы через ВК создаёт её собственный аккаунт, а не открывает аккаунт злоумышленника.
    const victim = await loginAs('vk', '810101', 'Жертва');
    expect(victim.userId).not.toBe(attacker.userId);
  });

  it('A-06 · отвязать можно лишний способ входа, последний — нельзя', async () => {
    const a = await loginAs('vk', '810002');
    await link(a.cookie, 'yandex', '910003');
    await http().delete(`/${API_PREFIX}/auth/account/identities/yandex`).set('Cookie', a.cookie).set('X-Blokum-CSRF', '1').expect(200);
    expect(await identities(a.cookie)).toEqual(['vk']);
    const last = await http().delete(`/${API_PREFIX}/auth/account/identities/vk`).set('Cookie', a.cookie).set('X-Blokum-CSRF', '1').expect(400);
    expect((last.body as { error: { message: string } }).error.message).toBe('Нельзя отвязать последний способ входа');
    await http().delete(`/${API_PREFIX}/auth/account/identities/yandex`).set('Cookie', a.cookie).set('X-Blokum-CSRF', '1').expect(400);
    await http().post(`/${API_PREFIX}/auth/account/identities/mail/link`).set('Cookie', a.cookie).set('X-Blokum-CSRF', '1').send({}).expect(400);
    await http().post(`/${API_PREFIX}/auth/account/identities/vk/link`).set('X-Blokum-CSRF', '1').send({}).expect(401);
  });

  it('A-06 · при объединении остаётся только первый пробный период без продления', async () => {
    const a = await loginAs('vk', '810089');
    const b = await loginAs('yandex', '910089');
    const now = Date.now();
    const end = new Date(now + 2 * 86_400_000);
    await db.db.insert(schema.subscriptions).values([
      { userId: b.userId, planCode: 'AUTHOR', period: 'MONTH', status: 'TRIAL', trial: true, currentPeriodStart: new Date(now - 5 * 86_400_000), currentPeriodEnd: end },
      { userId: a.userId, planCode: 'AUTHOR', period: 'MONTH', status: 'TRIAL', trial: true, currentPeriodStart: new Date(now - 86_400_000), currentPeriodEnd: new Date(now + 6 * 86_400_000) },
    ]);
    const token = tokenOf((await link(a.cookie, 'yandex', '910089')).location);
    await http().post(`/${API_PREFIX}/auth/account/merge`).set('Cookie', a.cookie).set('X-Blokum-CSRF', '1').send({ token }).expect(200);
    const trials = await db.db.select().from(schema.subscriptions).where(eq(schema.subscriptions.userId, a.userId));
    expect(trials.filter((trial) => trial.status === 'TRIAL').map((trial) => trial.currentPeriodEnd)).toEqual([end]);
    expect(trials.filter((trial) => trial.status === 'EXPIRED' && trial.trial)).toHaveLength(1);
  });

  it('A-06 · у Яндекс ID уже свой аккаунт: предложение показывает, что в нём, и после подтверждения всё переходит, второй аккаунт удаляется', async () => {
    const a = await loginAs('vk', '810003', 'Олег из ВК');
    const b = await loginAs('yandex', '910004', 'Олег из Яндекса');
    expect(b.userId).not.toBe(a.userId);
    // У второго аккаунта: две сборки (одна удалена), тема, подписка «Автор», заказ, расход за месяц, привязка ВКонтакте для сообщений.
    const now = new Date();
    const [project] = await db.db.insert(schema.projects).values([
      { ownerId: b.userId, title: 'Квиз из Яндекса', slug: `ya-${Date.now()}` },
      { ownerId: b.userId, title: 'Удалённая', slug: `ya-del-${Date.now()}`, deletedAt: now },
    ]).returning({ id: schema.projects.id });
    const [version] = await db.db.insert(schema.projectVersions).values({ projectId: project!.id, number: 1, document: { schemaVersion: 1 }, schemaVersion: 1, sha256: 'test-version', kind: 'PUBLISHED', createdById: b.userId }).returning({ id: schema.projectVersions.id });
    const [room] = await db.db.insert(schema.rooms).values({ projectId: project!.id, versionId: version!.id, organizerId: b.userId, code: 'merge-room', maxMembers: 10 }).returning({ id: schema.rooms.id });
    await db.db.insert(schema.roomMembers).values({ roomId: room!.id, name: 'Участник' });
    await db.db.insert(schema.themes).values({ ownerId: b.userId, name: 'Тема из Яндекса', tokens: {} });
    await db.db.insert(schema.subscriptions).values({ userId: b.userId, planCode: 'AUTHOR', period: 'MONTH', status: 'ACTIVE', currentPeriodStart: now, currentPeriodEnd: new Date(now.getTime() + 20 * 86_400_000) });
    await db.db.insert(schema.orders).values({ userId: b.userId, kind: 'SUBSCRIPTION', item: { kind: 'SUBSCRIPTION', planCode: 'AUTHOR', period: 'MONTH' }, amountKop: 19900, provider: 'yookassa', providerPaymentId: `p-${Date.now()}`, status: 'PAID', paidAt: now });
    const month = now.toISOString().slice(0, 7);
    await db.db.insert(schema.usageMonthly).values([
      { userId: a.userId, month, completions: 4, storageBytes: 100 },
      { userId: b.userId, month, completions: 6, storageBytes: 50 },
    ]);
    await db.db.insert(schema.vkLinks).values({ userId: b.userId, peerId: '555001' });

    const r = await link(a.cookie, 'yandex', '910004');
    expect(r.location).toMatch(/^http:\/\/localhost:3110\/account\?merge=[0-9a-f]{48}$/);
    const token = tokenOf(r.location);
    // Чужому человеку предложение не показывается.
    const stranger = await loginAs('vk', '810099');
    await http().get(`/${API_PREFIX}/auth/account/merge/${token}`).set('Cookie', stranger.cookie).expect(404);
    const preview = await http().get(`/${API_PREFIX}/auth/account/merge/${token}`).set('Cookie', a.cookie).expect(200);
    expect(preview.body).toMatchObject({ provider: 'yandex', other: { displayName: 'Олег из Яндекса', projects: 1, themes: 1, plan: 'Автор' } });

    await http().post(`/${API_PREFIX}/auth/account/merge`).set('Cookie', a.cookie).set('X-Blokum-CSRF', '1').send({ token }).expect(200);
    expect(await db.db.select().from(schema.users).where(eq(schema.users.id, b.userId))).toHaveLength(0);
    expect((await db.db.select().from(schema.projects).where(eq(schema.projects.ownerId, a.userId))).map((p) => p.title).sort()).toEqual(['Квиз из Яндекса', 'Удалённая']);
    expect(await db.db.select().from(schema.rooms).where(eq(schema.rooms.id, room!.id))).toMatchObject([{ organizerId: a.userId, code: 'merge-room' }]);
    expect(await db.db.select().from(schema.roomMembers).where(eq(schema.roomMembers.roomId, room!.id))).toMatchObject([{ name: 'Участник' }]);
    expect(await db.db.select().from(schema.themes).where(eq(schema.themes.ownerId, a.userId))).toHaveLength(1);
    expect(await db.db.select().from(schema.subscriptions).where(eq(schema.subscriptions.userId, a.userId))).toHaveLength(1);
    expect(await db.db.select().from(schema.orders).where(eq(schema.orders.userId, a.userId))).toHaveLength(1);
    const [usage] = await db.db.select().from(schema.usageMonthly).where(eq(schema.usageMonthly.userId, a.userId));
    expect(usage).toMatchObject({ completions: 10, storageBytes: 150 });
    expect(await db.db.select().from(schema.vkLinks).where(eq(schema.vkLinks.userId, a.userId))).toHaveLength(1);
    expect(await identities(a.cookie)).toEqual(['vk', 'yandex']);
    // Вход через Яндекс ID ведёт теперь в объединённый аккаунт; старый сеанс второго аккаунта больше не действует.
    expect((await loginAs('yandex', '910004')).userId).toBe(a.userId);
    await http().get(`/${API_PREFIX}/auth/me`).set('Cookie', b.cookie).expect(401);
    // Предложение одноразовое.
    await http().post(`/${API_PREFIX}/auth/account/merge`).set('Cookie', a.cookie).set('X-Blokum-CSRF', '1').send({ token }).expect(404);
    const log = await db.db.select({ action: schema.auditLog.action, meta: schema.auditLog.meta }).from(schema.auditLog).where(eq(schema.auditLog.targetId, a.userId));
    expect(log.find((l) => l.action === 'ACCOUNTS_MERGED')?.meta).toMatchObject({ from: b.userId, provider: 'yandex' });
  });

  it('A-06 · служебный и находящийся под проверкой аккаунт не присоединяется; испорченное предложение — 404', async () => {
    const a = await loginAs('vk', '810004');
    const mod = await loginAs('yandex', '910005');
    await db.db.update(schema.users).set({ role: 'MODERATOR' }).where(eq(schema.users.id, mod.userId));
    const r1 = await link(a.cookie, 'yandex', '910005');
    const refused = await http().get(`/${API_PREFIX}/auth/account/merge/${tokenOf(r1.location)}`).set('Cookie', a.cookie).expect(409);
    expect((refused.body as { error: { message: string } }).error.message).toContain('служебный');
    await http().post(`/${API_PREFIX}/auth/account/merge`).set('Cookie', a.cookie).set('X-Blokum-CSRF', '1').send({ token: tokenOf(r1.location) }).expect(409);
    expect(await db.db.select().from(schema.users).where(eq(schema.users.id, mod.userId))).toHaveLength(1);

    const held = await loginAs('yandex', '910006');
    await db.db.update(schema.users).set({ legalHold: true }).where(eq(schema.users.id, held.userId));
    const a2 = await loginAs('vk', '810005');
    const r2 = await link(a2.cookie, 'yandex', '910006');
    expect(((await http().get(`/${API_PREFIX}/auth/account/merge/${tokenOf(r2.location)}`).set('Cookie', a2.cookie).expect(409)).body as { error: { message: string } }).error.message).toContain('проверка');

    await http().get(`/${API_PREFIX}/auth/account/merge/not-a-token`).set('Cookie', a.cookie).expect(404);
    await http().post(`/${API_PREFIX}/auth/account/merge`).set('Cookie', a.cookie).set('X-Blokum-CSRF', '1').send({ token: 'f'.repeat(48) }).expect(404);
  });

  it('A-06 · TS-32 · вход заблокированного человека не привязывается к другому аккаунту', async () => {
    const banned = await loginAs('yandex', '910007');
    await t.app.get(BlockedIdentitiesService).block(db.db, banned.userId);
    const a = await loginAs('vk', '810006');
    const r = await link(a.cookie, 'yandex', '910007');
    expect(r.location).toBe('http://localhost:3110/account?link_error=blocked');
    expect(await identities(a.cookie)).toEqual(['vk']);
  });
});
