import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Worker } from 'bullmq';
import type { RedisOptions } from 'bullmq';
import type { Db } from '@blokum/db';
import { schema } from '@blokum/db';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import type { Alerts, Logger } from '@blokum/observability';
import { dominantColors, PALETTE_MAX, REPORT_SLA_HOURS } from '@blokum/schema';
import { scanFile, isClamAvailable } from './clamav.js';
import { apngToAnimatedWebp, heicToJpeg, isHeifConvertAvailable, processImage } from './images.js';
import { cleanDotLottie, cleanLottie, LottieError, reencodeEmbedded } from './lottie.js';
import { MEDIA_QUEUE_NAME, MEDIA_PROCESS_JOB, type MediaJobData } from './jobs.js';
import { computePhash, phashDistance, PHASH_MAX_DISTANCE } from './phash.js';
import { classifyNsfw, isNsfwModelAvailable } from './nsfw.js';
import { DEFAULT_MAX_VIDEO_HEIGHT, isFfmpegAvailable, assertVideoLength, processAudio, processGif, processVideo, VideoTooLongError } from './video.js';

/** TS-20, TS-21 · ADR-133 · a tool the processing cannot go without is missing; the job is retried by the queue. */
export class ScannerUnavailableError extends Error {
  constructor(public readonly tool: 'ClamAV' | 'ffmpeg' | 'heif-convert') {
    super(`${tool} недоступен`);
  }
}

/** In production the antivirus and ffmpeg are required (`MEDIA_REQUIRE_SCANNERS=0` turns it off — tests, the developer's machine). */
export function scannersRequired(): boolean {
  return process.env.MEDIA_REQUIRE_SCANNERS !== undefined ? process.env.MEDIA_REQUIRE_SCANNERS !== '0' : process.env.NODE_ENV === 'production';
}

export interface MediaProcessorOptions {
  /** Review P11.7-3, В-4 · a job that failed after all its tries is told to the administrator. */
  alerts?: Alerts;
  connection: RedisOptions;
  mediaDir: string;
  quarantineDir: string;
  db: Db;
  logger: Logger;
}

/** P4.2: Start the BullMQ worker that processes uploaded media files. */
export function startMediaProcessor(opts: MediaProcessorOptions): Worker {
  const worker = new Worker<MediaJobData>(
    MEDIA_QUEUE_NAME,
    async (job) => {
      if (job.name !== MEDIA_PROCESS_JOB) return;
      await processJob(job.data, opts);
    },
    { connection: opts.connection, prefix: 'bk', concurrency: 4 },
  );

  worker.on('failed', (job, err) => {
    opts.logger.error({ err, jobId: job?.id }, 'Задача media упала');
    // Several failures in a row are one alert (the key is the same; Alerts sends it at most once in ten minutes).
    if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) {
      void opts.alerts?.raise('queue-media-failed', 'Сбой обработки файлов', `Задача ${String(job.id)} не обработана: ${err.message.slice(0, 200)}. Файлы участников и создателей могут не появиться.`, 'critical').catch(() => undefined);
    }
  });

  return worker;
}

