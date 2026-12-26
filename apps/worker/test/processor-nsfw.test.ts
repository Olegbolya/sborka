import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { createDb, runMigrations, schema, type Db } from '@blokum/db';
import type { Alerts, Logger } from '@blokum/observability';

/*
 * TS-22, TS-23 (review P11.7-2, В-3) · a video and a GIF are checked by their frames, like a picture; what the classifier finds goes to the
 * moderation queue (category B4); without the model in production the administrator is told. The classifier is replaced: the model file
 * is not in the repository (ADR-103), the frames and ffmpeg are real.
 */
const clam = vi.hoisted(() => ({ available: true }));
vi.mock('../src/media/clamav.js', () => ({
  isClamAvailable: () => Promise.resolve(clam.available),
  scanFile: () => Promise.resolve({ isVirus: false }),
}));
const model = vi.hoisted(() => ({ available: true, verdicts: [] as Array<'pass' | 'flag' | 'block'>, seen: [] as string[] }));
vi.mock('../src/media/nsfw.js', () => ({
  isNsfwModelAvailable: () => model.available,
  classifyNsfw: (picture: string) => {
    model.seen.push(picture);
    const verdict = model.verdicts.shift() ?? 'pass';
    const score = verdict === 'block' ? 0.93 : verdict === 'flag' ? 0.6 : 0.05;
    return Promise.resolve({ score, topClass: verdict === 'pass' ? 'normal' : 'nsfw', verdict, scores: { normal: 1 - score, nsfw: score } });
  },
}));

const { processJob, worstVerdict } = await import('../src/media/processor.js');
const { extractFrames, MAX_FRAMES } = await import('../src/media/video.js');

