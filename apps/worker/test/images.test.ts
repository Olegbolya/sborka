import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { processImage } from '../src/media/images.js';
import { fileURLToPath } from 'node:url';
import { isHeifConvertAvailable } from '../src/media/images.js';
import { isFfmpegAvailable } from '../src/media/video.js';

// Read before the tests are collected: `skipIf` takes the value at once.
const ffmpegOk = await isFfmpegAvailable();
// B-02: heif-convert (libheif with libde265) is on the server (infra/server-setup.sh); without it the HEIC test is skipped.
const heifOk = await isHeifConvertAvailable();

let tmpDir = '';

beforeAll(() => {
  tmpDir = mkdtempSync(path.join(os.tmpdir(), 'imgtest-'));
});

afterAll(() => {
  try { if (tmpDir) rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

async function makeJpeg(w: number, h: number): Promise<Buffer> {
  return sharp({ create: { width: w, height: h, channels: 3, background: { r: 180, g: 100, b: 50 } } })
    .jpeg({ quality: 80 })
    .toBuffer();
}

describe('TS-20 · image processing', () => {
  it('TS-20 · конвертирует JPEG в WebP и удаляет EXIF', async () => {
    const src = path.join(tmpDir, 'test.jpg');
    writeFileSync(src, await makeJpeg(200, 150));
    const destDir = path.join(tmpDir, 'out1');
    const result = await processImage(src, destDir, 'mediatest1');
    expect(result.meta.mime).toBe('image/webp');
    expect(result.meta.width).toBe(200);
    expect(result.meta.height).toBe(150);
    // Verify no EXIF in output.
    const outMeta = await sharp(result.variants.original).metadata();
    expect(outMeta.exif).toBeUndefined();
  });

  it('TS-20 · создаёт варианты 480w, 960w, 1920w для большого изображения', async () => {
    const src = path.join(tmpDir, 'large.jpg');
    writeFileSync(src, await makeJpeg(2000, 1000));
    const destDir = path.join(tmpDir, 'out2');
    const result = await processImage(src, destDir, 'mediatest2');
    expect(result.variants['480w']).toBeDefined();
    expect(result.variants['960w']).toBeDefined();
    expect(result.variants['1920w']).toBeDefined();
    // Verify 480w variant is actually 480px wide.
    const v480meta = await sharp(result.variants['480w']).metadata();
    expect(v480meta.width).toBe(480);
  });

  it('TS-20 · не создаёт вариант 960w для изображения шире 500px', async () => {
    const src = path.join(tmpDir, 'small.jpg');
    writeFileSync(src, await makeJpeg(500, 300));
    const destDir = path.join(tmpDir, 'out3');
    const result = await processImage(src, destDir, 'mediatest3');
    expect(result.variants['480w']).toBeDefined();
    expect(result.variants['960w']).toBeUndefined();
  });
});

describe('B-07 · анимированные картинки', () => {
  const frames = async (file: string) => (await sharp(file, { animated: true }).metadata()).pages ?? 1;

  it.skipIf(!ffmpegOk)('B-07 · анимированный WebP сохраняет все кадры в оригинале и вариантах; высота — одного кадра', async () => {
    const src = path.join(tmpDir, 'anim.webp');
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    await promisify(execFile)('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=600x300:duration=0.6:rate=5', '-c:v', 'libwebp_anim', '-loop', '0', '-y', src]);
    expect(await frames(src)).toBe(3);
    const result = await processImage(src, path.join(tmpDir, 'anim-out'), 'animwebp');
    expect(result.meta).toMatchObject({ mime: 'image/webp', width: 600, height: 300 });
    expect(await frames(result.variants.original)).toBe(3);
    expect(await frames(result.variants['480w'])).toBe(3);
  });

  it.skipIf(!ffmpegOk)('B-07 · APNG становится анимированным WebP с прозрачностью и всеми кадрами', async () => {
    const { apngToAnimatedWebp } = await import('../src/media/images.js');
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const src = path.join(tmpDir, 'anim.png');
    await promisify(execFile)('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=40x30:duration=0.8:rate=5,format=rgba,colorchannelmixer=aa=0.5', '-plays', '0', '-f', 'apng', '-y', src]);
    const webp = path.join(tmpDir, 'anim-from-apng.webp');
    await apngToAnimatedWebp(src, webp);
    const meta = await sharp(webp, { animated: true }).metadata();
    expect(meta).toMatchObject({ format: 'webp', hasAlpha: true });
    expect(meta.pages).toBe(4);
    const result = await processImage(webp, path.join(tmpDir, 'apng-out'), 'apng');
    expect(await frames(result.variants.original)).toBe(4);
  });
});

describe('B-02 · фото HEIC с iPhone', () => {
  it.skipIf(!heifOk)('B-02 · HEIC (HEVC) переводится в JPEG и дальше становится WebP нужного размера без EXIF', async () => {
    const { heicToJpeg } = await import('../src/media/images.js');
    // A real HEIC with an HEVC picture (made by heif-enc with x265): sharp's own build cannot decode it.
    const src = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'photo-64x48.heic');
    const jpg = path.join(tmpDir, 'photo.jpg');
    await heicToJpeg(src, jpg);
    expect((await sharp(jpg).metadata()).format).toBe('jpeg');
    const result = await processImage(jpg, path.join(tmpDir, 'heic-out'), 'heicphoto');
    expect(result.meta).toMatchObject({ mime: 'image/webp', width: 64, height: 48 });
    const out = await sharp(result.variants.original).metadata();
    expect(out.format).toBe('webp');
    expect(out.exif).toBeUndefined();
  });
});