export async function processJob(data: MediaJobData, opts: MediaProcessorOptions): Promise<void> {
  const { mediaId, ownerId, filePath, kind } = data;
  const { db, logger, mediaDir, quarantineDir } = opts;

  // Mark as PROCESSING.
  await db.update(schema.media).set({ status: 'PROCESSING' }).where(eq(schema.media.id, mediaId));

  try {
    // TS-21: ClamAV scan.
    const clamReady = await isClamAvailable();
    if (clamReady) {
      const scan = await scanFile(filePath);
      if (scan.isVirus) {
        // Move to quarantine.
        const { rename, mkdir } = await import('node:fs/promises');
        await mkdir(quarantineDir, { recursive: true });
        const dest = path.join(quarantineDir, path.basename(filePath));
        await rename(filePath, dest);
        await db.update(schema.media).set({ status: 'BLOCKED', moderation: { virus: scan.virusName ?? 'unknown' } }).where(eq(schema.media.id, mediaId));
        // TS-21 · «флаг аккаунта»: a case in the moderation queue about the account that uploaded it (P1, by the usual term of the queue).
        await db.insert(schema.reports).values({
          mediaId,
          category: 'MALWARE',
          text: `Антивирус нашёл вредоносный файл (${scan.virusName ?? 'без названия'}). Аккаунт, который его загрузил: ${ownerId}. Файл в карантине; проверьте другие загрузки аккаунта.`,
          reporterIpHash: 'auto:clamav',
          priority: 'P1',
          slaDueAt: new Date(Date.now() + REPORT_SLA_HOURS.P1 * 3_600_000),
        });
        logger.warn({ mediaId, virusName: scan.virusName }, 'TS-21 · медиафайл заблокирован (вирус)');
        return;
      }
    } else if (scannersRequired()) {
      // TS-21 · ADR-133: no file is served before the antivirus has seen it — the job is tried again later, the file stays PROCESSING.
      throw new ScannerUnavailableError('ClamAV');
    } else {
      logger.warn({ mediaId }, 'ClamAV недоступен — скан пропущен (TS-21; только вне рабочей среды)');
    }

    let variants: Record<string, unknown> = {};
    let width: number | null = null;
    let height: number | null = null;
    let durationMs: number | null = null;
    let mime = data.mime;
    let phash: string | null = null;
    let palette: string[] | null = null;
    const moderation: Record<string, unknown> = {};

    if (kind === 'IMAGE') {
      // TS-20: re-encode (strips payload) + EXIF removal + variants.
      const destDir = path.join(mediaDir, ownerId);
      // B-07 · an animated PNG becomes an animated WebP first (sharp alone would keep only its first frame).
      let source = filePath;
      if (data.mime === 'image/apng') {
        if (await isFfmpegAvailable()) {
          source = `${filePath}_apng.webp`;
          await apngToAnimatedWebp(filePath, source);
        } else if (scannersRequired()) {
          throw new ScannerUnavailableError('ffmpeg');
        } else {
          logger.warn({ mediaId }, 'ffmpeg недоступен — у APNG останется только первый кадр (B-07)');
        }
      }
      // B-02 · a HEIC/HEIF photo becomes a JPEG first: sharp has no HEVC decoder (AVIF it reads by itself).
      if (data.mime === 'image/heic' || data.mime === 'image/heif') {
        if (await isHeifConvertAvailable()) {
          source = `${filePath}_heic.jpg`;
          await heicToJpeg(filePath, source);
        } else if (scannersRequired()) {
          throw new ScannerUnavailableError('heif-convert');
        } else {
          logger.warn({ mediaId }, 'heif-convert недоступен — фото HEIC без перевода в JPEG, обработка может не пройти (B-02)');
        }
      }
      const result = await processImage(source, destDir, mediaId);
      if (source !== filePath) {
        const { unlink } = await import('node:fs/promises');
        await unlink(source).catch(() => undefined);
      }
      width = result.meta.width;
      height = result.meta.height;
      mime = result.meta.mime;
      variants = result.variants as unknown as Record<string, unknown>;
      // Replace original with re-encoded version (HEIC→JPEG or WebP).
      if (result.variants.original !== filePath) {
        const { unlink } = await import('node:fs/promises');
        try { await unlink(filePath); } catch { /* already gone */ }
      }

      const processedPath = result.variants.original;

      // TH-02: извлекаем палитру доминирующих цветов из изображения.
      try {
        const pixels = await sharp(processedPath)
          .resize(64, 64, { fit: 'inside' })
          .removeAlpha()
          .raw()
          .toBuffer();
        palette = dominantColors(pixels, PALETTE_MAX);
      } catch (e) {
        logger.warn({ mediaId, err: e }, 'TH-02 · палитра не извлечена');
      }

      // TS-23: compute pHash of the re-encoded image.
      try {
        phash = await computePhash(processedPath);
      } catch (e) {
        logger.warn({ mediaId, err: e }, 'TS-23 · pHash вычислить не удалось');
      }

      // TS-23: check against stop-list of blocked hashes.
      if (phash) {
        const stopList = await db.select({ phash: schema.mediaBlockedHashes.phash }).from(schema.mediaBlockedHashes);
        const hit = stopList.find((row) => phashDistance(phash!, row.phash) <= PHASH_MAX_DISTANCE);
        if (hit) {
          await db.update(schema.media)
            .set({ status: 'BLOCKED', phash, moderation: { blockedByStopList: true, matchedHash: hit.phash } })
            .where(eq(schema.media.id, mediaId));
          logger.warn({ mediaId, matchedHash: hit.phash }, 'TS-23 · медиафайл заблокирован (стоп-лист pHash)');
          return;
        }
      }

      // TS-22: NSFW classification.
      if (isNsfwModelAvailable()) {
        const nsfw = await classifyNsfw(processedPath);
        if (nsfw) {
          moderation.nsfw = { score: nsfw.score, topClass: nsfw.topClass, verdict: nsfw.verdict, scores: nsfw.scores };
          if (nsfw.verdict === 'block') {
            await db.update(schema.media)
              .set({ status: 'BLOCKED', phash: phash ?? undefined, moderation })
              .where(eq(schema.media.id, mediaId));
            logger.warn({ mediaId, nsfwScore: nsfw.score, topClass: nsfw.topClass }, 'TS-22 · медиафайл заблокирован (NSFW выше порога)');
            return;
          }
          if (nsfw.verdict === 'flag') {
            moderation.flaggedForReview = true;
            logger.info({ mediaId, nsfwScore: nsfw.score }, 'TS-22 · медиафайл помечен для проверки (NSFW средний порог)');
          }
        }
      } else {
        logger.warn({ mediaId }, `NSFW-модель недоступна — классификация пропущена (TS-22); путь: ${process.env.NSFW_MODEL_PATH ?? '~/blokum/models/nsfw.onnx'}`);
      }
    }

    if (kind === 'GIF') {
      // TS-20 · B-03: GIF → MP4 (faststart, yuv420p) + WebM + постер.
      if (await isFfmpegAvailable()) {
        const result = await processGif(filePath, mediaId);
        width = result.width;
        height = result.height;
        durationMs = result.durationMs;
        mime = 'video/mp4';
        variants = result.variants;
        logger.info({ mediaId }, 'TS-20 · GIF → MP4/WebM конвертирован');
      } else {
        if (scannersRequired()) throw new ScannerUnavailableError('ffmpeg');
        logger.warn({ mediaId }, 'ffmpeg недоступен — GIF-конвертация пропущена (TS-20)');
      }
    }

    if (kind === 'VIDEO') {
      // TS-20: перекодирование видео в H.264 MP4 (720p; 1080p на «Про», ADR-035).
      if (await isFfmpegAvailable()) {
        // Длину проверяем до перекодирования: слишком длинное видео не тратит время процессора.
        if (data.maxVideoSeconds !== undefined) {
          await assertVideoLength(filePath, data.maxVideoSeconds);
        }
        const result = await processVideo(filePath, mediaId, data.maxVideoHeight ?? DEFAULT_MAX_VIDEO_HEIGHT);
        width = result.width;
        height = result.height;
        durationMs = result.durationMs;
        mime = result.mime ?? 'video/mp4';
        variants = result.variants;
        logger.info({ mediaId, maxHeight: data.maxVideoHeight ?? DEFAULT_MAX_VIDEO_HEIGHT, alpha: result.alpha ?? false }, result.alpha ? 'B-07 · VIDEO с прозрачностью → VP9 WebM' : 'TS-20 · VIDEO → H.264 MP4 перекодирован');
      } else {
        if (scannersRequired()) throw new ScannerUnavailableError('ffmpeg');
        logger.warn({ mediaId }, 'ffmpeg недоступен — VIDEO-перекодирование пропущено (TS-20)');
      }
    }

    if (kind === 'AUDIO') {
      // TS-20: аудио → AAC (оригинал заменяется) + Opus; теги и обложка выброшены.
      if (await isFfmpegAvailable()) {
        const result = await processAudio(filePath, mediaId);
        durationMs = result.durationMs;
        mime = 'audio/mp4';
        variants = result.variants;
        logger.info({ mediaId }, 'TS-20 · AUDIO → AAC/Opus перекодирован');
      } else {
        if (scannersRequired()) throw new ScannerUnavailableError('ffmpeg');
        logger.warn({ mediaId }, 'ffmpeg недоступен — AUDIO-перекодирование пропущено (TS-20)');
      }
    }

    if (kind === 'LOTTIE' && data.mime === 'application/json') {
      // TS-25: clean expressions + validate; embedded pictures are written anew (ADR-133).
      const { readFile } = await import('node:fs/promises');
      const raw = await readFile(filePath, 'utf8');
      const cleaned = cleanLottie(JSON.parse(raw) as Record<string, unknown>);
      await reencodeEmbedded(cleaned);
      await writeFile(filePath, JSON.stringify(cleaned));
    }

    if (kind === 'LOTTIE' && data.mime === 'application/zip') {
      // TS-25 · ADR-133: a .lottie archive is rebuilt from the allowed parts only.
      const { readFile } = await import('node:fs/promises');
      await writeFile(filePath, await cleanDotLottie(await readFile(filePath)));
    }

    await db.update(schema.media).set({
      status: 'READY',
      width: width ?? undefined,
      height: height ?? undefined,
      durationMs: durationMs ?? undefined,
      mime,
      phash: phash ?? undefined,
      palette: palette ?? undefined,
      moderation,
      variants,
    }).where(eq(schema.media.id, mediaId));

    logger.info({ mediaId, kind }, 'Медиафайл обработан → READY');
  } catch (err) {
    // The tools are missing for a while (the antivirus reloads its databases, ffmpeg is being updated): the job is retried, the file waits.
    if (err instanceof ScannerUnavailableError) {
      logger.warn({ mediaId, tool: err.tool }, 'Нет обязательного инструмента обработки — задача будет повторена, файл не отдаётся');
      throw err;
    }
    const isLottieErr = err instanceof LottieError;
    const tooLong = err instanceof VideoTooLongError;
    await db.update(schema.media).set({ status: 'REJECTED', ...(tooLong ? { moderation: { rejected: 'VIDEO_TOO_LONG', maxSeconds: err.maxSeconds } } : {}) }).where(eq(schema.media.id, mediaId));
    if (tooLong) {
      logger.warn({ mediaId, maxSeconds: err.maxSeconds, durationMs: err.durationMs }, 'TS-20 · видео длиннее лимита тарифа → REJECTED');
    } else if (isLottieErr) {
      logger.warn({ mediaId, err }, 'Lottie отклонён (TS-25)');
    } else {
      logger.error({ mediaId, err }, 'Ошибка обработки медиафайла → REJECTED');
    }
  }
}