const BASE = process.env.DATABASE_URL ?? 'postgresql://blokum:blokum@127.0.0.1:5432/blokum_test';
const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined } as unknown as Logger;
const ffmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe('TS-22, TS-23 · видео и GIF проверяются по кадрам (ревью P11.7-2, В-3)', () => {
  let db: Db;
  let close: () => Promise<void>;
  let name = '';
  let dir = '';
  let ownerId = '';
  let skip = false;

  beforeAll(async () => {
    try {
      name = `blokum_wn_${Date.now()}`;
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
      dir = mkdtempSync(path.join(os.tmpdir(), 'bk-nsfw-'));
    } catch (e) {
      if ((e as { code?: string; cause?: { code?: string } }).code === 'ECONNREFUSED' || (e as { cause?: { code?: string } }).cause?.code === 'ECONNREFUSED') skip = true;
      else throw e;
    }
  });
  afterEach(() => {
    clam.available = true;
    model.available = true;
    model.verdicts = [];
    model.seen = [];
    delete process.env.MEDIA_REQUIRE_SCANNERS;
  });
  afterAll(async () => {
    if (skip) return;
    try {
      await close?.();
      if (!name) return;
      if (!/^blokum_wn_\d{13}$/.test(name)) throw new Error('Expected a generated worker test database name');
      const admin = createDb(BASE, { max: 1, applicationName: 'blokum-worker-test-admin' });
      try {
        // Wait for test connections (including background database activity) to exit.
        // Never signal or forcibly terminate PostgreSQL processes in test teardown.
        for (let attempt = 0; ; attempt++) {
          try {
            await admin.db.execute(sql.raw(`DROP DATABASE IF EXISTS "${name}"`));
            break;
          } catch (error) {
            const pg = error as { code?: string; cause?: { code?: string } } | null;
            if (attempt >= 20 || (pg?.cause?.code ?? pg?.code) !== '55006') throw error;
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
        }
      } finally {
        await admin.close();
      }
    } finally {
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  /** A real file made by ffmpeg: a test picture of `seconds` length, as a video (MP4) or a GIF. */
  const upload = async (id: string, kind: 'VIDEO' | 'GIF', seconds: number) => {
    const folder = path.join(dir, 'media', ownerId);
    mkdirSync(folder, { recursive: true });
    const filePath = path.join(folder, id);
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `testsrc=size=96x64:rate=5:duration=${seconds}`, ...(kind === 'VIDEO' ? ['-pix_fmt', 'yuv420p', '-f', 'mp4'] : ['-f', 'gif']), '-y', filePath]);
    await db.insert(schema.media).values({ id, ownerId, kind, status: 'UPLOADED', mime: kind === 'VIDEO' ? 'video/mp4' : 'image/gif', bytes: 100, sha256: id.padEnd(64, '0'), variants: {} });
    return { filePath, job: { mediaId: id, ownerId, filePath, mime: kind === 'VIDEO' ? 'video/mp4' : 'image/gif', kind } };
  };
  const alerts = () => {
    const raised: string[] = [];
    return { raised, alerts: { raise: (key: string) => (raised.push(key), Promise.resolve()) } as unknown as Alerts };
  };
  const opts = (a?: Alerts) => ({ db, logger: quiet, mediaDir: path.join(dir, 'media'), quarantineDir: path.join(dir, 'quarantine'), connection: {} as never, ...(a ? { alerts: a } : {}) });
  const row = async (id: string) => (await db.select().from(schema.media).where(eq(schema.media.id, id)))[0]!;
  const casesOf = (id: string) => db.select().from(schema.reports).where(eq(schema.reports.mediaId, id));

  it('TS-22 · кадры: один в 2 секунды, не больше 30; короткий GIF даёт хотя бы первый кадр', async (ctx) => {
    if (!ffmpeg) return ctx.skip();
    const folder = mkdtempSync(path.join(os.tmpdir(), 'bk-kadry-'));
    try {
      const make = (seconds: number, ext: string) => {
        const f = path.join(folder, `${seconds}.${ext}`);
        execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `testsrc=size=64x48:rate=2:duration=${seconds}`, '-y', f]);
        return f;
      };
      expect(await extractFrames(make(10, 'mp4'), path.join(folder, 'a'))).toHaveLength(5);
      expect(await extractFrames(make(80, 'mp4'), path.join(folder, 'b'))).toHaveLength(MAX_FRAMES);
      expect(await extractFrames(make(1, 'gif'), path.join(folder, 'c'))).toHaveLength(1);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('TS-22 · худший кадр решает: блок важнее пометки, пометка важнее «чисто»', () => {
    const r = (verdict: 'pass' | 'flag' | 'block', score: number) => ({ verdict, score, topClass: 'x', scores: {} });
    expect(worstVerdict([r('pass', 0.1), r('flag', 0.55), r('flag', 0.7), null])).toMatchObject({ verdict: 'flag', score: 0.7 });
    expect(worstVerdict([r('flag', 0.8), r('block', 0.86)])?.verdict).toBe('block');
    expect(worstVerdict([null])).toBeNull();
  });

  it('TS-22 · видео с откровенным кадром: файл заблокирован, в очереди модерации — случай B4 (P1) с аккаунтом загрузившего; кадры убраны', async (ctx) => {
    if (skip || !ffmpeg) return ctx.skip();
    const { filePath, job } = await upload('video_s_kadrom', 'VIDEO', 8);
    model.verdicts = ['pass', 'block'];
    await processJob(job, opts());
    const media = await row('video_s_kadrom');
    expect(media.status).toBe('BLOCKED');
    expect(media.moderation).toMatchObject({ nsfw: { verdict: 'block', frames: 4 } });
    // Второй кадр решил — третий и четвёртый уже не проверялись.
    expect(model.seen).toHaveLength(2);
    expect(await casesOf('video_s_kadrom')).toEqual([expect.objectContaining({ category: 'B4', priority: 'P1', status: 'NEW', reporterIpHash: 'auto:nsfw' })]);
    expect((await casesOf('video_s_kadrom'))[0]!.text).toContain(ownerId);
    expect(readdirSync(path.dirname(filePath)).some((n) => n.includes('_kadry'))).toBe(false);
  });

  it('TS-22, TS-23 · GIF со средней оценкой: файл доступен, случай B4 (P2) на ручную проверку; у GIF есть pHash', async (ctx) => {
    if (skip || !ffmpeg) return ctx.skip();
    const { job } = await upload('gif_somnitelnyj', 'GIF', 3);
    model.verdicts = ['flag'];
    await processJob(job, opts());
    const media = await row('gif_somnitelnyj');
    expect(media.status).toBe('READY');
    expect(media.moderation).toMatchObject({ flaggedForReview: true, nsfw: { verdict: 'flag' } });
    expect(media.phash).toMatch(/^[0-9a-f]{16}$/);
    expect(await casesOf('gif_somnitelnyj')).toEqual([expect.objectContaining({ category: 'B4', priority: 'P2' })]);
  });

  it('TS-23 · GIF из стоп-базы запрещённых хэшей блокируется сразу, без классификатора', async (ctx) => {
    if (skip || !ffmpeg) return ctx.skip();
    const first = await upload('gif_original', 'GIF', 2);
    await processJob(first.job, opts());
    const hash = (await row('gif_original')).phash!;
    await db.insert(schema.mediaBlockedHashes).values({ phash: hash } as never);
    model.seen = [];
    const again = await upload('gif_povtor', 'GIF', 2);
    await processJob(again.job, opts());
    expect(await row('gif_povtor')).toMatchObject({ status: 'BLOCKED', moderation: { blockedByStopList: true } });
    expect(model.seen).toHaveLength(0);
  });

  it('TS-22 · в рабочей среде без модели администратор получает тревогу, файл всё равно обрабатывается', async (ctx) => {
    if (skip || !ffmpeg) return ctx.skip();
    const { job } = await upload('video_bez_modeli', 'VIDEO', 2);
    model.available = false;
    process.env.MEDIA_REQUIRE_SCANNERS = '1';
    const a = alerts();
    await processJob(job, opts(a.alerts));
    expect((await row('video_bez_modeli')).status).toBe('READY');
    expect(a.raised).toEqual(['nsfw-model-missing']);
    expect(await casesOf('video_bez_modeli')).toEqual([]);
  });
});
