import { existsSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { schema } from '@blokum/db';
import { createId } from '@blokum/schema';
import { eq } from 'drizzle-orm';
import { API_PREFIX } from '../src/app.js';
import type { IMediaQueue, MediaJobData } from '../src/media/media-jobs.js';
import type { OtpSender } from '../src/auth/otp-sender.js';
import { createTestDb, pgSkipGuard, startTestApp, type TestApp, type TestDb } from './helpers.js';
import { MediaService } from '../src/media/media.service.js';

/** Minimal JPEG header (JFIF) — enough for file-type to detect image/jpeg. */
const JPEG_1PX = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
  0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43,
  0x00, 0x08, 0x06, 0x06, 0x07, 0x06, 0x05, 0x08, 0x07, 0x07, 0x07, 0x09,
  0x09, 0x08, 0x0a, 0x0c, 0x14, 0x0d, 0x0c, 0x0b, 0x0b, 0x0c, 0x19, 0x12,
  0x13, 0x0f, 0x14, 0x1d, 0x1a, 0x1f, 0x1e, 0x1d, 0x1a, 0x1c, 0x1c, 0x20,
  0x24, 0x2e, 0x27, 0x20, 0x22, 0x2c, 0x23, 0x1c, 0x1c, 0x28, 0x37, 0x29,
  0x2c, 0x30, 0x31, 0x34, 0x34, 0x34, 0x1f, 0x27, 0x39, 0x3d, 0x38, 0x32,
  0x3c, 0x2e, 0x33, 0x34, 0x32, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01,
  0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xff, 0xc4, 0x00, 0x1f, 0x00, 0x00,
  0x01, 0x05, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08,
  0x09, 0x0a, 0x0b, 0xff, 0xc4, 0x00, 0xb5, 0x10, 0x00, 0x02, 0x01, 0x03,
  0x03, 0x02, 0x04, 0x03, 0x05, 0x05, 0x04, 0x04, 0x00, 0x00, 0x01, 0x7d,
  0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06,
  0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08,
  0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72,
  0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
  0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xfb, 0xff,
  0xd9,
]);

/** Minimal valid GIF89a. */
const GIF_1PX = Buffer.from(
  '47494638396101000100800000ffffff00000021f90400000000002c00000000010001000002024401003b',
  'hex',
);

/** Valid minimal Lottie JSON. */
const VALID_LOTTIE = Buffer.from(
  JSON.stringify({ v: '5.9.0', ip: 0, op: 60, fr: 25, w: 100, h: 100, layers: [], assets: [] }),
);

/**
 * Minimal MP4 ftyp box (20 bytes) — enough for file-type to detect video/mp4.
 * Structure: size(4) + 'ftyp'(4) + major_brand 'isom'(4) + minor_ver(4) + compat 'isom'(4)
 */
const MP4_MINIMAL = Buffer.from('000000146674797069736f6d0000020069736f6d', 'hex');

/**
 * Minimal RIFF/WAVE file (44 bytes) — enough for file-type to detect audio/wav.
 * PCM, 1 channel, 8000 Hz, 16-bit, 0 data bytes.
 */
const WAV_MINIMAL = Buffer.from(
  '52494646' + // RIFF
  '24000000' + // size 36
  '57415645' + // WAVE
  '666d7420' + // fmt_
  '10000000' + // chunk size 16
  '01000100' + // PCM, 1 channel
  '401f0000' + // 8000 Hz
  '803e0000' + // 16000 byte/s
  '02001000' + // block align 2, 16-bit
  '64617461' + // data
  '00000000',  // data size 0
  'hex',
);

/** HTML disguised as a JPEG upload. */
const HTML_CONTENT = Buffer.from('<!DOCTYPE html><html><body>xss</body></html>');

/** PDF header. */
const PDF_CONTENT = Buffer.from('%PDF-1.4 fake pdf content here');

