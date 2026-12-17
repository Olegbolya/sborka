import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { glob } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { schema } from '@blokum/db';
import { createId } from '@blokum/schema';
import { isClamAvailable, scanFile, scannersRequired } from '@blokum/observability/clamav';
import { and, eq, isNull, sum } from 'drizzle-orm';
import { FeatureFlagsService } from '../src/admin/feature-flags.service.js';
import { API_PREFIX } from '../src/app.js';
import type { OtpSender } from '../src/auth/otp-sender.js';
import { commercialVendor, isFontLicense } from '../src/fonts/font-processor.js';
import { createTestDb, grantPlan, pgSkipGuard, startTestApp, type TestApp, type TestDb } from './helpers.js';

vi.mock('@blokum/observability/clamav', () => ({
  isClamAvailable: vi.fn().mockResolvedValue(false),
  scanFile: vi.fn(),
  scannersRequired: vi.fn().mockReturnValue(false),
}));

/** Буфер с валидным TTF-заголовком, но мусорным содержимым — fontkit не сможет прочитать. */
const BROKEN_TTF = Buffer.concat([
  Buffer.from([0x00, 0x01, 0x00, 0x00]), // TTF magic
  Buffer.alloc(256, 0xaa),               // мусор
]);

/** Буфер, превышающий 10 МБ с TTF-заголовком. */
const BIG_TTF = Buffer.concat([
  Buffer.from([0x00, 0x01, 0x00, 0x00]),
  Buffer.alloc(10 * 1024 * 1024 + 1, 0x00),
]);

/** Ищет файл Geist-Regular.ttf в node_modules/.pnpm и возвращает путь или null. */
async function findGeistTtf(): Promise<string | null> {
  // Ищем от корня монорепо
  const repoRoot = path.resolve(process.cwd(), '../../');
  const pattern = 'node_modules/.pnpm/next@*/node_modules/next/dist/compiled/@vercel/og/Geist-Regular.ttf';
  try {
    const matches: string[] = [];
    for await (const match of glob(pattern, { cwd: repoRoot })) {
      matches.push(path.resolve(repoRoot, match));
    }
    if (matches.length > 0) return matches[0]!;
  } catch {
    // glob недоступен или путь не найден
  }
  // Пробуем напрямую от текущей директории
  try {
    const matches: string[] = [];
    for await (const match of glob(pattern, { cwd: process.cwd() })) {
      matches.push(path.resolve(process.cwd(), match));
    }
    if (matches.length > 0) return matches[0]!;
  } catch {
    // ignore
  }
  return null;
}

