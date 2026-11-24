import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { schema } from '@blokum/db';
import { eq, inArray } from 'drizzle-orm';
import { API_PREFIX } from '../src/app.js';
import type { OtpSender } from '../src/auth/otp-sender.js';
import type { CaptchaVerifier } from '../src/auth/captcha.js';
import { createTestDb, grantPlan, pgSkipGuard, startTestApp, type TestApp, type TestDb } from './helpers.js';

let phoneCounter = 0;

/** Создать приложение с перехватом OTP-кодов и вернуть helper для входа. */
async function makeAppWithAuth(): Promise<{ t: TestApp; db: TestDb; loginViaOtp: (phone?: string) => Promise<string> }> {
  const db = await createTestDb();
  const sentCodes: { phone: string; code: string }[] = [];
  const otpSender: OtpSender = {
    sendCode: vi.fn((phone: string, code: string) => {
      sentCodes.push({ phone, code });
      return Promise.resolve();
    }),
  };
  const captchaVerifier: CaptchaVerifier = { verify: () => Promise.resolve(true) };
  const t = await startTestApp({ db: db.db, otpSender, captchaVerifier });

  async function loginViaOtp(phone?: string): Promise<string> {
    // Clear rate-limit state between logins
    await db.db.delete(schema.otpRequests);
    const p = phone ?? `+7900${String(1000000 + ++phoneCounter).slice(-7)}`;
    await request(t.http())
      .post(`/${API_PREFIX}/auth/otp/request`)
      .set('X-Blokum-CSRF', '1')
      .send({ phone: p, captchaToken: 'ok' })
      .expect(200);
    const { code } = sentCodes.pop()!;
    const res = await request(t.http())
      .post(`/${API_PREFIX}/auth/otp/verify`)
      .set('X-Blokum-CSRF', '1')
      .send({ phone: p, code })
      .expect(200);
    const cookies = (res.headers['set-cookie'] ?? []) as string[];
    const sessionCookie = cookies.find((c) => c.startsWith('session='));
    if (!sessionCookie) throw new Error('Нет session cookie');
    return sessionCookie.split(';')[0]!;
  }

  return { t, db, loginViaOtp };
}

import sharp from 'sharp';
import { createBlock, createDocument, createId, createScreen, type ProjectDocument } from '@blokum/schema';
import { previewImageId } from '../src/play/play.service.js';

const call = (t: TestApp, cookie: string, method: 'post' | 'put' | 'patch' | 'get', url: string, body?: unknown) => {
  const r = request(t.http())[method](`/${API_PREFIX}${url}`).set('Cookie', cookie).set('X-Blokum-CSRF', '1');
  return body === undefined ? r : r.send(body as object);
};
const pub = (t: TestApp, url: string) => request(t.http()).get(`/${API_PREFIX}${url}`);

