import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { rename } from 'node:fs/promises';

const exec = promisify(execFile);

/** Проверяет, доступен ли системный ffmpeg. */
export async function isFfmpegAvailable(): Promise<boolean> {
  try {
    await exec('ffmpeg', ['-version'], { timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

export interface VideoResult {
  durationMs: number;
  width: number;
  height: number;
  /** Пути к дополнительным вариантам (poster, webm и т. д.) */
  variants: Record<string, string>;
  /** Тип итогового файла: по умолчанию MP4; прозрачное видео остаётся WebM (B-07). */
  mime?: string;
  /** Есть прозрачный слой (B-07). */
  alpha?: boolean;
}

/** TS-22 · one frame every this many seconds is checked, and no more than this many frames. */
export const FRAME_EVERY_SECONDS = 2;
export const MAX_FRAMES = 30;

/**
 * TS-22 (review P11.7-2, В-3) · the frames of a video or a GIF for the classifier: one every 2 s, at most 30, 320 px wide JPEGs in
 * `outDir`. A GIF shorter than 2 s gives its first frame. Returns the paths in order.
 */
export async function extractFrames(filePath: string, outDir: string): Promise<string[]> {
  const { mkdir, readdir } = await import('node:fs/promises');
  await mkdir(outDir, { recursive: true });
  await exec('ffmpeg', [
    '-v', 'error',
    '-i', filePath,
    // Round up so sub-second GIFs produce a frame. MJPEG requires full-range YUV on recent FFmpeg.
    '-vf', `fps=1/${FRAME_EVERY_SECONDS}:round=up,scale=320:-2:out_range=full,format=yuvj420p`,
    '-frames:v', String(MAX_FRAMES),
    '-q:v', '4',
    '-y', path.join(outDir, 'kadr_%02d.jpg'),
  ], { timeout: 120_000 });
  return (await readdir(outDir)).filter((n) => n.startsWith('kadr_')).sort().map((n) => path.join(outDir, n));
}

async function probeVideo(filePath: string): Promise<{ width: number; height: number; durationMs: number }> {
  const { stdout } = await exec('ffprobe', [
    '-v', 'quiet', '-print_format', 'json', '-show_streams', filePath,
  ]);
  const info = JSON.parse(stdout) as {
    streams: Array<{ codec_type: string; width?: number; height?: number; duration?: string }>;
  };
  const v = info.streams.find((s) => s.codec_type === 'video');
  return {
    width: v?.width ?? 0,
    height: v?.height ?? 0,
    durationMs: Math.round(parseFloat(v?.duration ?? '0') * 1000),
  };
}

/**
 * TS-20 · B-03: Конвертирует GIF → MP4 (заменяет оригинальный файл) + постер, опционально WebM.
 * Оригинальный GIF-файл атомарно заменяется MP4-версией (вредоносная нагрузка не выживает).
 */
export async function processGif(filePath: string, mediaId: string): Promise<VideoResult> {
  const dir = path.dirname(filePath);
  const tmpMp4 = path.join(dir, `${mediaId}_tmp_mp4`);
  const posterPath = path.join(dir, `${mediaId}_poster.jpg`);
  const webmPath = path.join(dir, `${mediaId}.webm`);

  // GIF → MP4 (H.264, faststart, yuv420p с выравниванием размеров до чётных значений)
  await exec('ffmpeg', [
    '-i', filePath,
    '-movflags', 'faststart',
    '-pix_fmt', 'yuv420p',
    '-b:v', '0',
    '-vf', 'scale=max(2\\,trunc(iw/2)*2):max(2\\,trunc(ih/2)*2)',
    // Временный файл без расширения: контейнер задаётся явно, иначе ffmpeg не выберет формат и файл будет отклонён.
    '-f', 'mp4',
    '-y', tmpMp4,
  ]);

  // Первый кадр как постер
  await exec('ffmpeg', [
    '-i', filePath,
    '-vframes', '1',
    '-q:v', '3',
    '-y', posterPath,
  ]);

  // WebM (VP9) — пропускаем, если libvpx-vp9 недоступен
  let hasWebm = false;
  try {
    await exec('ffmpeg', [
      '-i', filePath,
      '-c:v', 'libvpx-vp9',
      '-b:v', '0',
      '-crf', '33',
      '-y', webmPath,
    ]);
    hasWebm = true;
  } catch {
    // libvpx-vp9 недоступен
  }

  // Атомарно заменяем GIF на MP4
  await rename(tmpMp4, filePath);

  const info = await probeVideo(filePath);
  const variants: Record<string, string> = { poster: posterPath };
  if (hasWebm) variants['webm'] = webmPath;

  return { ...info, variants };
}

/** Потолок высоты видео по умолчанию (все тарифы, кроме «Про»). */
export const DEFAULT_MAX_VIDEO_HEIGHT = 720;

/**
 * TS-20: Перекодирует видео в H.264 MP4 не выше `maxHeight` (720 по умолчанию, 1080 на «Про», ADR-035) — заменяет оригинальный
 * файл — и делает постер. Видео меньшего размера не увеличивается.
 */
/**
 * B-07 · whether the video has a transparent layer: a VP8/VP9 WebM keeps it in a side stream marked `alpha_mode=1`, other formats in
 * a pixel format with alpha (`yuva…`, `rgba`…). Returns the codec so the alpha can be decoded (the built-in decoders drop it).
 */
export async function probeAlpha(filePath: string): Promise<{ alpha: boolean; codec: string }> {
  const { stdout } = await exec('ffprobe', ['-v', 'quiet', '-print_format', 'json', '-show_streams', '-select_streams', 'v:0', filePath]);
  const s = (JSON.parse(stdout) as { streams: Array<{ codec_name?: string; pix_fmt?: string; tags?: Record<string, string> }> }).streams[0];
  const tags = Object.fromEntries(Object.entries(s?.tags ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  const alpha = tags['alpha_mode'] === '1' || /^(yuva|rgba|bgra|argb|abgr|gbrap|ya)/.test(s?.pix_fmt ?? '');
  return { alpha, codec: s?.codec_name ?? '' };
}

/**
 * B-07 · a video with transparency (a sticker) stays transparent: VP9 WebM with alpha (yuva420p) not higher than `cap`, Opus sound,
 * and a PNG poster that keeps the transparency. MP4 (H.264) has no alpha, so this file is not turned into MP4.
 */
async function processAlphaVideo(filePath: string, mediaId: string, cap: number, codec: string): Promise<VideoResult> {
  const dir = path.dirname(filePath);
  const tmp = path.join(dir, `${mediaId}_tmp_alpha`);
  const posterPath = path.join(dir, `${mediaId}_poster.png`);
  // The libvpx decoders read the alpha side stream; ffmpeg's own VP8/VP9 decoders ignore it.
  const decoder = codec === 'vp8' ? ['-c:v', 'libvpx'] : codec === 'vp9' ? ['-c:v', 'libvpx-vp9'] : [];
  await exec('ffmpeg', [
    ...decoder, '-i', filePath,
    '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '33', '-row-mt', '1', '-deadline', 'good', '-cpu-used', '4',
    '-vf', `scale=-2:max(2\\,min(${cap}\\,trunc(ih/2)*2))`,
    '-c:a', 'libopus', '-f', 'webm', '-y', tmp,
  ]);
  await exec('ffmpeg', [...decoder, '-i', filePath, '-frames:v', '1', '-y', posterPath]);
  await rename(tmp, filePath);
  const info = await probeVideo(filePath);
  return { ...info, variants: { poster: posterPath }, mime: 'video/webm', alpha: true };
}

export async function processVideo(filePath: string, mediaId: string, maxHeight: number = DEFAULT_MAX_VIDEO_HEIGHT): Promise<VideoResult> {
  const cap = Math.max(2, Math.floor(maxHeight / 2) * 2);
  const { alpha, codec } = await probeAlpha(filePath);
  if (alpha) return processAlphaVideo(filePath, mediaId, cap, codec);
  const dir = path.dirname(filePath);
  const tmp720p = path.join(dir, `${mediaId}_tmp_720p`);
  const posterPath = path.join(dir, `${mediaId}_poster.jpg`);

  // Транскодирование не выше cap (масштаб по высоте, без растяжения, чётные размеры)
  await exec('ffmpeg', [
    '-i', filePath,
    '-c:v', 'libx264',
    '-preset', 'medium',
    '-crf', '23',
    '-vf', `scale=-2:max(2\\,min(${cap}\\,trunc(ih/2)*2))`,
    '-c:a', 'aac',
    '-movflags', 'faststart',
    '-f', 'mp4',
    '-y', tmp720p,
  ]);

  // Первый кадр как постер
  await exec('ffmpeg', [
    '-i', filePath,
    '-vframes', '1',
    '-q:v', '3',
    '-y', posterPath,
  ]);

  // Атомарно заменяем оригинал перекодированным файлом
  await rename(tmp720p, filePath);

  const info = await probeVideo(filePath);
  return { ...info, variants: { poster: posterPath } };
}

/** Длина видео в миллисекундах по данным контейнера (до перекодирования). */
export async function probeDurationMs(filePath: string): Promise<number> {
  return probeAudioMs(filePath);
}

/** Видео длиннее, чем разрешает тариф автора (TS-20, таблица тарифов «Видео — макс.»). */
export class VideoTooLongError extends Error {
  constructor(public readonly durationMs: number, public readonly maxSeconds: number) {
    super(`Видео ${Math.ceil(durationMs / 1000)} с длиннее допустимых ${maxSeconds} с`);
  }
}

/** Бросает VideoTooLongError, если видео длиннее `maxSeconds` (полсекунды запаса на округление контейнера). */
export async function assertVideoLength(filePath: string, maxSeconds: number): Promise<void> {
  const length = await probeDurationMs(filePath);
  if (length > maxSeconds * 1000 + 500) throw new VideoTooLongError(length, maxSeconds);
}

export interface AudioResult {
  durationMs: number;
  /** Пути к дополнительным вариантам (opus). */
  variants: Record<string, string>;
}

async function probeAudioMs(filePath: string): Promise<number> {
  const { stdout } = await exec('ffprobe', ['-v', 'quiet', '-print_format', 'json', '-show_format', filePath]);
  const info = JSON.parse(stdout) as { format?: { duration?: string } };
  return Math.round(parseFloat(info.format?.duration ?? '0') * 1000);
}

/**
 * TS-20 · аудио → AAC (контейнер MP4, играет везде) вместо оригинала + вариант Opus (для браузеров, где он экономнее).
 * Метаданные (теги, обложка) выбрасываются: `-vn -map_metadata -1`. Оригинал атомарно заменяется AAC-файлом.
 */
export async function processAudio(filePath: string, mediaId: string): Promise<AudioResult> {
  const dir = path.dirname(filePath);
  const tmpAac = path.join(dir, `${mediaId}_tmp_aac`);
  const opusPath = path.join(dir, `${mediaId}.opus.ogg`);

  await exec('ffmpeg', ['-i', filePath, '-vn', '-map_metadata', '-1', '-c:a', 'aac', '-b:a', '128k', '-movflags', 'faststart', '-f', 'mp4', '-y', tmpAac]);

  // Opus есть не в каждой сборке ffmpeg: без него остаётся один AAC.
  let hasOpus = false;
  try {
    await exec('ffmpeg', ['-i', filePath, '-vn', '-map_metadata', '-1', '-c:a', 'libopus', '-b:a', '96k', '-f', 'ogg', '-y', opusPath]);
    hasOpus = true;
  } catch {
    // libopus недоступен
  }

  await rename(tmpAac, filePath);
  const durationMs = await probeAudioMs(filePath);
  return { durationMs, variants: hasOpus ? { opus: opusPath } : {} };
}