// Synthetic WOFF2: one family, weights 400/700, glyph A plus optional U+0410. No installed/system font required.
const coverageFonts = {
  regularCyr: 'd09GMgABAAAAAAFQAAoAAAAAA0QAAAEJAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAABmAAPAo4QgsIAAE2AiQDCAQgBYIWByAblQLIHgVuW0NdLiGlF/vEIHrFQ/xaezP/394dlqxuRC2ZVbyRJRZComQapAbZ8l7MG5Tm6x/KcN1tpQIMESrofbMdj3Dw5iMejniAuwsw6LJUsyyIgjTwLD3ZpqChCNKDPQheU/Ihfj2VyQy0f4UDbuULdLuU1icAoAWJgklFYFI1i0YVkvauo092738EAApokGgwBqiAEKWMvjxVkPFj5uDLIBBcf7D7I2f8M3j5hq9Ll4xNkqt5okgQ/JnIB7LZ1AUAIKAlB4o+QNLrOYKLOhSWvQ3ShFcUy55R7Vnc0VjEDY9u05VYahAbjXKthgLSWcU37Mqt/gPO5DaT2SAGZPXSTb7TdlwA',
  regularLat: 'd09GMgABAAAAAAFEAAoAAAAAAyAAAAD8AAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAABmAANAocNgsGAAE2AiQDBgQgBYIWByAbfwLIrgrMc/0BNThTCNNSHsSbvtgQD/GH+u7uJxha+jFJx8S1tdvKw6RYoBKXrFQsZ73ZXphq/aHYRPVNiKrwmTG2YxNilIkwivUAnf/TwBW4aLPjiKID5wCDlsWYxWHWFtDbu41NPYK/5YiG9KLKHJ8GGnKAjtc4Qaj6KlLdDwCgg0RhrATGmo6mCZyu6LAEgAQNgcIQ0ABRtr+NywwQCD7+/OrgXxd8+L0duTG5naMkCL4X8oUzzwQAIOLEWCCVAAkAgIEzIJpRYdP3II18oWx6R3NkvWNoHQ+SYN8dVgm2bc0y+SCvoZCd3fEPutI8xyUYHt0bHb1qHBgA',
  boldCyr: 'd09GMgABAAAAAAFMAAoAAAAAAywAAAEDAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAABmAAPAo4QgsIAAE2AiQDCAQgBYF+ByAbfQLIngWOa1I3gxOkdJ5dYugaD9Ha783s/kOjt0uoN5OKJ8haKpGYiaQG2fK9bUN+R77jBJ7ZGkkIkaAFjWslBA9vQe+b7XiEgzcf8XDEAxz4oMtSzbIg7NLAk/Rkm4KGIkiCfSZ4Tcm7XE8lMgPtXqG1XxXqdiitTwBACxIFI4rAiGoGjSok7F1Hnuw+/ggAFNAg0WAYUAEhShl6foyAkONJl0EguJ3E14fSfz+Ub/g692lshFzJJxQJgj8TeQfNJAsAQLTmHCj6AEmv5wCIOiAseS+kfm8oZtyj2jG1szGFKw3bcEEMToSgzFIdMFMflFv+T06oazucIKRicTvjoh0YAAA=',
  boldLat: 'd09GMgABAAAAAAE8AAoAAAAAAwgAAAD0AAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAABmAANAocNgsGAAE2AiQDBgQgBYF+ByAbZwLILgpsG5Z95bA0mI42b22Ih6e19v7M3mH1Duom1JtJxZOYhASNWiE1CIVMJsIoJggPbz1A5z/wos2OI4pOhNtqWWhxljUPpO2B3m1s6gn8LUdEhD/KaTutokAO0NQZpRkz2f8kufQNAChBQkZNFqgplCgUAjP/6mELAAkUCGRUAQUgcsvleS1rAwSC26mPr139Neb8Cz8rQ69GGkwLWQJB+iBtq+lMCQBA2LQmkGQhzaCqYlYWRZPQ77ORNHpH1mkHhUntm1XtWLds0KhVx049OPbo0blbN/rMunXlaGCXyEqLzr158mz1cuPou5b4iGcCAA==',
};

let phoneCounter = 10000;