describe('PL-01…PL-05 · публикация и открытие плеера', () => {
  const pg = pgSkipGuard();
  let t: TestApp;
  let db: TestDb;
  let loginViaOtp: (phone?: string) => Promise<string>;
  let cookie: string;

  beforeAll(async () => {
    try {
      ({ t, db, loginViaOtp } = await makeAppWithAuth());
    } catch (e) {
      if ((e as { code?: string }).code === 'ECONNREFUSED') pg.skip();
    }
  });
  afterAll(async () => {
    await t?.app.close();
    await db?.drop();
  });
  beforeEach(async () => {
    cookie = await loginViaOtp();
  });

  /** A project with a question that has a key (correct, score, tags) and a second screen. */
  async function project(mutate: (doc: ProjectDocument) => void = () => undefined): Promise<{ id: string; slug: string; doc: ProjectDocument; revision: number }> {
    const created = (await call(t, cookie, 'post', '/projects', { title: 'Викторина' }).expect(200)).body as { id: string; slug: string; document: ProjectDocument; draftVersionNumber: number };
    const doc = created.document;
    const q = createBlock('singleChoice');
    if (q.type === 'singleChoice') {
      q.props.options[0]!.correct = true;
      q.props.options[0]!.score = 5;
      q.props.options[0]!.resultTags = ['лиса'];
    }
    doc.screens[0]!.blocks.push(q, createBlock('button'));
    doc.screens.push(createScreen('Итог'));
    mutate(doc);
    const saved = await call(t, cookie, 'put', `/projects/${created.id}/draft`, { document: doc }).set('If-Match', String(created.draftVersionNumber)).expect(200);
    return { id: created.id, slug: created.slug, doc, revision: (saved.body as { revision: number }).revision };
  }

  it('PL-01 · черновик недоступен участнику: «Недоступно», причина не раскрывается', async () => {
    const p = await project();
    const res = await pub(t, `/play/${p.slug}`).expect(404);
    expect(res.body.error).toMatchObject({ code: 'UNAVAILABLE', message: 'Недоступно' });
    await pub(t, '/play/netakogo').expect(404);
  });

  it('L-08 · публикация с ошибками проверки блокируется списком по-русски, версия не создаётся', async () => {
    const p = await project((d) => {
      d.screens[0]!.blocks.push(createBlock('shape', { rules: [{ id: 'pravilo_x1', when: { kind: 'tap', source: { kind: 'block', blockId: 'netakogo_bloka' } }, do: [{ kind: 'goTo', to: 'next' }] }] }));
    });
    const res = await call(t, cookie, 'post', `/projects/${p.id}/publish`).expect(422);
    expect(res.body.error.code).toBe('PUBLISH_BLOCKED');
    expect(res.body.error.issues[0].message).toMatch(/удалённый блок/);
    await pub(t, `/play/${p.slug}`).expect(404);
    const versions = await db.db.select().from(schema.projectVersions).where(eq(schema.projectVersions.projectId, p.id));
    expect(versions.filter((v) => v.kind === 'PUBLISHED')).toHaveLength(0);
  });

  it('LB-02, LB-04 · файл единицы библиотеки в опубликованной сборке виден участнику; снятая единица — «Недоступно»', async () => {
    const [admin] = await db.db.select({ id: schema.users.id }).from(schema.users).limit(1);
    const mediaId = createId();
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    mkdirSync(path.join(os.tmpdir(), admin!.id), { recursive: true });
    writeFileSync(path.join(os.tmpdir(), admin!.id, mediaId), png);
    await db.db.insert(schema.media).values({ id: mediaId, ownerId: admin!.id, kind: 'IMAGE', status: 'READY', mime: 'image/png', bytes: png.length, width: 1, height: 1, sha256: 'd'.repeat(64), variants: {} });
    const collectionId = createId();
    await db.db.insert(schema.libraryCollections).values({ id: collectionId, kind: 'STICKERS', title: 'Стикеры плеера' });
    const itemId = createId();
    await db.db.insert(schema.libraryItems).values({ id: itemId, collectionId, mediaId, title: 'Звезда', license: 'CC0', author: 'Автор', source: 'владелец', rightsConfirmedById: admin!.id });
    const p = await project((d) => void d.screens[0]!.blocks.push(createBlock('image', { props: { media: { source: 'library', id: itemId } } })));
    await call(t, cookie, 'post', `/projects/${p.id}/publish`).expect(200);
    const open = await pub(t, `/play/${p.slug}`).expect(200);
    expect(open.body.media[itemId]).toMatchObject({ kind: 'IMAGE', mime: 'image/png' });
    const file = await pub(t, `/play/${p.slug}/media/${itemId}`).expect(200);
    expect(file.headers['content-type']).toContain('image/png');
    // Чужая единица, которой нет в сборке, не отдаётся.
    const other = createId();
    await db.db.insert(schema.libraryItems).values({ id: other, collectionId, mediaId, title: 'Не в сборке', license: 'CC0', author: 'Автор', source: 'владелец', rightsConfirmedById: admin!.id });
    await pub(t, `/play/${p.slug}/media/${other}`).expect(404);
    await db.db.update(schema.libraryItems).set({ active: false }).where(eq(schema.libraryItems.id, itemId));
    await pub(t, `/play/${p.slug}/media/${itemId}`).expect(404);
  });

  it('LB-02, TH-04 · шрифт библиотеки, выбранный в тексте, виден участнику с файлом; снятый — без шрифта и файла', async () => {
    const [admin] = await db.db.select({ id: schema.users.id }).from(schema.users).limit(1);
    const mediaId = createId();
    mkdirSync(path.join(os.tmpdir(), admin!.id), { recursive: true });
    writeFileSync(path.join(os.tmpdir(), admin!.id, mediaId), Buffer.from('wOF2-test'));
    await db.db.insert(schema.media).values({ id: mediaId, ownerId: admin!.id, kind: 'FONT_SOURCE', status: 'READY', mime: 'font/woff2', bytes: 9, sha256: 'f'.repeat(64), variants: {} });
    const fontId = createId();
    await db.db.insert(schema.fonts).values({ id: fontId, ownerId: admin!.id, family: 'Тестовый Шрифт', styles: { '400': { mediaId } }, hasCyrillic: true, license: 'OFL' });
    const collectionId = createId();
    await db.db.insert(schema.libraryCollections).values({ id: collectionId, kind: 'FONTS', title: 'Шрифты проверки' });
    const itemId = createId();
    await db.db.insert(schema.libraryItems).values({ id: itemId, collectionId, fontId, title: 'Тестовый Шрифт', license: 'OFL', author: 'Автор', source: 'владелец', rightsConfirmedById: admin!.id });
    const p = await project((d) => void d.screens[0]!.blocks.push(createBlock('text', { style: { text: { font: { kind: 'font', id: fontId } } } })));
    await call(t, cookie, 'post', `/projects/${p.id}/publish`).expect(200);
    const open = await pub(t, `/play/${p.slug}`).expect(200);
    expect(open.body.fonts[fontId]).toEqual({ family: `bk-font-${fontId}`, styles: { '400': mediaId } });
    const file = await pub(t, `/play/${p.slug}/media/${mediaId}`).expect(200);
    expect(file.headers['content-type']).toContain('font/woff2');
    // Шрифт, которого нет в сборке, файл не отдаёт.
    const other = createId();
    await db.db.insert(schema.fonts).values({ id: other, ownerId: admin!.id, family: 'Чужой', styles: { '400': { mediaId: createId() } }, hasCyrillic: true, license: 'OFL' });
    await pub(t, `/play/${p.slug}/media/${other}`).expect(404);
    await db.db.update(schema.libraryItems).set({ active: false }).where(eq(schema.libraryItems.id, itemId));
    expect((await pub(t, `/play/${p.slug}`).expect(200)).body.fonts).toEqual({});
    await pub(t, `/play/${p.slug}/media/${mediaId}`).expect(404);
  });

  it('PL-08, PL-09 · ADR-132 · файлы сборки с паролем и «18+» отдаются только с ключом, который выдаёт открытая сборка; картинка превью — без ключа', async () => {
    const ownerId = ((await call(t, cookie, 'get', '/auth/account').expect(200)).body as { id: string }).id;
    // A password is on paid plans and an own preview picture on «Про» (04-TARIFFS): the owner gets «Про» for the test.
    await db.db.insert(schema.subscriptions).values({ userId: ownerId, planCode: 'PRO', period: 'MONTH', status: 'ACTIVE', currentPeriodStart: new Date(Date.now() - 86_400_000), currentPeriodEnd: new Date(Date.now() + 29 * 86_400_000) });
    const photo = createId();
    const cover = createId();
    mkdirSync(path.join(os.tmpdir(), ownerId), { recursive: true });
    for (const id of [photo, cover]) {
      writeFileSync(path.join(os.tmpdir(), ownerId, id), Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
      await db.db.insert(schema.media).values({ id, ownerId, kind: 'IMAGE', status: 'READY', mime: 'image/jpeg', bytes: 4, sha256: id.padEnd(64, '0'), variants: {} });
    }
    const p = await project((d) => {
      d.screens[0]!.blocks.push(createBlock('image', { props: { media: { source: 'media', id: photo } } } as never));
      d.meta.ogImage = { source: 'media', id: cover };
    });
    await call(t, cookie, 'patch', `/projects/${p.id}/access-settings`, { password: 'секрет-42', age18: true }).expect(200);
    await call(t, cookie, 'post', `/projects/${p.id}/publish`).expect(200);
    // Behind the gate: no document, no file without the key; the preview picture is for messengers.
    expect((await pub(t, `/play/${p.slug}`).expect(200)).body.state).toBe('password');
    await pub(t, `/play/${p.slug}/media/${photo}`).expect(404);
    await pub(t, `/play/${p.slug}/media/${photo}?k=${'x'.repeat(32)}`).expect(404);
    await pub(t, `/play/${p.slug}/media/${cover}`).expect(200);
    const opened = (await request(t.http()).post(`/${API_PREFIX}/play/${p.slug}/enter`).set('X-Blokum-CSRF', '1').send({ password: 'секрет-42', age18: true }).expect(200)).body as { state: string; mediaKey?: string };
    expect(opened.state).toBe('ok');
    expect(opened.mediaKey).toMatch(/^[A-Za-z0-9_-]{32}$/);
    await pub(t, `/play/${p.slug}/media/${photo}?k=${opened.mediaKey!}`).expect(200);
    // An open project needs no key and gets none.
    const plain = await project((d) => void d.screens[0]!.blocks.push(createBlock('image', { props: { media: { source: 'media', id: photo } } } as never)));
    await call(t, cookie, 'post', `/projects/${plain.id}/publish`).expect(200);
    expect((await pub(t, `/play/${plain.slug}`).expect(200)).body.mediaKey).toBeUndefined();
    await pub(t, `/play/${plain.slug}/media/${photo}`).expect(200);
  });

  it('PL-05, PL-22 · по умолчанию noindex и страница «Вы переходите»; «Про» может разрешить индексацию, на «Старте» — 402; после понижения тарифа сборка снова закрыта от поиска', async () => {
    const p = await project();
    await call(t, cookie, 'post', `/projects/${p.id}/publish`).expect(200);
    const refused = await call(t, cookie, 'patch', `/projects/${p.id}/access-settings`, { allowIndexing: true }).expect(402);
    expect(refused.body.error.code).toBe('PLAN_LIMIT');
    await call(t, cookie, 'patch', `/projects/${p.id}/access-settings`, { allowIndexing: 'да' }).expect(400);
    expect((await call(t, cookie, 'get', `/projects/${p.id}/access-settings`).expect(200)).body.indexingAllowed).toBe(false);
    await grantPlan(db.db, 'PRO');
    expect((await call(t, cookie, 'get', `/projects/${p.id}/access-settings`).expect(200)).body).toMatchObject({ indexingAllowed: true });
    expect((await pub(t, `/play/${p.slug}`).expect(200)).body).toMatchObject({ indexable: false, directLinks: true });
    await call(t, cookie, 'patch', `/projects/${p.id}/access-settings`, { allowIndexing: true }).expect(200);
    expect((await pub(t, `/play/${p.slug}`).expect(200)).body.indexable).toBe(true);
    await db.db.delete(schema.subscriptions);
    expect((await pub(t, `/play/${p.slug}`).expect(200)).body).toMatchObject({ indexable: false, directLinks: false });
    await call(t, cookie, 'patch', `/projects/${p.id}/access-settings`, { allowIndexing: false }).expect(200);
  });

  it('PL-15 · опубликованное видно участнику без ключа ответов, баллов и меток результатов', async () => {
    const p = await project();
    await call(t, cookie, 'post', `/projects/${p.id}/publish`).expect(200);
    const res = await pub(t, `/play/${p.slug}`).expect(200);
    expect(res.body).toMatchObject({ state: 'ok', slug: p.slug, title: 'Викторина', indexable: false });
    const text = JSON.stringify(res.body);
    for (const secret of ['"correct"', '"score"', '"resultTags"', '"weight"']) expect(text).not.toContain(secret);
    expect(res.body.document.results).toEqual([]);
    expect(res.body.document.screens).toHaveLength(2);
  });

  it('PL-05 · публикация — копия: правка черновика и темы доходит до участников только при новой публикации', async () => {
    const p = await project();
    await call(t, cookie, 'post', `/projects/${p.id}/publish`).expect(200);
    const doc = { ...p.doc, meta: { ...p.doc.meta, title: 'Другое название' } };
    await call(t, cookie, 'put', `/projects/${p.id}/draft`, { document: doc }).set('If-Match', String(p.revision)).expect(200);
    expect((await pub(t, `/play/${p.slug}`).expect(200)).body.document.meta.title).toBe('Викторина');
    await call(t, cookie, 'post', `/projects/${p.id}/publish`).expect(200);
    expect((await pub(t, `/play/${p.slug}`).expect(200)).body.document.meta.title).toBe('Другое название');
    const versions = await db.db.select().from(schema.projectVersions).where(eq(schema.projectVersions.projectId, p.id));
    expect(versions.filter((v) => v.kind === 'PUBLISHED')).toHaveLength(2);
  });

  it('§10.3 · закрытая сборка недоступна; расписание: до начала «Откроется …», после конца — «Сборка закрыта» в теме', async () => {
    const p = await project();
    await call(t, cookie, 'post', `/projects/${p.id}/publish`).expect(200);
    const future = new Date(Date.now() + 86_400_000).toISOString();
    await call(t, cookie, 'patch', `/projects/${p.id}/access-settings`, { scheduledOpenAt: future }).expect(200);
    const early = (await pub(t, `/play/${p.slug}`).expect(200)).body;
    expect(early).toMatchObject({ state: 'not_open', opensAt: future });
    expect(early.text).toMatch(/^Откроется /);
    expect(early.theme.colors.primary).toMatch(/^#/);
    expect(JSON.stringify(early)).not.toContain('"screens"');
    await call(t, cookie, 'patch', `/projects/${p.id}/access-settings`, { scheduledOpenAt: null, scheduledCloseAt: new Date(Date.now() - 1000).toISOString(), closedText: 'Приём ответов окончен' }).expect(200);
    expect((await pub(t, `/play/${p.slug}`).expect(200)).body).toMatchObject({ state: 'closed', text: 'Приём ответов окончен' });
    await call(t, cookie, 'patch', `/projects/${p.id}/access-settings`, { scheduledCloseAt: null }).expect(200);
    await call(t, cookie, 'post', `/projects/${p.id}/status`, { status: 'CLOSED' }).expect(200);
    await pub(t, `/play/${p.slug}`).expect(404);
  });

  it('D-01 · «Открыть снова» открывает ту версию, что видели участники, а не начатые правки черновика (ревью P11.7-3, В-10)', async () => {
    const p = await project();
    await call(t, cookie, 'post', `/projects/${p.id}/publish`).expect(200);
    const before = (await pub(t, `/play/${p.slug}`).expect(200)).body as { title: string };
    await call(t, cookie, 'post', `/projects/${p.id}/status`, { status: 'CLOSED' }).expect(200);
    // Создатель начал правки после закрытия.
    const draft = (await call(t, cookie, 'get', `/projects/${p.id}`).expect(200)).body as { document: { meta: { title: string } }; draftVersionNumber: number };
    draft.document.meta.title = 'Недоделанные правки';
    await call(t, cookie, 'put', `/projects/${p.id}/draft`, { document: draft.document }).set('If-Match', String(draft.draftVersionNumber)).expect(200);
    await call(t, cookie, 'post', `/projects/${p.id}/status`, { status: 'PUBLISHED' }).expect(200);
    const after = (await pub(t, `/play/${p.slug}`).expect(200)).body as { title: string };
    expect(after.title).toBe(before.title);
    expect(after.title).not.toBe('Недоделанные правки');
  });

  it('PL-04 · картинка из опубликованной сборки раздаётся участникам, чужая и не упомянутая — нет', async () => {
    await grantPlan(db.db, 'PRO'); // своя картинка превью — «Про» (04-TARIFFS §2)
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#336699' } }).png().toBuffer();
    const up = await request(t.http()).post(`/${API_PREFIX}/media`).set('Cookie', cookie).set('X-Blokum-CSRF', '1').attach('file', png, { filename: 'a.png', contentType: 'image/png' }).expect(201);
    const other = await request(t.http()).post(`/${API_PREFIX}/media`).set('Cookie', cookie).set('X-Blokum-CSRF', '1').attach('file', await sharp({ create: { width: 5, height: 5, channels: 3, background: '#993366' } }).png().toBuffer(), { filename: 'b.png', contentType: 'image/png' }).expect(201);
    const p = await project((d) => {
      d.meta.ogImage = { source: 'media', id: up.body.id as string };
    });
    await pub(t, `/play/${p.slug}/media/${up.body.id as string}`).expect(404);
    await call(t, cookie, 'post', `/projects/${p.id}/publish`).expect(200);
    // Not processed yet (no worker in this test): not served (ADR-133). The worker marks it READY — then it is.
    await pub(t, `/play/${p.slug}/media/${up.body.id as string}`).expect(404);
    await db.db.update(schema.media).set({ status: 'READY' }).where(inArray(schema.media.id, [up.body.id as string, other.body.id as string]));
    const file = await pub(t, `/play/${p.slug}/media/${up.body.id as string}`).expect(200);
    expect(file.headers['content-type']).toBe('image/png');
    expect(file.headers['x-content-type-options']).toBe('nosniff');
    await pub(t, `/play/${p.slug}/media/${other.body.id as string}`).expect(404);
    const view = (await pub(t, `/play/${p.slug}`).expect(200)).body;
    expect(view.ogImageId).toBe(up.body.id);
    expect(view.media[up.body.id as string]).toMatchObject({ kind: 'IMAGE', mime: 'image/png' });
    expect(view.media[other.body.id as string]).toBeUndefined();
  });

  it('TS-24 · медиафайл на проверке — в view.media есть stub: processing; заблокированный — stub: blocked', async () => {
    await grantPlan(db.db, 'PRO'); // своя картинка превью — «Про» (04-TARIFFS §2)
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#225588' } }).png().toBuffer();
    const up = await request(t.http()).post(`/${API_PREFIX}/media`).set('Cookie', cookie).set('X-Blokum-CSRF', '1').attach('file', png, { filename: 'c.png', contentType: 'image/png' }).expect(201);
    const mediaId = up.body.id as string;
    const p = await project((d) => {
      d.meta.ogImage = { source: 'media', id: mediaId };
    });
    await call(t, cookie, 'post', `/projects/${p.id}/publish`).expect(200);

    // Manually force the media to PROCESSING status (simulates that the worker hasn't finished yet).
    await db.db.update(schema.media).set({ status: 'PROCESSING' }).where(eq(schema.media.id, mediaId));
    const viewProcessing = (await pub(t, `/play/${p.slug}`).expect(200)).body;
    expect(viewProcessing.media[mediaId]).toMatchObject({ stub: 'processing' });
    // ADR-133: the file itself is not given before it is processed — a direct link does not go round the placeholder.
    await pub(t, `/play/${p.slug}/media/${mediaId}`).expect(404);
    await db.db.update(schema.media).set({ status: 'UPLOADED' }).where(eq(schema.media.id, mediaId));
    await pub(t, `/play/${p.slug}/media/${mediaId}`).expect(404);

    // Manually force the media to BLOCKED status (simulates a moderator or NSFW block).
    await db.db.update(schema.media).set({ status: 'BLOCKED' }).where(eq(schema.media.id, mediaId));
    const viewBlocked = (await pub(t, `/play/${p.slug}`).expect(200)).body;
    expect(viewBlocked.media[mediaId]).toMatchObject({ stub: 'blocked' });

    // Restore to READY: stub disappears.
    await db.db.update(schema.media).set({ status: 'READY' }).where(eq(schema.media.id, mediaId));
    const viewReady = (await pub(t, `/play/${p.slug}`).expect(200)).body;
    expect(viewReady.media[mediaId]?.stub).toBeUndefined();
    await pub(t, `/play/${p.slug}/media/${mediaId}`).expect(200);
  });

  it('PL-02 · код QR ведёт на текущий адрес сборки, считает переход и переживает смену slug', async () => {
    const p = await project();
    await call(t, cookie, 'post', `/projects/${p.id}/publish`).expect(200);
    const points = (await call(t, cookie, 'get', `/projects/${p.id}/access-points`).expect(200)).body as Array<{ id: string; code: string }>;
    const code = points[0]!.code;
    const first = await pub(t, `/play/scan/${code}`).expect(200);
    expect(first.body).toEqual({ slug: p.slug, source: code });
    await db.db.update(schema.projects).set({ slug: 'novyjadres' }).where(eq(schema.projects.id, p.id));
    expect((await pub(t, `/play/scan/${code}`).expect(200)).body.slug).toBe('novyjadres');
    const stats = await db.db.select().from(schema.projectStatsDaily).where(eq(schema.projectStatsDaily.projectId, p.id));
    expect(stats.find((s) => s.accessPointId === points[0]!.id)?.opens).toBe(2);
    expect(stats.find((s) => s.accessPointId === '')?.opens).toBe(2);
    await call(t, cookie, 'post', `/projects/${p.id}/access-points/${points[0]!.id}/active`, { active: false }).expect(204);
    await pub(t, `/play/scan/${code}`).expect(404);
    await pub(t, '/play/scan/netakogo').expect(404);
  });
});

describe('PL-04 · какая картинка идёт в превью ссылки', () => {
  it('PL-04 · своя картинка автора важнее снимка первого экрана; без обеих — картинки нет', () => {
    const doc = createDocument({ title: 'Превью' });
    expect(previewImageId(doc)).toBeNull();
    doc.meta.ogSnapshot = { source: 'media', id: 'snimok_1' };
    expect(previewImageId(doc)).toBe('snimok_1');
    doc.meta.ogImage = { source: 'media', id: 'svoya_1' };
    expect(previewImageId(doc)).toBe('svoya_1');
    delete doc.meta.ogImage;
    doc.meta.ogSnapshot = { source: 'library', id: 'iz_biblioteki' };
    expect(previewImageId(doc), 'снимок из библиотеки не бывает: берётся только файл автора').toBeNull();
  });
});
