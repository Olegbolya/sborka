import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { Queue, QueueEvents } from 'bullmq';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { createDb, runMigrations, schema, type Db } from '@blokum/db';
import type { Logger } from '@blokum/observability';
import { MEDIA_PROCESS_JOB, MEDIA_QUEUE_NAME, type MediaJobData } from '../src/media/jobs.js';

/*
 * TS-20, TS-21 · ADR-133 · the pipeline of one uploaded file: UPLOADED → PROCESSING → READY; a virus → quarantine, BLOCKED and a case
 * about the account; no antivirus in production → the job is retried and the file is not served.
 */
const clam = vi.hoisted(() => ({ available: true, virus: null as string | null }));
vi.mock('../src/media/clamav.js', () => ({
  isClamAvailable: () => Promise.resolve(clam.available),
  scanFile: () => Promise.resolve(clam.virus ? { isVirus: true, virusName: clam.virus } : { isVirus: false }),
}));

const { processJob, ScannerUnavailableError, startMediaProcessor } = await import('../src/media/processor.js');

const BASE = process.env.DATABASE_URL ?? 'postgresql://blokum:blokum@127.0.0.1:5432/blokum_test';
const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined } as unknown as Logger;

describe('TS-20, TS-21 · конвейер обработки загруженного файла', () => {
  let db: Db;
  let close: () => Promise<void>;
  let name = '';
  let dir = '';
  let ownerId = '';
  let skip = false;

  beforeAll(async () => {
    try {
      name = `blokum_w_${Date.now()}`;
      const admin = createDb(BASE, { max: 1, applicationName: 'blokum-worker-test-admin' });
      await admin.db.execute(sql.raw(`CREATE DATABASE "${name}"`));
      await admin.close();
      const url = new URL(BASE);
      url.pathname = `/${name}`;
      const handle = createDb(url.toString(), { max: 2, applicationName: 'blokum-worker-test' });
      db = handle.db;
      close = handle.close;
      await runMigrations(db);
      const [u] = await db.insert(schema.users).values({ displayName: 'Загрузчик' }).returning({ id: schema.users.id });
      ownerId = u!.id;
      dir = mkdtempSync(path.join(os.tmpdir(), 'bk-proc-'));
    } catch (e) {
      if ((e as { code?: string; cause?: { code?: string } }).code === 'ECONNREFUSED' || (e as { cause?: { code?: string } }).cause?.code === 'ECONNREFUSED') skip = true;
      else throw e;
    }
  });
  afterEach(() => {
    clam.available = true;
    clam.virus = null;
    delete process.env.MEDIA_REQUIRE_SCANNERS;
  });
  afterAll(async () => {
    if (skip) return;
    await close();
    const admin = createDb(BASE, { max: 1, applicationName: 'blokum-worker-test-admin' });
    await admin.db.execute(sql.raw(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`));
    await admin.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const upload = async (id: string): Promise<{ filePath: string }> => {
    mkdirSync(path.join(dir, 'media', ownerId), { recursive: true });
    const filePath = path.join(dir, 'media', ownerId, id);
    writeFileSync(filePath, await sharp({ create: { width: 8, height: 6, channels: 3, background: '#336699' } }).png().toBuffer());
    await db.insert(schema.media).values({ id, ownerId, kind: 'IMAGE', status: 'UPLOADED', mime: 'image/png', bytes: 100, sha256: id.padEnd(64, '0'), variants: {} });
    return { filePath };
  };
  const opts = () => ({ db, logger: quiet, mediaDir: path.join(dir, 'media'), quarantineDir: path.join(dir, 'quarantine'), connection: {} as never });
  const statusOf = async (id: string) => (await db.select({ status: schema.media.status }).from(schema.media).where(eq(schema.media.id, id)))[0]!.status;

  it('TS-20 · TS-21 · чистая картинка проходит антивирус и обработку и становится READY', async (ctx) => {
    if (skip) return ctx.skip();
    const { filePath } = await upload('chistaya_kartinka');
    await processJob({ mediaId: 'chistaya_kartinka', ownerId, filePath, mime: 'image/png', kind: 'IMAGE' }, opts());
    expect(await statusOf('chistaya_kartinka')).toBe('READY');
  });

  it('P2.3 · перекодирование отложенной задачи оставляет файл в физическом каталоге после объединения', async (ctx) => {
    if (skip) return ctx.skip();
    const mediaId = 'peredannaya_kartinka';
    const { filePath } = await upload(mediaId);
    const [recipient] = await db.insert(schema.users).values({ displayName: 'Получатель' }).returning({ id: schema.users.id });
    await db.update(schema.media).set({ ownerId: recipient!.id, storagePrefix: ownerId }).where(eq(schema.media.id, mediaId));
    // Queue owner metadata and the physical file are independently supplied by ingestion.
    await processJob({ mediaId, ownerId: recipient!.id, filePath, mime: 'image/png', kind: 'IMAGE' }, opts());
    const [item] = await db.select().from(schema.media).where(eq(schema.media.id, mediaId));
    expect(item).toMatchObject({ ownerId: recipient!.id, storagePrefix: ownerId, status: 'READY' });
    expect(path.dirname(item!.variants.original as string)).toBe(path.dirname(filePath));
    expect(existsSync(item!.variants.original as string)).toBe(true);
  });

  it('P2.3 · BullMQ обрабатывает задачу старого владельца в сохранённом каталоге', async (ctx) => {
    const testRedis = process.env.REDIS_URL;
    if (!process.env.CI && (!testRedis || skip)) return ctx.skip();
    if (skip || testRedis !== 'redis://127.0.0.1:6379/3') {
      throw new Error('Для теста нужна изолированная локальная PostgreSQL и Redis из CI');
    }
    const mediaId = 'queued_before_merge';
    const { filePath } = await upload(mediaId);
    const [recipient] = await db.insert(schema.users).values({ displayName: 'Новый владелец' }).returning({ id: schema.users.id });
    const connection = { host: '127.0.0.1', port: 6379, db: 3, connectTimeout: 2000, maxRetriesPerRequest: null, retryStrategy: () => null };
    const prefix = `bk-test-${randomUUID()}`;
    const queue = new Queue<MediaJobData>(MEDIA_QUEUE_NAME, { connection, prefix });
    const events = new QueueEvents(MEDIA_QUEUE_NAME, { connection, prefix });
    let worker: ReturnType<typeof startMediaProcessor> | undefined;
    let finished = false;
    try {
      await events.waitUntilReady();
      const job = await queue.add(MEDIA_PROCESS_JOB, { mediaId, ownerId, filePath, mime: 'image/png', kind: 'IMAGE' });
      await db.update(schema.media).set({ ownerId: recipient!.id, storagePrefix: ownerId }).where(eq(schema.media.id, mediaId));
      worker = startMediaProcessor({ ...opts(), connection, queuePrefix: prefix });
      await job.waitUntilFinished(events, 5000);
      finished = true;

      const [item] = await db.select().from(schema.media).where(eq(schema.media.id, mediaId));
      expect(item).toMatchObject({ ownerId: recipient!.id, storagePrefix: ownerId, status: 'READY' });
      const processed = item!.variants.original as string;
      expect(path.dirname(processed)).toBe(path.dirname(filePath));
      expect((await sharp(processed).metadata()).format).toBe('webp');
      expect(existsSync(path.join(dir, 'media', recipient!.id))).toBe(false);
    } finally {
      try {
        await worker?.close(!finished);
        await queue.obliterate();
      } finally {
        await Promise.all([events.close(), queue.close()]);
      }
    }
  }, 15_000);

  it('TS-21 · вирус: файл в карантине, статус BLOCKED, в очереди модерации — случай с аккаунтом загрузившего', async (ctx) => {
    if (skip) return ctx.skip();
    const { filePath } = await upload('zarazhennyj_fajl');
    clam.virus = 'Eicar-Signature';
    await processJob({ mediaId: 'zarazhennyj_fajl', ownerId, filePath, mime: 'image/png', kind: 'IMAGE' }, opts());
    expect(await statusOf('zarazhennyj_fajl')).toBe('BLOCKED');
    expect(existsSync(filePath)).toBe(false);
    expect(existsSync(path.join(dir, 'quarantine', 'zarazhennyj_fajl'))).toBe(true);
    const [report] = await db.select().from(schema.reports).where(eq(schema.reports.mediaId, 'zarazhennyj_fajl'));
    expect(report).toMatchObject({ category: 'MALWARE', priority: 'P1', status: 'NEW' });
    expect(report!.text).toContain(ownerId);
    expect(report!.text).toContain('Eicar-Signature');
  });

  it('TS-21 · ADR-133 · в рабочей среде без антивируса файл не становится READY: задача падает для повтора, файл ждёт', async (ctx) => {
    if (skip) return ctx.skip();
    const { filePath } = await upload('bez_antivirusa');
    clam.available = false;
    process.env.MEDIA_REQUIRE_SCANNERS = '1';
    await expect(processJob({ mediaId: 'bez_antivirusa', ownerId, filePath, mime: 'image/png', kind: 'IMAGE' }, opts())).rejects.toBeInstanceOf(ScannerUnavailableError);
    expect(await statusOf('bez_antivirusa')).toBe('PROCESSING');
    // The antivirus is back: the retry makes it READY.
    clam.available = true;
    await processJob({ mediaId: 'bez_antivirusa', ownerId, filePath, mime: 'image/png', kind: 'IMAGE' }, opts());
    expect(await statusOf('bez_antivirusa')).toBe('READY');
  });
});
