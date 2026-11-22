import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';

const exec = promisify(execFile);

/**
 * B-07 · APNG: sharp reads only the first frame of an animated PNG, so ffmpeg turns it into an animated WebP first (every frame,
 * transparency, the same timing, endless loop); the WebP then goes the usual way of a picture.
 */
export async function apngToAnimatedWebp(srcPath: string, destPath: string): Promise<void> {
  await exec('ffmpeg', ['-v', 'error', '-f', 'apng', '-i', srcPath, '-c:v', 'libwebp_anim', '-lossless', '0', '-quality', '82', '-pix_fmt', 'yuva420p', '-loop', '0', '-an', '-y', '-f', 'webp', destPath]);
}

/** B-02 · whether `heif-convert` (libheif with the HEVC decoder libde265) is installed: sharp's own build cannot decode HEVC. */
export async function isHeifConvertAvailable(): Promise<boolean> {
  try {
    await exec('heif-convert', ['--version'], { timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

/**
 * B-02 · a HEIC/HEIF photo (iPhone: HEVC in tiles) becomes a JPEG with the rotation applied; the JPEG then goes the usual way of a
 * picture (WebP, variants, no EXIF). Only the primary image is taken.
 */
export async function heicToJpeg(srcPath: string, destPath: string): Promise<void> {
  await exec('heif-convert', ['-q', '92', srcPath, destPath], { timeout: 60_000 });
}

export interface ImageVariants {
  '480w': string;
  '960w'?: string;
  '1920w'?: string;
  original: string;
}

export interface ImageMeta {
  width: number;
  height: number;
  mime: string;
}

const VARIANT_WIDTHS = [480, 960, 1920] as const;

/**
 * TS-20: Process an image file:
 * 1. Re-encode to remove any embedded payload (malicious data doesn't survive re-encoding).
 * 2. Strip all EXIF metadata (incl. GPS).
 * 3. Convert HEIC/HEIF to JPEG.
 * Returns metadata and paths to variants.
 */
export async function processImage(
  srcPath: string,
  destDir: string,
  mediaId: string,
): Promise<{ meta: ImageMeta; variants: ImageVariants }> {
  await mkdir(destDir, { recursive: true });

  const meta = await sharp(srcPath, { failOn: 'none' }).metadata();
  // B-07 · an animated WebP keeps every frame (sharp otherwise re-encodes only the first); its frames carry no EXIF turn.
  const animated = meta.format === 'webp' && (meta.pages ?? 1) > 1;
  const open = () => sharp(srcPath, { failOn: 'none', ...(animated ? { animated: true } : {}) });
  const input = open();

  const isHeic = meta.format === 'heif';
  // Re-encode: re-encode to WebP (lossy) to strip any embedded payload + EXIF.
  // HEIC → JPEG for broader compatibility.
  // Do NOT call withMetadata() — sharp strips all EXIF by default (TS-20).
  const pipeline = isHeic
    ? input.rotate().jpeg({ quality: 85 })
    : animated
      ? input.webp({ quality: 82, effort: 4 })
      : input.rotate().webp({ quality: 82 });

  // Original re-encoded.
  const ext = isHeic ? 'jpg' : 'webp';
  const origPath = path.join(destDir, `${mediaId}.${ext}`);
  const origMime = isHeic ? 'image/jpeg' : 'image/webp';
  await pipeline.clone().toFile(origPath);

  // Variants: WebP at each breakpoint width (skip if source is smaller).
  const srcWidth = meta.width ?? 0;
  const variantPaths: Partial<ImageVariants> = { original: origPath };
  for (const w of VARIANT_WIDTHS) {
    if (srcWidth > 0 && srcWidth < w) continue;
    const varPath = path.join(destDir, `${mediaId}_${w}w.webp`);
    await (animated ? open() : open().rotate())
      .resize({ width: w, withoutEnlargement: true })
      .webp({ quality: 80 })
      .toFile(varPath);
    (variantPaths as Record<string, string>)[`${w}w`] = varPath;
  }

  return {
    meta: {
      width: meta.width ?? 0,
      // An animated picture reports the height of all frames stacked; one frame is `pageHeight`.
      height: (animated ? meta.pageHeight : undefined) ?? meta.height ?? 0,
      mime: origMime,
    },
    variants: variantPaths as ImageVariants,
  };
}
