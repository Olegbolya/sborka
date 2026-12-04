import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema } from '@blokum/db';
import { createId } from '@blokum/schema';
import { parseCsv } from '../src/admin/library-admin.service.js';
import { API_PREFIX } from '../src/app.js';
import type { OtpSender } from '../src/auth/otp-sender.js';
import { createTestDb, pgSkipGuard, startTestApp, testConfig, type TestApp, type TestDb } from './helpers.js';

let phoneCounter = 30000;

describe('LB-01, LB-04, AD-10 · Библиотека платформы', () => {
  const pg = pgSkipGuard();
  let t: TestApp;
  let db: TestDb;
  const sentCodes: { phone: string; code: string }[] = [];

  const otpSender: OtpSender = {
    sendCode: vi.fn((phone: string, code: string) => {
      sentCodes.push({ phone, code });
      return Promise.resolve();
    }),
  };

  beforeAll(async () => {
    try {
      db = await createTestDb();
      t = await startTestApp({ db: db.db, otpSender });
    } catch (e) {
      if ((e as { code?: string }).code === 'ECONNREFUSED') pg.skip();
    }
  });

  afterAll(async () => {
    await t?.app.close();
    await db?.drop();
  });

  beforeEach(() => {
    sentCodes.length = 0;
    vi.clearAllMocks();
    if (db) return db.db.delete(schema.otpRequests).catch(() => {});
  });

  function skip() { return !t; }

  async function loginViaOtp(phone?: string): Promise<string> {
    const p = phone ?? `+7900${String(1000000 + ++phoneCounter).slice(-7)}`;
    await request(t.http())
      .post(`/${API_PREFIX}/auth/otp/request`)
      .set('X-Blokum-CSRF', '1')
      .send({ phone: p, captchaToken: 'ok' })
      .expect(200);
    const { code } = sentCodes[sentCodes.length - 1]!;
    sentCodes.length = 0;
    const res = await request(t.http())
      .post(`/${API_PREFIX}/auth/otp/verify`)
      .set('X-Blokum-CSRF', '1')
      .send({ phone: p, code })
      .expect(200);
    const cookies = res.headers['set-cookie'] as unknown as string[];
    return cookies.find((c) => c.startsWith('session='))!.split(';')[0]!;
  }

  async function loginAsAdmin(): Promise<string> {
    return loginViaOtp(testConfig.adminPhone);
  }

  // ── LB-01 · GET /library/collections ────────────────────────────────────

  it('LB-01 · GET /library/collections — анонимный → 401', async () => {
    if (skip()) return;
    await request(t.http()).get(`/${API_PREFIX}/library/collections`).expect(401);
  });

  it('LB-01 · GET /library/collections — пустой список, когда нет коллекций', async () => {
    if (skip()) return;
    const cookie = await loginViaOtp();
    const res = await request(t.http())
      .get(`/${API_PREFIX}/library/collections`)
      .set('Cookie', cookie)
      .expect(200);
    expect(Array.isArray(res.body)).toBe(true);
  });

  it('LB-01 · GET /library/collections — возвращает активные коллекции', async () => {
    if (skip()) return;
    // Создаём коллекцию напрямую в БД
    const id = createId();
    await db.db.insert(schema.libraryCollections).values({ id, kind: 'STICKERS', title: 'Тестовые стикеры', sort: 0, active: true });

    const cookie = await loginViaOtp();
    const res = await request(t.http())
      .get(`/${API_PREFIX}/library/collections`)
      .set('Cookie', cookie)
      .expect(200);
    const col = (res.body as { id: string; kind: string; title: string }[]).find((c) => c.id === id);
    expect(col).toBeTruthy();
    expect(col?.kind).toBe('STICKERS');
    expect(col?.title).toBe('Тестовые стикеры');
  });

  it('LB-01 · GET /library/collections/:id/items — возвращает пустой список', async () => {
    if (skip()) return;
    const id = createId();
    await db.db.insert(schema.libraryCollections).values({ id, kind: 'REACTIONS', title: 'Реакции', sort: 0, active: true });

    const cookie = await loginViaOtp();
    const res = await request(t.http())
      .get(`/${API_PREFIX}/library/collections/${id}/items`)
      .set('Cookie', cookie)
      .expect(200);
    expect(Array.isArray(res.body)).toBe(true);
  });

  // ── AD-10 · Admin library CRUD ────────────────────────────────────────────

  it('AD-10 · POST /admin/library/collections — не-админ → 403', async () => {
    if (skip()) return;
    const cookie = await loginViaOtp();
    await request(t.http())
      .post(`/${API_PREFIX}/admin/library/collections`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .send({ kind: 'STICKERS', title: 'Тест' })
      .expect(403);
  });

  it('AD-10 · POST /admin/library/collections — админ создаёт коллекцию', async () => {
    if (skip()) return;
    const cookie = await loginAsAdmin();
    const res = await request(t.http())
      .post(`/${API_PREFIX}/admin/library/collections`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .send({ kind: 'BACKGROUNDS', title: 'Фоны', sort: 1 })
      .expect(201);
    expect(res.body.id).toBeTruthy();
    expect(res.body.kind).toBe('BACKGROUNDS');
    expect(res.body.title).toBe('Фоны');
  });

  it('AD-10 · POST /admin/library/collections — без лицензии → 422', async () => {
    if (skip()) return;
    const cookie = await loginAsAdmin();
    // kind — обязательное поле
    await request(t.http())
      .post(`/${API_PREFIX}/admin/library/collections`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .send({ title: 'Без вида' })
      .expect(422);
  });

  it('AD-10 · POST /admin/library/items — единица без ассета → 422', async () => {
    if (skip()) return;
    const cookie = await loginAsAdmin();
    const colRes = await request(t.http())
      .post(`/${API_PREFIX}/admin/library/collections`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .send({ kind: 'STICKERS', title: 'Стикеры 2' })
      .expect(201);
    const collectionId = (colRes.body as { id: string }).id;

    // Ни mediaId, ни fontId — ошибка
    await request(t.http())
      .post(`/${API_PREFIX}/admin/library/items`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .send({ collectionId, title: 'Без ассета', license: 'CC0', author: 'Автор', source: 'https://example.com' })
      .expect(422);
  });

  // ── LB-04 · снятие единицы ────────────────────────────────────────────────

  it('LB-04 · DELETE /admin/library/items/:id — снятая единица помечается inactive', async () => {
    if (skip()) return;
    const cookie = await loginAsAdmin();

    // Создаём коллекцию
    const colRes = await request(t.http())
      .post(`/${API_PREFIX}/admin/library/collections`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .send({ kind: 'STICKERS', title: 'Стикеры 3' })
      .expect(201);
    const collectionId = (colRes.body as { id: string }).id;

    // Создаём медиафайл-заглушку напрямую в БД
    const mediaId = createId();
    await db.db.insert(schema.media).values({
      id: mediaId,
      ownerId: (await db.db.select({ id: schema.users.id }).from(schema.users).limit(1))[0]!.id,
      kind: 'IMAGE',
      status: 'READY',
      mime: 'image/png',
      bytes: 100,
      sha256: 'a'.repeat(64),
      variants: {},
    });

    // Добавляем единицу
    const itemRes = await request(t.http())
      .post(`/${API_PREFIX}/admin/library/items`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .send({ collectionId, mediaId, title: 'Тест-стикер', license: 'CC0', author: 'Авт', source: 'src', tags: ['test'] })
      .expect(201);
    const itemId = (itemRes.body as { id: string }).id;

    // Снимаем
    await request(t.http())
      .delete(`/${API_PREFIX}/admin/library/items/${itemId}`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .send({ reason: 'Тест снятия' })
      .expect(204);

    // Единица неактивна
    const [row] = await db.db.select({ active: schema.libraryItems.active, withdrawnAt: schema.libraryItems.withdrawnAt })
      .from(schema.libraryItems)
      .where(eq(schema.libraryItems.id, itemId));
    expect(row?.active).toBe(false);
    expect(row?.withdrawnAt).toBeTruthy();
  });

  it('LB-04 · снятая единица не появляется в публичном API', async () => {
    if (skip()) return;
    const cookie = await loginAsAdmin();

    const colRes = await request(t.http())
      .post(`/${API_PREFIX}/admin/library/collections`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .send({ kind: 'ANIMATIONS', title: 'Анимации LB-04' })
      .expect(201);
    const collectionId = (colRes.body as { id: string }).id;

    const mediaId = createId();
    const [admin] = await db.db.select({ id: schema.users.id }).from(schema.users).limit(1);
    await db.db.insert(schema.media).values({
      id: mediaId,
      ownerId: admin!.id,
      kind: 'IMAGE',
      status: 'READY',
      mime: 'image/png',
      bytes: 100,
      sha256: 'b'.repeat(64),
      variants: {},
    });

    const itemRes = await request(t.http())
      .post(`/${API_PREFIX}/admin/library/items`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .send({ collectionId, mediaId, title: 'Снятый ресурс', license: 'OWN', author: 'Авт', source: 'src' })
      .expect(201);
    const itemId = (itemRes.body as { id: string }).id;

    // Снимаем
    await request(t.http())
      .delete(`/${API_PREFIX}/admin/library/items/${itemId}`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .send({ reason: 'Тест LB-04' })
      .expect(204);

    // Пользовательский API не возвращает снятую единицу
    const userCookie = await loginViaOtp();
    const list = await request(t.http())
      .get(`/${API_PREFIX}/library/collections/${collectionId}/items`)
      .set('Cookie', userCookie)
      .expect(200);
    expect((list.body as { id: string }[]).find((i) => i.id === itemId)).toBeUndefined();
  });

  it('LB-04 · снятие единицы: владелец черновика с ней получает уведомление, владелец опубликованной — своё, остальные — нет (ревью P11.7-2, М-5)', async () => {
    if (skip()) return;
    const cookie = await loginAsAdmin();
    const collectionId = ((await request(t.http()).post(`/${API_PREFIX}/admin/library/collections`).set('Cookie', cookie).set('X-Blokum-CSRF', '1').send({ kind: 'STICKERS', title: 'Стикеры М-5' }).expect(201)).body as { id: string }).id;
    const [admin] = await db.db.select({ id: schema.users.id }).from(schema.users).limit(1);
    const mediaId = createId();
    await db.db.insert(schema.media).values({ id: mediaId, ownerId: admin!.id, kind: 'IMAGE', status: 'READY', mime: 'image/png', bytes: 100, sha256: 'c'.repeat(64), variants: {} });
    const itemId = ((await request(t.http()).post(`/${API_PREFIX}/admin/library/items`).set('Cookie', cookie).set('X-Blokum-CSRF', '1').send({ collectionId, mediaId, title: 'Ёлка', license: 'OWN', author: 'Авт', source: 'src' }).expect(201)).body as { id: string }).id;

    const project = async (name: string, kind: 'draft' | 'published' | 'none', deleted = false) => {
      const [u] = await db.db.insert(schema.users).values({ displayName: name }).returning({ id: schema.users.id });
      const [p] = await db.db.insert(schema.projects).values({ ownerId: u!.id, title: name, slug: `m5-${createId()}`, deletedAt: deleted ? new Date() : null }).returning({ id: schema.projects.id });
      const document = { schemaVersion: 1, screens: [{ blocks: [{ media: { source: 'library', id: kind === 'none' ? 'drugoy' : itemId } }] }] };
      const [v] = await db.db.insert(schema.projectVersions).values({ projectId: p!.id, number: 1, document: document as never, schemaVersion: 1, sha256: createId(), kind: kind === 'published' ? 'PUBLISHED' : 'DRAFT_SNAPSHOT' }).returning({ id: schema.projectVersions.id });
      await db.db.update(schema.projects).set(kind === 'published' ? { publishedVersionId: v!.id, draftVersionId: v!.id } : { draftVersionId: v!.id }).where(eq(schema.projects.id, p!.id));
      return { userId: u!.id, projectId: p!.id };
    };
    const draft = await project('Черновик с ёлкой', 'draft');
    const published = await project('Опубликованная с ёлкой', 'published');
    const other = await project('Без ёлки', 'none');
    const removed = await project('Удалённая с ёлкой', 'draft', true);

    await request(t.http()).delete(`/${API_PREFIX}/admin/library/items/${itemId}`).set('Cookie', cookie).set('X-Blokum-CSRF', '1').send({ reason: 'Нет прав' }).expect(204);

    const notes = async (userId: string) => db.db.select().from(schema.notifications).where(eq(schema.notifications.userId, userId));
    const [d] = await notes(draft.userId);
    expect(d).toMatchObject({ kind: 'LIBRARY_ITEM_WITHDRAWN', projectId: draft.projectId });
    expect(d!.body).toContain('«Ёлка»');
    expect(d!.body).toContain('Нет прав');
    expect(d!.body).toContain('в черновике');
    const pub = await notes(published.userId);
    expect(pub).toHaveLength(1); // черновик и опубликованная версия одного проекта — одно уведомление
    expect(pub[0]!.body).toContain('опубликованных сборках');
    expect(await notes(other.userId)).toHaveLength(0);
    expect(await notes(removed.userId)).toHaveLength(0);
  });

  it('AD-10 · LB-05 · разбор CSV: перенос строки, запятая и кавычка внутри кавычек, \\r\\n и пустые строки (ревью P11.7-2, М-4)', () => {
    expect(parseCsv('\uFEFFa,b\r\n"строка 1\r\nстрока 2","с ""кавычкой"", и запятой"\r\n\r\nx,\n')).toEqual([
      ['a', 'b'],
      ['строка 1\nстрока 2', 'с "кавычкой", и запятой'],
      ['x', ''],
    ]);
    expect(parseCsv('')).toEqual([]);
  });

  it('AD-10 · GET /admin/library/licenses — манифест лицензий', async () => {
    if (skip()) return;
    const cookie = await loginAsAdmin();
    const res = await request(t.http())
      .get(`/${API_PREFIX}/admin/library/licenses`)
      .set('Cookie', cookie)
      .expect(200);
    expect(Array.isArray(res.body)).toBe(true);
  });

  // ── LB-02 · поиск и теги ─────────────────────────────────────────────────

  it('LB-02 · GET /library/collections/:id/items?search= — поиск по названию', async () => {
    if (skip()) return;
    const adminCookie = await loginAsAdmin();

    const colRes = await request(t.http())
      .post(`/${API_PREFIX}/admin/library/collections`)
      .set('Cookie', adminCookie).set('X-Blokum-CSRF', '1')
      .send({ kind: 'STICKERS', title: 'Коллекция-поиск-LB-02' }).expect(201);
    const collectionId = (colRes.body as { id: string }).id;

    const mediaId = createId();
    const [admin] = await db.db.select({ id: schema.users.id }).from(schema.users).limit(1);
    await db.db.insert(schema.media).values({ id: mediaId, ownerId: admin!.id, kind: 'IMAGE', status: 'READY', mime: 'image/png', bytes: 100, sha256: 'c'.repeat(64), variants: {} });

    await request(t.http()).post(`/${API_PREFIX}/admin/library/items`).set('Cookie', adminCookie).set('X-Blokum-CSRF', '1')
      .send({ collectionId, mediaId, title: 'Уникальный-ресурс-xyz', license: 'CC0', author: 'Авт', source: 'src', tags: ['тест-тег'] }).expect(201);

    const userCookie = await loginViaOtp();
    const res = await request(t.http()).get(`/${API_PREFIX}/library/collections/${collectionId}/items?search=уникальный-ресурс`).set('Cookie', userCookie).expect(200);
    expect((res.body as { id: string; title: string }[]).some((i) => i.title === 'Уникальный-ресурс-xyz')).toBe(true);

    const empty = await request(t.http()).get(`/${API_PREFIX}/library/collections/${collectionId}/items?search=несуществует`).set('Cookie', userCookie).expect(200);
    expect((empty.body as unknown[]).length).toBe(0);
  });

  it('E-14 · LB-02 · GET /library/search?q= — поиск по всем открытым коллекциям: по словам в названии и тегах; снятые, закрытые коллекции и анонимный — нет (ревью P11.7-2, М-2)', async () => {
    if (skip()) return;
    const adminCookie = await loginAsAdmin();
    const [admin] = await db.db.select({ id: schema.users.id }).from(schema.users).limit(1);
    const collection = async (title: string) => ((await request(t.http()).post(`/${API_PREFIX}/admin/library/collections`).set('Cookie', adminCookie).set('X-Blokum-CSRF', '1').send({ kind: 'STICKERS', title }).expect(201)).body as { id: string }).id;
    const item = async (collectionId: string, title: string, tags: string[]) => {
      const mediaId = createId();
      await db.db.insert(schema.media).values({ id: mediaId, ownerId: admin!.id, kind: 'IMAGE', status: 'READY', mime: 'image/png', bytes: 100, sha256: 'd'.repeat(64), variants: {} });
      return ((await request(t.http()).post(`/${API_PREFIX}/admin/library/items`).set('Cookie', adminCookie).set('X-Blokum-CSRF', '1').send({ collectionId, mediaId, title, license: 'CC0', author: 'Авт', source: 'src', tags }).expect(201)).body as { id: string }).id;
    };
    const a = await collection('Поиск везде А');
    const b = await collection('Поиск везде Б');
    const snowman = await item(a, 'Снеговик-м2 весёлый', ['зима']);
    const byTag = await item(b, 'Шапка-м2', ['снеговик-м2', 'зима']);
    const withdrawn = await item(b, 'Снеговик-м2 снятый', []);
    await request(t.http()).delete(`/${API_PREFIX}/admin/library/items/${withdrawn}`).set('Cookie', adminCookie).set('X-Blokum-CSRF', '1').send({ reason: 'Снят' }).expect(204);
    const closed = await collection('Поиск везде закрытая');
    await item(closed, 'Снеговик-м2 из закрытой', []);
    await db.db.update(schema.libraryCollections).set({ active: false }).where(eq(schema.libraryCollections.id, closed));

    const userCookie = await loginViaOtp();
    const find = async (q: string) => ((await request(t.http()).get(`/${API_PREFIX}/library/search`).query({ q }).set('Cookie', userCookie).expect(200)).body as Array<{ id: string; kind: string | null }>);
    const found = await find('СНЕГОВИК-м2');
    expect(found.map((i) => i.id).sort()).toEqual([snowman, byTag].sort());
    expect(found[0]!.kind).toBe('IMAGE');
    expect((await find('снеговик-м2 весёлый')).map((i) => i.id)).toEqual([snowman]); // каждое слово должно найтись
    expect(await find('   ')).toEqual([]);
    expect(await find('100%_')).toEqual([]); // знаки шаблона LIKE — обычные символы
    await request(t.http()).get(`/${API_PREFIX}/library/search?q=снеговик`).expect(401);
  });

  it('LB-02 · GET /library/items/:id/file — файл единицы для вошедшего; в списке есть тип и размер; снятая единица и анонимный — отказ', async () => {
    if (skip()) return;
    const adminCookie = await loginAsAdmin();
    const colRes = await request(t.http()).post(`/${API_PREFIX}/admin/library/collections`).set('Cookie', adminCookie).set('X-Blokum-CSRF', '1').send({ kind: 'STICKERS', title: 'Файлы LB-02' }).expect(201);
    const collectionId = (colRes.body as { id: string }).id;
    const [admin] = await db.db.select({ id: schema.users.id }).from(schema.users).limit(1);
    const mediaId = createId();
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    mkdirSync(path.join(os.tmpdir(), admin!.id), { recursive: true });
    writeFileSync(path.join(os.tmpdir(), admin!.id, mediaId), png);
    await db.db.insert(schema.media).values({ id: mediaId, ownerId: admin!.id, kind: 'IMAGE', status: 'READY', mime: 'image/png', bytes: png.length, width: 640, height: 480, sha256: 'e'.repeat(64), variants: {} });
    const item = (await request(t.http()).post(`/${API_PREFIX}/admin/library/items`).set('Cookie', adminCookie).set('X-Blokum-CSRF', '1').send({ collectionId, mediaId, title: 'Файловая единица', license: 'CC0', author: 'Авт', source: 'src' }).expect(201)).body as { id: string };
    const userCookie = await loginViaOtp();
    const counted = (await request(t.http()).get(`/${API_PREFIX}/library/collections`).set('Cookie', userCookie).expect(200)).body as Array<{ id: string; itemCount: number }>;
    expect(counted.find((c) => c.id === collectionId)?.itemCount).toBe(1);
    await request(t.http()).get(`/${API_PREFIX}/library/items/${item.id}/file`).expect(401);
    const file = await request(t.http()).get(`/${API_PREFIX}/library/items/${item.id}/file`).set('Cookie', userCookie).expect(200);
    expect(file.headers['content-type']).toContain('image/png');
    const list = (await request(t.http()).get(`/${API_PREFIX}/library/collections/${collectionId}/items`).set('Cookie', userCookie).expect(200)).body as Array<{ id: string; kind: string; width: number; height: number }>;
    expect(list.find((i) => i.id === item.id)).toMatchObject({ kind: 'IMAGE', width: 640, height: 480 });
    const byIds = (await request(t.http()).get(`/${API_PREFIX}/library/items?ids=${item.id},net-takoj`).set('Cookie', userCookie).expect(200)).body as Array<{ id: string }>;
    expect(byIds.map((i) => i.id)).toEqual([item.id]);
    await request(t.http()).delete(`/${API_PREFIX}/admin/library/items/${item.id}`).set('Cookie', adminCookie).set('X-Blokum-CSRF', '1').send({ reason: 'Проверка файла' }).expect(204);
    expect((await request(t.http()).get(`/${API_PREFIX}/library/items?ids=${item.id}`).set('Cookie', userCookie).expect(200)).body).toEqual([]);
    await request(t.http()).get(`/${API_PREFIX}/library/items/${item.id}/file`).set('Cookie', userCookie).expect(404);
  });

  it('LB-02 · GET /library/fonts — шрифты библиотеки для вошедшего, файл начертания; снятый шрифт и анонимный — отказ', async () => {
    if (skip()) return;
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
    const userCookie = await loginViaOtp();
    await request(t.http()).get(`/${API_PREFIX}/library/fonts`).expect(401);
    const all = (await request(t.http()).get(`/${API_PREFIX}/library/fonts`).set('Cookie', userCookie).expect(200)).body as Array<{ id: string; family: string; hasCyrillic: boolean; styles: string[] }>;
    expect(all.find((f) => f.id === fontId)).toMatchObject({ family: 'Тестовый Шрифт', hasCyrillic: true, styles: ['400'] });
    expect(((await request(t.http()).get(`/${API_PREFIX}/library/fonts?ids=${fontId},net-takogo`).set('Cookie', userCookie).expect(200)).body as Array<{ id: string }>).map((f) => f.id)).toEqual([fontId]);
    await request(t.http()).get(`/${API_PREFIX}/library/fonts/${fontId}/400/file`).expect(401);
    const file = await request(t.http()).get(`/${API_PREFIX}/library/fonts/${fontId}/400/file`).set('Cookie', userCookie).expect(200);
    expect(file.headers['content-type']).toContain('font/woff2');
    await request(t.http()).get(`/${API_PREFIX}/library/fonts/${fontId}/700/file`).set('Cookie', userCookie).expect(404);
    await db.db.update(schema.libraryItems).set({ active: false }).where(eq(schema.libraryItems.id, itemId));
    expect(((await request(t.http()).get(`/${API_PREFIX}/library/fonts?ids=${fontId}`).set('Cookie', userCookie).expect(200)).body as unknown[])).toEqual([]);
    await request(t.http()).get(`/${API_PREFIX}/library/fonts/${fontId}/400/file`).set('Cookie', userCookie).expect(404);
  });

  // ── LB-05 · ZIP-импорт ───────────────────────────────────────────────────

  it('LB-05 · POST /admin/library/import — ZIP без CSV-манифеста → 422', async () => {
    if (skip()) return;
    const cookie = await loginAsAdmin();
    const AdmZip = (await import('adm-zip')).default;
    const zip = new AdmZip();
    zip.addFile('test.png', Buffer.from('PNG'), '');
    await request(t.http()).post(`/${API_PREFIX}/admin/library/import`).set('Cookie', cookie).set('X-Blokum-CSRF', '1')
      .attach('file', zip.toBuffer(), { filename: 'import.zip', contentType: 'application/zip' }).expect(422);
  });

  it('LB-05 · ADR-133 · ZIP-импорт (перенос строки внутри кавычек CSV): файл распознаётся по содержимому, сохраняется на диск и уходит в обработку; единица включена', async () => {
    if (skip()) return;
    const cookie = await loginAsAdmin();
    const admin = (await request(t.http()).get(`/${API_PREFIX}/auth/account`).set('Cookie', cookie).expect(200)).body as { id: string };
    const col = (await request(t.http()).post(`/${API_PREFIX}/admin/library/collections`).set('Cookie', cookie).set('X-Blokum-CSRF', '1').send({ kind: 'STICKERS', title: 'Наклейки импорта' }).expect(201)).body as { id: string };
    const AdmZip = (await import('adm-zip')).default;
    const sharp = (await import('sharp')).default;
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#e8572a' } }).png().toBuffer();
    const zip = new AdmZip();
    zip.addFile('zvezda.png', png);
    zip.addFile('fake.png', Buffer.from('<html><script>alert(1)</script></html>'));
    zip.addFile('opis.csv', Buffer.from(`filename,collection_id,title,license,author,source,attribution,tags\nzvezda.png,${col.id},Звезда,OWN,Владелец,своя работа,"Рисунок владельца,\nсделан для Блоккера",праздник\nfake.png,${col.id},Подделка,OWN,Владелец,своя работа,,\n`));
    const res = (await request(t.http()).post(`/${API_PREFIX}/admin/library/import`).set('Cookie', cookie).set('X-Blokum-CSRF', '1').attach('file', zip.toBuffer(), { filename: 'import.zip', contentType: 'application/zip' }).expect(200)).body as { imported: number; errors: string[] };
    expect(res.imported).toBe(1);
    expect(res.errors).toEqual([expect.stringContaining('Строка 3: HTML-файлы запрещены')]);
    const [item] = await db.db.select().from(schema.libraryItems).where(eq(schema.libraryItems.title, 'Звезда'));
    expect(item).toMatchObject({ active: true, collectionId: col.id });
    // Ревью P11.7-2, М-4: подпись с переносом строки внутри кавычек не разрывает строку манифеста.
    expect(item!.attribution).toBe('Рисунок владельца,\nсделан для Блоккера');
    const [m] = await db.db.select().from(schema.media).where(eq(schema.media.id, item!.mediaId!));
    expect(m).toMatchObject({ kind: 'IMAGE', mime: 'image/png', status: 'UPLOADED', bytes: png.length, ownerId: admin.id });
    expect(m!.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(existsSync(path.join(testConfig.mediaDir, admin.id, m!.id))).toBe(true);
  });

  it('LB-05 · ADR-133 · ZIP-бомба (заявленный распакованный размер больше 300 МБ) отклоняется до распаковки', async () => {
    if (skip()) return;
    const cookie = await loginAsAdmin();
    const AdmZip = (await import('adm-zip')).default;
    const zip = new AdmZip();
    // 21 МБ нулей сжимаются в несколько килобайт: один такой файл больше предела в 20 МБ.
    zip.addFile('nuli.png', Buffer.alloc(21 * 1024 * 1024));
    zip.addFile('opis.csv', Buffer.from('filename,collection_id,title,license,author,source\n'));
    const res = await request(t.http()).post(`/${API_PREFIX}/admin/library/import`).set('Cookie', cookie).set('X-Blokum-CSRF', '1').attach('file', zip.toBuffer(), { filename: 'bomba.zip', contentType: 'application/zip' }).expect(422);
    expect(res.body.error.code).toBe('ZIP_FILE_TOO_LARGE');
  });

  it('AD-10 · LB-05 · загрузка одной единицы файлом с карточкой лицензии и список единиц коллекции (страница «Библиотека» админки)', async () => {
    if (skip()) return;
    const cookie = await loginAsAdmin();
    const col = (await request(t.http()).post(`/${API_PREFIX}/admin/library/collections`).set('Cookie', cookie).set('X-Blokum-CSRF', '1').send({ kind: 'BACKGROUNDS', title: 'Фоны по одному' }).expect(201)).body as { id: string };
    const sharp = (await import('sharp')).default;
    const png = await sharp({ create: { width: 6, height: 4, channels: 3, background: '#2a7be8' } }).png().toBuffer();
    const send = (fields: Record<string, string>, file: Buffer, name = 'fon.png') => {
      let r = request(t.http()).post(`/${API_PREFIX}/admin/library/items/upload`).set('Cookie', cookie).set('X-Blokum-CSRF', '1');
      for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
      return r.attach('file', file, { filename: name, contentType: 'image/png' });
    };
    const card = { collectionId: col.id, title: 'Синий фон', license: 'CC0', author: 'Владелец', source: 'своя работа', tags: 'синий|фон' };
    // Without a licence the card is refused and nothing is stored.
    const before = (await db.db.select().from(schema.media)).length;
    expect((await send({ ...card, license: '' }, png).expect(422)).body.error.code).toBe('INVALID_LICENSE');
    expect((await send(card, Buffer.from('<html></html>'), 'fon.html').expect(422)).body.error.code).toBe('FILE_REJECTED');
    expect((await db.db.select().from(schema.media)).length).toBe(before);
    const item = (await send(card, png).expect(201)).body as { id: string; mediaId: string; tags: string[]; active: boolean };
    expect(item).toMatchObject({ active: true, tags: ['синий', 'фон'] });
    const [m] = await db.db.select().from(schema.media).where(eq(schema.media.id, item.mediaId));
    expect(m).toMatchObject({ kind: 'IMAGE', status: 'UPLOADED', bytes: png.length });
    await request(t.http()).delete(`/${API_PREFIX}/admin/library/items/${item.id}`).set('Cookie', cookie).set('X-Blokum-CSRF', '1').send({ reason: 'Заменён' }).expect(204);
    const list = (await request(t.http()).get(`/${API_PREFIX}/admin/library/collections/${col.id}/items`).set('Cookie', cookie).expect(200)).body as Array<Record<string, unknown>>;
    expect(list).toEqual([expect.objectContaining({ id: item.id, title: 'Синий фон', active: false, withdrawReason: 'Заменён', mediaStatus: 'UPLOADED', mediaKind: 'IMAGE' })]);
    // A fonts collection takes a font by its id, not a file.
    const fonts = (await request(t.http()).post(`/${API_PREFIX}/admin/library/collections`).set('Cookie', cookie).set('X-Blokum-CSRF', '1').send({ kind: 'FONTS', title: 'Шрифты' }).expect(201)).body as { id: string };
    expect((await send({ ...card, collectionId: fonts.id }, png).expect(422)).body.error.code).toBe('FONT_BY_ID');
    const user = await loginViaOtp();
    await request(t.http()).get(`/${API_PREFIX}/admin/library/collections/${col.id}/items`).set('Cookie', user).expect(403);
  });
});