describe('TH-04, TS-26 · пользовательские шрифты', () => {
  const pg = pgSkipGuard();
  let t: TestApp;
  let db: TestDb;
  let mediaDir: string;
  let geistPath: string | null = null;
  const sentCodes: { phone: string; code: string }[] = [];

  const otpSender: OtpSender = {
    sendCode: vi.fn((phone: string, code: string) => {
      sentCodes.push({ phone, code });
      return Promise.resolve();
    }),
  };

  beforeAll(async () => {
    geistPath = await findGeistTtf();
    try {
      db = await createTestDb();
      mediaDir = mkdtempSync(path.join(os.tmpdir(), 'blokum-fonts-test-'));
      t = await startTestApp({ db: db.db, otpSender }, { mediaDir, phoneLogin: true });
    } catch (e) {
      if ((e as { code?: string }).code === 'ECONNREFUSED') { pg.skip(); return; }
      throw e;
    }
  });

  afterAll(async () => {
    await t?.app.close();
    await db?.drop();
    try { if (mediaDir) rmSync(mediaDir, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  beforeEach(() => {
    sentCodes.length = 0;
    vi.clearAllMocks();
  });

  function skip() { return !t; }
  function skipNoFont() { return !t || !geistPath; }

  async function loginViaOtp(): Promise<string> {
    if (db) await db.db.delete(schema.otpRequests).catch(() => {});
    const phone = `+7900${String(1000000 + ++phoneCounter).slice(-7)}`;
    await request(t.http())
      .post(`/${API_PREFIX}/auth/otp/request`)
      .set('X-Blokum-CSRF', '1')
      .send({ phone, captchaToken: 'ok' })
      .expect(200);
    const { code } = sentCodes[sentCodes.length - 1]!;
    sentCodes.length = 0;
    const res = await request(t.http())
      .post(`/${API_PREFIX}/auth/otp/verify`)
      .set('X-Blokum-CSRF', '1')
      .send({ phone, code })
      .expect(200);
    const cookies = res.headers['set-cookie'] as unknown as string[];
    return cookies.find((c) => c.startsWith('session='))!.split(';')[0]!;
  }

  it('TH-04 · POST /fonts — без указания лицензии отказ с понятным текстом', async () => {
    if (skip() || !geistPath) return;
    const cookie = await loginViaOtp();
    await grantPlan(db.db, 'AUTHOR');
    const buf = await readFile(geistPath);
    const res = await request(t.http())
      .post(`/${API_PREFIX}/fonts`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .attach('file', buf, { filename: 'Geist-Regular.ttf', contentType: 'application/octet-stream' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('FONT_LICENSE_REQUIRED');
    const wrong = await request(t.http())
      .post(`/${API_PREFIX}/fonts`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .field('license', 'ЛЮБАЯ')
      .attach('file', buf, { filename: 'Geist-Regular.ttf', contentType: 'application/octet-stream' });
    expect(wrong.status).toBe(400);
  });

  it('TH-04 · лицензия сохраняется вместе со шрифтом', async () => {
    if (skip() || !geistPath) return;
    const cookie = await loginViaOtp();
    await grantPlan(db.db, 'AUTHOR');
    const buf = await readFile(geistPath);
    const res = await request(t.http())
      .post(`/${API_PREFIX}/fonts`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .field('license', 'OFL')
      .attach('file', buf, { filename: 'Geist-Regular.ttf', contentType: 'application/octet-stream' });
    expect(res.status).toBe(201);
    expect(res.body.license).toBe('OFL');
  });

  it('TH-04 · метаданные: коммерческая словолитня распознаётся, свободный шрифт — нет', () => {
    const none = { copyright: null, manufacturer: null, vendorId: null, licenseText: null };
    expect(commercialVendor({ ...none, copyright: 'Copyright 2024 The Geist Project Authors' })).toBeNull();
    expect(commercialVendor({ ...none, copyright: '© 2010 Monotype Imaging Inc. All rights reserved.' })).toBe('monotype');
    expect(commercialVendor({ ...none, manufacturer: 'Linotype GmbH' })).toBe('linotype');
    expect(commercialVendor({ ...none, vendorId: 'MONO' })).toBe('MONO');
    expect(isFontLicense('OFL')).toBe(true);
    expect(isFontLicense('GPL')).toBe(false);
  });

  it('TH-04 · POST /fonts — отклоняет слишком большой файл (>10 МБ)', async () => {
    if (skip()) return;
    const cookie = await loginViaOtp();
    await grantPlan(db.db, 'AUTHOR');
    const res = await request(t.http())
      .post(`/${API_PREFIX}/fonts`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .field('license', 'OFL')
      .attach('file', BIG_TTF, { filename: 'big.ttf', contentType: 'application/octet-stream' });
    // NestJS FileInterceptor returns 413 (multer LIMIT_FILE_SIZE) or 400 (processFont check)
    expect([400, 413]).toContain(res.status);
  });

  it('TH-04 · POST /fonts — отклоняет битый файл (TTF-заголовок, мусор внутри)', async () => {
    if (skip()) return;
    const cookie = await loginViaOtp();
    await grantPlan(db.db, 'AUTHOR');
    const res = await request(t.http())
      .post(`/${API_PREFIX}/fonts`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .field('license', 'OFL')
      .attach('file', BROKEN_TTF, { filename: 'broken.ttf', contentType: 'application/octet-stream' })
      .expect(400);
    expect(res.body.error?.code).toMatch(/FONT_BROKEN|FONT_INVALID_FORMAT|FONT_CONVERSION_FAILED/);
    expect(res.body.error?.message).toMatch(/[а-яё]/i);
  });

  it('TS-21 · шрифт проверяется до перекодирования, заражённый файл удаляется, без обязательного сканера загрузка останавливается', async () => {
    if (skip()) return;
    const cookie = await loginViaOtp();
    const user = await request(t.http()).get(`/${API_PREFIX}/auth/me`).set('Cookie', cookie).expect(200);
    await grantPlan(db.db, 'PRO');
    const send = () => request(t.http()).post(`/${API_PREFIX}/fonts`).set('Cookie', cookie).set('X-Blokum-CSRF', '1')
      .field('license', 'OFL').attach('file', BROKEN_TTF, { filename: 'suspect.ttf', contentType: 'application/octet-stream' });
    vi.mocked(isClamAvailable).mockResolvedValueOnce(true);
    let scannedPath = '';
    vi.mocked(scanFile).mockImplementationOnce(async (filename) => {
      scannedPath = filename;
      expect(await readFile(filename)).toEqual(BROKEN_TTF);
      return { isVirus: true, virusName: 'test-signature' };
    });
    expect((await send().expect(422)).body.error.code).toBe('FONT_MALWARE');
    expect(scannedPath).toBeTruthy();
    expect(existsSync(scannedPath)).toBe(false);
    vi.mocked(scannersRequired).mockReturnValueOnce(true);
    expect((await send().expect(503)).body.error.code).toBe('FONT_SCANNER_UNAVAILABLE');
    expect(await db.db.select().from(schema.media).where(eq(schema.media.ownerId, user.body.id as string))).toHaveLength(0);
  });

  it('TH-04 · TS-26 · не больше 20 загрузок шрифтов в час на человека — перекодирование тяжёлое (ревью P11.7-2, В-2)', async () => {
    if (skip()) return;
    const cookie = await loginViaOtp();
    await grantPlan(db.db, 'AUTHOR');
    const send = () => request(t.http()).post(`/${API_PREFIX}/fonts`).set('Cookie', cookie).set('X-Blokum-CSRF', '1').field('license', 'OFL').attach('file', BROKEN_TTF, { filename: 'broken.ttf', contentType: 'application/octet-stream' });
    for (let i = 0; i < 20; i++) expect((await send()).status).toBe(400);
    const limited = await send();
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('TOO_MANY_FONTS');
  });

  it('TH-04 · POST /fonts — принимает шрифт и возвращает hasCyrillic', async () => {
    if (skipNoFont()) return;
    const cookie = await loginViaOtp();
    await grantPlan(db.db, 'AUTHOR');
    const buf = await readFile(geistPath!);
    const res = await request(t.http())
      .post(`/${API_PREFIX}/fonts`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .field('license', 'OFL')
      .attach('file', buf, { filename: 'Geist-Regular.ttf', contentType: 'application/octet-stream' })
      .expect(201);
    expect(res.body.id).toBeTruthy();
    expect(res.body.family).toBeTruthy();
    expect(typeof res.body.styles).toBe('object');
    expect(Object.keys(res.body.styles as Record<string, unknown>).length).toBeGreaterThan(0);
    expect(typeof res.body.hasCyrillic).toBe('boolean');
  });

  it('TH-04 · М1 · замена начертания пересчитывает кириллицу семейства, включая старые записи', async () => {
    if (skip()) return;
    const cookie = await loginViaOtp();
    await grantPlan(db.db, 'AUTHOR');
    const send = (key: keyof typeof coverageFonts) => request(t.http()).post(`/${API_PREFIX}/fonts`).set('Cookie', cookie).set('X-Blokum-CSRF', '1')
      .field('license', 'OWN_WORK').attach('file', Buffer.from(coverageFonts[key], 'base64'), { filename: `${key}.woff2`, contentType: 'application/octet-stream' }).expect(201);
    const list = () => request(t.http()).get(`/${API_PREFIX}/fonts`).set('Cookie', cookie).expect(200);

    const original = (await send('regularCyr')).body as { id: string };
    expect(original).toMatchObject({ hasCyrillic: true });
    const originalLatin = (await send('regularLat')).body as { id: string; styles: Record<string, { mediaId: string }> };
    expect(originalLatin).toMatchObject({ id: original.id, hasCyrillic: false });
    expect(Object.keys(originalLatin.styles)).toEqual(['400']);
    expect((await list()).body).toMatchObject([{ id: original.id, hasCyrillic: false }]);

    const bold = (await send('boldCyr')).body as { styles: Record<string, { mediaId: string }> };
    expect(bold).toMatchObject({ id: original.id, hasCyrillic: true });
    // Emulate rows written before per-style glyph coverage; the source files are real WOFF2.
    const legacy = Object.fromEntries(Object.entries(bold.styles).map(([key, style]) => [key, { mediaId: style.mediaId }]));
    await db.db.update(schema.fonts).set({ styles: legacy }).where(eq(schema.fonts.id, original.id));

    const stillCyrillic = (await send('regularLat')).body as { styles: Record<string, { mediaId: string }> };
    expect(stillCyrillic).toMatchObject({ id: original.id, hasCyrillic: true });
    expect(stillCyrillic.styles['700']).toEqual({ mediaId: legacy['700']!.mediaId });
    const [persisted] = await db.db.select().from(schema.fonts).where(eq(schema.fonts.id, original.id));
    expect(persisted?.styles['700']?.hasCyrillic).toBe(true);

    const allLatin = (await send('boldLat')).body as { styles: Record<string, { mediaId: string }> };
    expect(allLatin).toMatchObject({ id: original.id, hasCyrillic: false });
    expect(allLatin.styles['400']).toEqual(stillCyrillic.styles['400']);
    expect((await list()).body).toMatchObject([{ id: original.id, hasCyrillic: false }]);
  });

  it('TH-04 · М-6 · шрифт — тоже загрузка: выключатель загрузок его останавливает, а место хранилища тарифа он занимает', async () => {
    if (skipNoFont()) return;
    const cookie = await loginViaOtp();
    await grantPlan(db.db, 'AUTHOR');
    const me = (await request(t.http()).get(`/${API_PREFIX}/auth/account`).set('Cookie', cookie).expect(200)).body as { id: string };
    const buf = await readFile(geistPath!);
    const send = () => request(t.http()).post(`/${API_PREFIX}/fonts`).set('Cookie', cookie).set('X-Blokum-CSRF', '1').field('license', 'OFL').attach('file', buf, { filename: 'Geist-Regular.ttf', contentType: 'application/octet-stream' });
    const flags = t.app.get(FeatureFlagsService);
    await flags.set('UPLOADS_ENABLED', false, 'Проверка шрифтов', me.id);
    try {
      expect((await send()).status).toBe(503);
    } finally {
      await flags.set('UPLOADS_ENABLED', true, '', me.id);
    }
    // The storage is full: the font is refused and nothing of it is kept.
    await db.db.insert(schema.media).values({ id: createId(), ownerId: me.id, kind: 'IMAGE', status: 'READY', mime: 'image/webp', bytes: 50 * 1024 * 1024 * 1024, sha256: 'b'.repeat(64), variants: {} });
    const full = await send();
    expect(full.status).toBe(402);
    expect(full.body.error.code).toBe('QUOTA_EXCEEDED');
    const fonts = await db.db.select().from(schema.media).where(and(eq(schema.media.ownerId, me.id), eq(schema.media.kind, 'FONT_SOURCE')));
    expect(fonts).toEqual([]);
  });

  it('TH-04 · GET /fonts — возвращает список шрифтов', async () => {
    if (skipNoFont()) return;
    const cookie = await loginViaOtp();
    await grantPlan(db.db, 'AUTHOR');
    const buf = await readFile(geistPath!);
    // Загружаем шрифт
    await request(t.http())
      .post(`/${API_PREFIX}/fonts`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .field('license', 'OFL')
      .attach('file', buf, { filename: 'Geist-Regular.ttf', contentType: 'application/octet-stream' })
      .expect(201);
    const list = await request(t.http())
      .get(`/${API_PREFIX}/fonts`)
      .set('Cookie', cookie)
      .expect(200);
    expect(Array.isArray(list.body)).toBe(true);
    expect(list.body.length).toBeGreaterThan(0);
    const font = list.body[0] as { id: string; family: string; styles: Record<string, unknown>; hasCyrillic: boolean; createdAt: string };
    expect(font.id).toBeTruthy();
    expect(font.family).toBeTruthy();
    expect(font.createdAt).toBeTruthy();
  });

  it('D-11 · переименование шрифта меняет отображаемое имя и сохраняет исходное семейство', async () => {
    if (skip()) return;
    const cookie = await loginViaOtp();
    const user = await request(t.http()).get(`/${API_PREFIX}/auth/me`).set('Cookie', cookie).expect(200);
    const [font] = await db.db.insert(schema.fonts).values({ ownerId: user.body.id as string, family: 'Test Font', styles: {}, hasCyrillic: false }).returning();
    const rename = (session: string) => request(t.http()).patch(`/${API_PREFIX}/fonts/${font!.id}`).set('Cookie', session)
      .set('X-Blokum-CSRF', '1').send({ name: 'Мой шрифт' });
    await rename(await loginViaOtp()).expect(404);
    const result = await rename(cookie).expect(200);
    expect(result.body).toMatchObject({ family: 'Test Font', displayName: 'Мой шрифт' });
  });

  it('TH-04 · DELETE /fonts/:id — удаляет шрифт', async () => {
    if (skipNoFont()) return;
    const cookie = await loginViaOtp();
    await grantPlan(db.db, 'AUTHOR');
    const buf = await readFile(geistPath!);
    const created = await request(t.http())
      .post(`/${API_PREFIX}/fonts`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .field('license', 'OFL')
      .attach('file', buf, { filename: 'Geist-Regular.ttf', contentType: 'application/octet-stream' })
      .expect(201);
    const fontId = (created.body as { id: string }).id;
    await request(t.http())
      .delete(`/${API_PREFIX}/fonts/${fontId}`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .expect(204);
    const list = await request(t.http())
      .get(`/${API_PREFIX}/fonts`)
      .set('Cookie', cookie)
      .expect(200);
    expect((list.body as Array<{ id: string }>).find((f) => f.id === fontId)).toBeUndefined();
    // Повторное удаление — 404
    await request(t.http())
      .delete(`/${API_PREFIX}/fonts/${fontId}`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .expect(404);
  });

  it('TH-04 · удаление шрифта освобождает его файлы и место в квоте; повторная загрузка начертания не держит старый файл (ревью P11.7-2, М-7)', async () => {
    if (skipNoFont()) return;
    const cookie = await loginViaOtp();
    await grantPlan(db.db, 'AUTHOR');
    const me = (await request(t.http()).get(`/${API_PREFIX}/auth/account`).set('Cookie', cookie).expect(200)).body as { id: string };
    // The same sum the quota check uses (fonts.service upload, media.service insertWithinQuota).
    const used = async () => Number((await db.db.select({ total: sum(schema.media.bytes) }).from(schema.media).where(and(eq(schema.media.ownerId, me.id), isNull(schema.media.deletedAt))))[0]?.total ?? 0);
    const buf = await readFile(geistPath!);
    const send = () => request(t.http()).post(`/${API_PREFIX}/fonts`).set('Cookie', cookie).set('X-Blokum-CSRF', '1').field('license', 'OFL').attach('file', buf, { filename: 'Geist-Regular.ttf', contentType: 'application/octet-stream' }).expect(201);
    const before = await used();
    const first = (await send()).body as { id: string; styles: Record<string, { mediaId: string }> };
    const firstMedia = Object.values(first.styles)[0]!.mediaId;
    const [m1] = await db.db.select({ bytes: schema.media.bytes }).from(schema.media).where(eq(schema.media.id, firstMedia));
    expect(await used()).toBe(before + m1!.bytes);
    // The same style again: the font keeps one file for it, and the replaced one stops taking room.
    const again = (await send()).body as { id: string; styles: Record<string, { mediaId: string }> };
    expect(again.id).toBe(first.id);
    const secondMedia = Object.values(again.styles)[0]!.mediaId;
    expect(secondMedia).not.toBe(firstMedia);
    expect(await used()).toBe(before + m1!.bytes);
    expect(existsSync(path.join(mediaDir, me.id, firstMedia))).toBe(false);
    expect(existsSync(path.join(mediaDir, me.id, secondMedia))).toBe(true);

    await request(t.http()).delete(`/${API_PREFIX}/fonts/${first.id}`).set('Cookie', cookie).set('X-Blokum-CSRF', '1').expect(204);
    expect(await used()).toBe(before);
    expect(existsSync(path.join(mediaDir, me.id, secondMedia))).toBe(false);
    const [gone] = await db.db.select({ deletedAt: schema.media.deletedAt }).from(schema.media).where(eq(schema.media.id, secondMedia));
    expect(gone!.deletedAt).toBeTruthy();
  });

  it('TS-26 · POST /fonts — конвертирует в WOFF2 и сохраняет как медиафайл', async () => {
    if (skipNoFont()) return;
    const cookie = await loginViaOtp();
    await grantPlan(db.db, 'AUTHOR');
    const buf = await readFile(geistPath!);
    const res = await request(t.http())
      .post(`/${API_PREFIX}/fonts`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .field('license', 'OFL')
      .attach('file', buf, { filename: 'Geist-Regular.ttf', contentType: 'application/octet-stream' })
      .expect(201);
    // Проверяем, что стили содержат mediaId
    const font = res.body as { id: string; styles: Record<string, { mediaId: string }> };
    expect(Object.keys(font.styles).length).toBeGreaterThan(0);
    const [firstStyle] = Object.values(font.styles);
    expect(firstStyle?.mediaId).toBeTruthy();
    // Проверяем, что медиафайл создан как FONT_SOURCE/READY в БД
    if (db) {
      const { schema: dbSchema } = await import('@blokum/db');
      const { eq } = await import('drizzle-orm');
      const mediaId = firstStyle!.mediaId;
      const [mediaRow] = await db.db
        .select({ kind: dbSchema.media.kind, status: dbSchema.media.status, mime: dbSchema.media.mime })
        .from(dbSchema.media)
        .where(eq(dbSchema.media.id, mediaId));
      expect(mediaRow?.kind).toBe('FONT_SOURCE');
      expect(mediaRow?.status).toBe('READY');
      expect(mediaRow?.mime).toBe('font/woff2');
    }
  });
});