/** Windows EXE (MZ header) disguised as a JPEG upload. */
const EXE_CONTENT = Buffer.concat([Buffer.from([0x4d, 0x5a, 0x90, 0x00]), Buffer.alloc(60)]);

describe('P4.1, P4.4, B-02–B-07, D-08, TS-01 · Медиатека', () => {
  const pg = pgSkipGuard();
  let t: TestApp;
  let db: TestDb;
  let mediaDir: string;
  const sentCodes: { phone: string; code: string }[] = [];

  const otpSender: OtpSender = {
    sendCode: vi.fn((phone: string, code: string) => {
      sentCodes.push({ phone, code });
      return Promise.resolve();
    }),
  };
  const queued: MediaJobData[] = [];
  const stubQueue: IMediaQueue = { add: (_name, data) => (queued.push(data), Promise.resolve()) };

  beforeAll(async () => {
    try {
      db = await createTestDb();
      mediaDir = mkdtempSync(path.join(os.tmpdir(), 'blokum-media-test-'));
      t = await startTestApp(
        { db: db.db, otpSender, mediaQueue: stubQueue },
        { mediaDir, phoneLogin: true },
      );
    } catch (e) {
      if ((e as { code?: string }).code === 'ECONNREFUSED') pg.skip();
    }
  });

  afterAll(async () => {
    await t?.app.close();
    await db?.drop();
    try { if (mediaDir) rmSync(mediaDir, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  beforeEach(async () => {
    sentCodes.length = 0;
    vi.clearAllMocks();
    if (db) await db.db.delete(schema.otpRequests);
  });

  function skip() { return !t; }

  async function loginViaOtp(phone: string): Promise<string> {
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

  // ── Upload ────────────────────────────────────────────────────────────────

  it('B-02/TS-20 · POST /media — JPEG загружается, статус UPLOADED', async () => {
    if (skip()) return;
    const cookie = await loginViaOtp('+79991250001');
    const res = await request(t.http())
      .post(`/${API_PREFIX}/media`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .attach('file', JPEG_1PX, { filename: 'photo.jpg', contentType: 'image/jpeg' })
      .expect(201);
    expect(res.body.kind).toBe('IMAGE');
    expect(res.body.status).toBe('UPLOADED');
    expect(res.body.id).toBeTruthy();
    expect(res.body.bytes).toBe(JPEG_1PX.length);
  });

  it('B-03 · POST /media — GIF загружается как GIF', async () => {
    if (skip()) return;
    const cookie = await loginViaOtp('+79991250002');
    const res = await request(t.http())
      .post(`/${API_PREFIX}/media`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .attach('file', GIF_1PX, { filename: 'anim.gif', contentType: 'image/gif' })
      .expect(201);
    expect(res.body.kind).toBe('GIF');
  });

  it('B-07 · POST /media — анимированный PNG (APNG) принимается как картинка', async () => {
    if (skip()) return;
    const cookie = await loginViaOtp('+79991259071');
    // A 4×4 two-frame APNG (file-type reads it as image/apng).
    const apng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAACXBIWXMAAAABAAAAAQBPJcTWAAAACGFjVEwAAAACAAAAAPONk3AAAAAaZmNUTAAAAAAAAAAEAAAABAAAAAAAAAAAAAEABQAAXC5E3AAAACRJREFUeJxjYGBg+P8fiEHwP4hkYIAw/0PEsQiAyHqohgYgAQBlEyPd2QAFAQAAABpmY1RMAAAAAQAAAAQAAAABAAAAAAAAAAMAAQAFAADFMgoeAAAAHmZkQVQAAAACeJxj+G/M8N/nP8N/hjP//29m+P8fAE2/CfdUgKwlAAAAAElFTkSuQmCC', 'base64');
    const res = await request(t.http())
      .post(`/${API_PREFIX}/media`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .attach('file', apng, { filename: 'sticker.png', contentType: 'image/png' })
      .expect(201);
    expect(res.body).toMatchObject({ kind: 'IMAGE', mime: 'image/apng' });
  });

  it('B-07/TS-25 · POST /media — корректный Lottie JSON загружается', async () => {
    if (skip()) return;
    const cookie = await loginViaOtp('+79991250003');
    const res = await request(t.http())
      .post(`/${API_PREFIX}/media`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .attach('file', VALID_LOTTIE, { filename: 'anim.json', contentType: 'application/json' })
      .expect(201);
    expect(res.body.kind).toBe('LOTTIE');
  });

  it('TS-01 · POST /media — HTML-файл отклоняется', async () => {
    if (skip()) return;
    const cookie = await loginViaOtp('+79991250004');
    const res = await request(t.http())
      .post(`/${API_PREFIX}/media`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .attach('file', HTML_CONTENT, { filename: 'page.html', contentType: 'text/html' })
      .expect(400);
    expect(res.body.error?.code).toMatch(/FORBIDDEN_TYPE|UNKNOWN_TYPE/);
  });

  it('TS-01 · POST /media — PDF-файл отклоняется', async () => {
    if (skip()) return;
    const cookie = await loginViaOtp('+79991250005');
    const res = await request(t.http())
      .post(`/${API_PREFIX}/media`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .attach('file', PDF_CONTENT, { filename: 'doc.pdf', contentType: 'application/pdf' })
      .expect(400);
    expect(res.body.error?.code).toBe('FORBIDDEN_TYPE');
  });

  it('B-04 · POST /media — MP4-видео загружается, kind=VIDEO', async () => {
    if (skip()) return;
    const cookie = await loginViaOtp('+79991250014');
    const res = await request(t.http())
      .post(`/${API_PREFIX}/media`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .attach('file', MP4_MINIMAL, { filename: 'clip.mp4', contentType: 'video/mp4' })
      .expect(201);
    expect(res.body.kind).toBe('VIDEO');
    expect(res.body.status).toBe('UPLOADED');
  });

  it('TS-20 · ADR-035 · задача обработки видео получает потолок высоты и длины по тарифу автора: 720 p и 60 с у «Старта», 1080 p и 10 мин у «Про»', async () => {
    if (skip()) return;
    const phone = '+79991250016';
    const cookie = await loginViaOtp(phone);
    const upload = () => request(t.http()).post(`/${API_PREFIX}/media`).set('Cookie', cookie).set('X-Blokum-CSRF', '1').attach('file', MP4_MINIMAL, { filename: 'clip.mp4', contentType: 'video/mp4' }).expect(201);
    queued.length = 0;
    await upload();
    expect(queued.at(-1)).toMatchObject({ kind: 'VIDEO', maxVideoHeight: 720, maxVideoSeconds: 60 });
    const [u] = await db.db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.phoneE164, phone));
    await db.db.insert(schema.subscriptions).values({ userId: u!.id, planCode: 'PRO', period: 'MONTH', status: 'ACTIVE', currentPeriodStart: new Date(Date.now() - 86_400_000), currentPeriodEnd: new Date(Date.now() + 29 * 86_400_000) });
    await upload();
    expect(queued.at(-1)).toMatchObject({ kind: 'VIDEO', maxVideoHeight: 1080, maxVideoSeconds: 600 });
  });

  it('B-05 · POST /media — WAV-аудио загружается, kind=AUDIO', async () => {
    if (skip()) return;
    const cookie = await loginViaOtp('+79991250015');
    const res = await request(t.http())
      .post(`/${API_PREFIX}/media`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .attach('file', WAV_MINIMAL, { filename: 'sound.wav', contentType: 'audio/wav' })
      .expect(201);
    expect(res.body.kind).toBe('AUDIO');
    expect(res.body.status).toBe('UPLOADED');
  });

  it('TS-01 · POST /media — SVG с подменённым расширением (.jpg) отклоняется', async () => {
    if (skip()) return;
    const cookie = await loginViaOtp('+79991250006');
    const svgContent = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>');
    const res = await request(t.http())
      .post(`/${API_PREFIX}/media`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .attach('file', svgContent, { filename: 'image.jpg', contentType: 'image/jpeg' })
      .expect(400);
    expect(res.body.error?.code).toMatch(/FORBIDDEN_TYPE|UNKNOWN_TYPE/);
  });

  it('TS-01 · POST /media — EXE с подменённым расширением (.jpg) отклоняется', async () => {
    if (skip()) return;
    const cookie = await loginViaOtp('+79991250016');
    const res = await request(t.http())
      .post(`/${API_PREFIX}/media`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .attach('file', EXE_CONTENT, { filename: 'malware.jpg', contentType: 'image/jpeg' })
      .expect(400);
    expect(res.body.error?.code).toMatch(/FORBIDDEN_TYPE|UNKNOWN_TYPE/);
  });

  it('B-02 · POST /media — превышение лимита 5 МБ для фото → 400 FILE_TOO_LARGE', async () => {
    if (skip()) return;
    const cookie = await loginViaOtp('+79991250007');
    // A real JPEG header + padding over 5 MB.
    const oversized = Buffer.concat([JPEG_1PX, Buffer.alloc(5 * 1024 * 1024 + 1)]);
    const res = await request(t.http())
      .post(`/${API_PREFIX}/media`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .attach('file', oversized, { filename: 'big.jpg', contentType: 'image/jpeg' })
      .expect(400);
    expect(res.body.error?.code).toBe('FILE_TOO_LARGE');
  });

  // ── Chunked upload ────────────────────────────────────────────────────────

  it('P4.1 · POST /media/sessions → PUT chunk → complete → UPLOADED', async () => {
    if (skip()) return;
    const cookie = await loginViaOtp('+79991250008');

    const start = await request(t.http())
      .post(`/${API_PREFIX}/media/sessions`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .send({ totalBytes: JPEG_1PX.length })
      .expect(201);
    const { sessionId } = start.body as { sessionId: string };
    expect(sessionId).toBeTruthy();

    await request(t.http())
      .put(`/${API_PREFIX}/media/sessions/${sessionId}`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .set('Content-Type', 'application/octet-stream')
      .send(JPEG_1PX)
      .expect(200);

    const complete = await request(t.http())
      .post(`/${API_PREFIX}/media/sessions/${sessionId}/complete`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .expect(201);
    expect(complete.body.status).toBe('UPLOADED');
    expect(complete.body.kind).toBe('IMAGE');
  });

  it('P4.1 · ADR-133 · загрузка по частям: размер по тарифу, не больше трёх сразу, лишние байты и недогруз — отказ, брошенная — удаляется через сутки', async () => {
    if (skip()) return;
    const cookie = await loginViaOtp('+79991250018');
    const api = (method: 'post' | 'put', url: string) => request(t.http())[method](`/${API_PREFIX}${url}`).set('Cookie', cookie).set('X-Blokum-CSRF', '1');
    // «Старт»: самый большой файл — видео 30 МБ; больше — сразу отказ, до загрузки.
    const big = await api('post', '/media/sessions').send({ totalBytes: 31 * 1024 * 1024 }).expect(400);
    expect(big.body.error).toMatchObject({ code: 'FILE_TOO_LARGE', message: 'Файл больше допустимого на вашем тарифе: 31 МБ, можно до 30 МБ' });
    // Больше заявленного — отказ, загрузка закрывается.
    const a = ((await api('post', '/media/sessions').send({ totalBytes: 4 }).expect(201)).body as { sessionId: string }).sessionId;
    const over = await api('put', `/media/sessions/${a}`).set('Content-Type', 'application/octet-stream').send(JPEG_1PX).expect(400);
    expect(over.body.error.code).toBe('UPLOAD_TOO_LARGE');
    await api('post', `/media/sessions/${a}/complete`).expect(404);
    // Недогруз — «загружен не полностью».
    const b = ((await api('post', '/media/sessions').send({ totalBytes: JPEG_1PX.length + 10 }).expect(201)).body as { sessionId: string }).sessionId;
    await api('put', `/media/sessions/${b}`).set('Content-Type', 'application/octet-stream').send(JPEG_1PX).expect(200);
    expect((await api('post', `/media/sessions/${b}/complete`).expect(400)).body.error.code).toBe('UPLOAD_INCOMPLETE');
    // Пока b открыта, три одновременных запуска могут занять только два места.
    const starts = await Promise.all(Array.from({ length: 3 }, () => api('post', '/media/sessions').send({ totalBytes: 100 })));
    expect(starts.map(r => r.status).sort()).toEqual([201, 201, 400]);
    expect(starts.find(r => r.status === 400)?.body.error.code).toBe('TOO_MANY_UPLOADS');
    // Через сутки брошенные загрузки удаляются — и места снова хватает.
    const service = t.app.get(MediaService);
    expect(await service.purgeStaleUploads(Date.now() + 25 * 3_600_000)).toBeGreaterThanOrEqual(3);
    await api('post', '/media/sessions').send({ totalBytes: 100 }).expect(201);
  });

  it('P4.1 · уборка удаляет только старую незарегистрированную временную загрузку', async () => {
    if (skip()) return;
    const phone = '+79991250190';
    const cookie = await loginViaOtp(phone);
    const [owner] = await db.db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.phoneE164, phone));
    const api = (method: 'post' | 'put', url: string) => request(t.http())[method](`/${API_PREFIX}${url}`).set('Cookie', cookie).set('X-Blokum-CSRF', '1');
    const active = ((await api('post', '/media/sessions').send({ totalBytes: JPEG_1PX.length }).expect(201)).body as { sessionId: string }).sessionId;
    const dir = path.join(mediaDir, 'tmp', owner!.id);
    const expired = path.join(dir, 'session_expired01');
    const fresh = path.join(dir, 'session_fresh01');
    const unrelated = path.join(dir, 'notes.txt');
    const old = new Date(Date.now() - 25 * 3_600_000);
    for (const file of [expired, `${expired}.json.partial`, fresh, unrelated]) writeFileSync(file, 'fixture');
    for (const file of [expired, `${expired}.json.partial`, unrelated]) utimesSync(file, old, old);
    expect(await t.app.get(MediaService).purgeStaleUploads(Date.now(), owner!.id)).toBe(1);
    expect(existsSync(expired)).toBe(false);
    expect(existsSync(`${expired}.json.partial`)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(unrelated)).toBe(true);
    await api('put', `/media/sessions/${active}`).set('Content-Type', 'application/octet-stream').send(JPEG_1PX).expect(200);
  });

  // ── Media library ─────────────────────────────────────────────────────────

  it('P4.4/D-08 · GET /media → список файлов пользователя', async () => {
    if (skip()) return;
    const cookie = await loginViaOtp('+79991250009');
    await request(t.http())
      .post(`/${API_PREFIX}/media`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .attach('file', JPEG_1PX, { filename: 'a.jpg', contentType: 'image/jpeg' })
      .expect(201);
    const list = await request(t.http())
      .get(`/${API_PREFIX}/media`)
      .set('Cookie', cookie)
      .expect(200);
    expect(Array.isArray(list.body.items)).toBe(true);
    expect(list.body.items.length).toBeGreaterThanOrEqual(1);
  });

  it('D-08 · GET /media не возвращает файлы другого пользователя', async () => {
    if (skip()) return;
    const cookie1 = await loginViaOtp('+79991250010');
    const cookie2 = await loginViaOtp('+79991250011');

    await request(t.http())
      .post(`/${API_PREFIX}/media`)
      .set('Cookie', cookie1)
      .set('X-Blokum-CSRF', '1')
      .attach('file', JPEG_1PX, { filename: 'user1.jpg', contentType: 'image/jpeg' })
      .expect(201);

    const list2 = await request(t.http())
      .get(`/${API_PREFIX}/media`)
      .set('Cookie', cookie2)
      .expect(200);
    expect(list2.body.items).toHaveLength(0);
  });

  it('P4.3 · GET /media/:id/file отдаёт владельцу его файл с типом по сигнатуре и nosniff', async () => {
    if (skip()) return;
    const cookie = await loginViaOtp('+79991250031');
    const up = await request(t.http())
      .post(`/${API_PREFIX}/media`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .attach('file', JPEG_1PX, { filename: 'a.jpg', contentType: 'image/jpeg' })
      .expect(201);
    const res = await request(t.http()).get(`/${API_PREFIX}/media/${up.body.id as string}/file`).set('Cookie', cookie).buffer(true).parse((r, cb) => {
      const parts: Buffer[] = [];
      r.on('data', (c: Buffer) => parts.push(c));
      r.on('end', () => cb(null, Buffer.concat(parts)));
    }).expect(200);
    expect(res.headers['content-type']).toBe('image/jpeg');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.compare(res.body as Buffer, JPEG_1PX)).toBe(0);
  });

  it('P4.3 · GET /media/:id/file отдаёт файл, обработанный воркером (<id>.webp вместо исходного)', async () => {
    if (skip()) return;
    const cookie = await loginViaOtp('+79991250032');
    const up = await request(t.http())
      .post(`/${API_PREFIX}/media`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .attach('file', JPEG_1PX, { filename: 'a.jpg', contentType: 'image/jpeg' })
      .expect(201);
    const id = up.body.id as string;
    const [row] = await db.db.select().from(schema.media).where(eq(schema.media.id, id));
    const ownerDir = path.join(mediaDir, row!.ownerId!);
    // Воркер: пишет <id>.webp, удаляет исходный файл, запоминает путь в variants.original.
    rmSync(path.join(ownerDir, id), { force: true });
    const processed = path.join(ownerDir, `${id}.webp`);
    writeFileSync(processed, JPEG_1PX);
    await db.db
      .update(schema.media)
      .set({ status: 'READY', variants: { original: processed } })
      .where(eq(schema.media.id, id));
    const res = await request(t.http()).get(`/${API_PREFIX}/media/${id}/file`).set('Cookie', cookie).buffer(true).parse((r, cb) => {
      const parts: Buffer[] = [];
      r.on('data', (c: Buffer) => parts.push(c));
      r.on('end', () => cb(null, Buffer.concat(parts)));
    }).expect(200);
    expect(Buffer.compare(res.body as Buffer, JPEG_1PX)).toBe(0);
  });

  it('P4.3 · GET /media/:id/file: чужой файл, удалённый и несуществующий — 404; без входа — 401', async () => {
    if (skip()) return;
    const owner = await loginViaOtp('+79991250032');
    const other = await loginViaOtp('+79991250033');
    const up = await request(t.http())
      .post(`/${API_PREFIX}/media`)
      .set('Cookie', owner)
      .set('X-Blokum-CSRF', '1')
      .attach('file', JPEG_1PX, { filename: 'a.jpg', contentType: 'image/jpeg' })
      .expect(201);
    const id = up.body.id as string;
    await request(t.http()).get(`/${API_PREFIX}/media/${id}/file`).set('Cookie', other).expect(404);
    await request(t.http()).get(`/${API_PREFIX}/media/net-takogo/file`).set('Cookie', owner).expect(404);
    await request(t.http()).get(`/${API_PREFIX}/media/${id}/file`).expect(401);
    await request(t.http()).delete(`/${API_PREFIX}/media/${id}`).set('Cookie', owner).set('X-Blokum-CSRF', '1').expect(200);
    await request(t.http()).get(`/${API_PREFIX}/media/${id}/file`).set('Cookie', owner).expect(404);
  });

  it('P4.3 · GET /media/:id/file: файл заблокированной проверкой не отдаётся', async () => {
    if (skip()) return;
    const cookie = await loginViaOtp('+79991250034');
    const up = await request(t.http())
      .post(`/${API_PREFIX}/media`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .attach('file', JPEG_1PX, { filename: 'a.jpg', contentType: 'image/jpeg' })
      .expect(201);
    const id = up.body.id as string;
    await db.db.update(schema.media).set({ status: 'BLOCKED' }).where(eq(schema.media.id, id));
    await request(t.http()).get(`/${API_PREFIX}/media/${id}/file`).set('Cookie', cookie).expect(404);
  });

  it('D-08 · удержание защищает файл от физического удаления', async () => {
    if (skip()) return;
    const cookie = await loginViaOtp('+79991250188');
    const up = await request(t.http()).post(`/${API_PREFIX}/media`).set('Cookie', cookie).set('X-Blokum-CSRF', '1')
      .attach('file', JPEG_1PX, { filename: 'hold.jpg', contentType: 'image/jpeg' }).expect(201);
    const id = up.body.id as string;
    const [row] = await db.db.update(schema.media).set({ legalHold: true }).where(eq(schema.media.id, id)).returning();
    await request(t.http()).delete(`/${API_PREFIX}/media/${id}?confirm=true`).set('Cookie', cookie).set('X-Blokum-CSRF', '1').expect(200);
    expect(existsSync(path.join(mediaDir, row!.ownerId!, id))).toBe(true);
    const [kept] = await db.db.select().from(schema.media).where(eq(schema.media.id, id));
    expect(kept?.deletedAt).toBeInstanceOf(Date);
  });

  it('D-08 · DELETE /media/:id — удаляет файл без использования', async () => {
    if (skip()) return;
    const cookie = await loginViaOtp('+79991250012');
    const up = await request(t.http())
      .post(`/${API_PREFIX}/media`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .attach('file', JPEG_1PX, { filename: 'del.jpg', contentType: 'image/jpeg' })
      .expect(201);
    const mediaId = (up.body as { id: string }).id;

    const del = await request(t.http())
      .delete(`/${API_PREFIX}/media/${mediaId}`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .expect(200);
    expect(del.body.deleted).toBe(true);

    const list = await request(t.http())
      .get(`/${API_PREFIX}/media`)
      .set('Cookie', cookie)
      .expect(200);
    expect((list.body.items as Array<{ id: string }>).find((i) => i.id === mediaId)).toBeUndefined();
  });

  it('D-08 · DELETE без ?confirm=true → usages возвращаются (тема использует файл)', async () => {
    if (skip()) return;
    const cookie = await loginViaOtp('+79991250013');
    const up = await request(t.http())
      .post(`/${API_PREFIX}/media`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .attach('file', JPEG_1PX, { filename: 'cover.jpg', contentType: 'image/jpeg' })
      .expect(201);
    const mediaId = (up.body as { id: string }).id;

    const [mediaRow] = await db.db
      .select({ ownerId: schema.media.ownerId })
      .from(schema.media)
      .where(eq(schema.media.id, mediaId));
    const ownerId = mediaRow!.ownerId!;

    await db.db.insert(schema.themes).values({
      id: `theme-${mediaId.slice(0, 8)}`,
      ownerId,
      name: 'Тема с обложкой',
      tokens: {},
      coverMediaId: mediaId,
      isSystem: false,
    });

    const res = await request(t.http())
      .delete(`/${API_PREFIX}/media/${mediaId}`)
      .set('Cookie', cookie)
      .set('X-Blokum-CSRF', '1')
      .expect(200);
    expect(res.body.deleted).toBe(false);
    expect(Array.isArray(res.body.usages)).toBe(true);
    expect(res.body.usages.length).toBeGreaterThanOrEqual(1);
    expect((res.body.usages[0] as { kind: string }).kind).toBe('theme');
  });

  it('D-08 · ADR-133 · файл в документе сборки (черновик) — тоже использование: без подтверждения не удаляется, с ним — удаляется', async () => {
    if (skip()) return;
    const cookie = await loginViaOtp('+79991250019');
    const up = await request(t.http()).post(`/${API_PREFIX}/media`).set('Cookie', cookie).set('X-Blokum-CSRF', '1').attach('file', JPEG_1PX, { filename: 'foto.jpg', contentType: 'image/jpeg' }).expect(201);
    const mediaId = (up.body as { id: string }).id;
    const created = (await request(t.http()).post(`/${API_PREFIX}/projects`).set('Cookie', cookie).set('X-Blokum-CSRF', '1').send({ title: 'Открытка с фото' }).expect(200)).body as { id: string; document: { screens: Array<{ blocks: unknown[] }> }; draftVersionNumber: number };
    const { createBlock } = await import('@blokum/schema');
    created.document.screens[0]!.blocks.push(createBlock('image', { props: { media: { source: 'media', id: mediaId } } } as never));
    await request(t.http()).put(`/${API_PREFIX}/projects/${created.id}/draft`).set('Cookie', cookie).set('X-Blokum-CSRF', '1').set('If-Match', String(created.draftVersionNumber)).send({ document: created.document }).expect(200);
    const asked = (await request(t.http()).delete(`/${API_PREFIX}/media/${mediaId}`).set('Cookie', cookie).set('X-Blokum-CSRF', '1').expect(200)).body as { deleted: boolean; usages: Array<{ kind: string; id: string; name: string }> };
    expect(asked.deleted).toBe(false);
    expect(asked.usages).toEqual([{ kind: 'project', id: created.id, name: 'Открытка с фото' }]);
    expect(((await request(t.http()).delete(`/${API_PREFIX}/media/${mediaId}?confirm=true`).set('Cookie', cookie).set('X-Blokum-CSRF', '1').expect(200)).body as { deleted: boolean }).deleted).toBe(true);
  });

  it('B-02 · М-2 · список файлов: неверное число и вид в адресе — понятный отказ 400, а не ошибка сервера', async () => {
    if (skip()) return;
    const cookie = await loginViaOtp('+79991259072');
    const bad = await request(t.http()).get(`/${API_PREFIX}/media?limit=abc`).set('Cookie', cookie).expect(400);
    expect(bad.body.error.code).toBe('BAD_LIMIT');
    expect((await request(t.http()).get(`/${API_PREFIX}/media?limit=0`).set('Cookie', cookie).expect(400)).body.error.code).toBe('BAD_LIMIT');
    expect((await request(t.http()).get(`/${API_PREFIX}/media?kind=foo`).set('Cookie', cookie).expect(400)).body.error.code).toBe('BAD_KIND');
    await request(t.http()).get(`/${API_PREFIX}/media?kind=IMAGE&limit=5`).set('Cookie', cookie).expect(200);
  });

  it('B-02 · М-3 · две загрузки в один момент у границы хранилища: проходит одна, вторая получает отказ, файл не остаётся', async () => {
    if (skip()) return;
    const phone = '+79991259073';
    const cookie = await loginViaOtp(phone);
    const [u] = await db.db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.phoneE164, phone));
    // Free plan: 200 МБ. What is left fits one small picture, not two.
    await db.db.insert(schema.media).values({ id: createId(), ownerId: u!.id, kind: 'IMAGE', status: 'READY', mime: 'image/webp', bytes: 200 * 1024 * 1024 - Math.floor(JPEG_1PX.length * 1.5), sha256: 'a'.repeat(64), variants: {} });
    const send = () => request(t.http()).post(`/${API_PREFIX}/media`).set('Cookie', cookie).set('X-Blokum-CSRF', '1').attach('file', JPEG_1PX, { filename: 'a.jpg', contentType: 'image/jpeg' });
    const [a, b] = await Promise.all([send(), send()]);
    expect([a.status, b.status].sort()).toEqual([201, 402]);
    const rows = await db.db.select().from(schema.media).where(eq(schema.media.ownerId, u!.id));
    expect(rows).toHaveLength(2);
    const files = existsSync(path.join(mediaDir, u!.id)) ? readdirSync(path.join(mediaDir, u!.id)) : [];
    expect(files.filter((f) => rows.every((r) => r.id !== f))).toEqual([]);
  });
});
