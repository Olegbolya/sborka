/** TS-25: Clean a Lottie JSON — remove expressions, external URLs, validate schema/size. */

const MAX_LAYERS = 300;

export class LottieError extends Error {
  constructor(public readonly code: 'LOTTIE_INVALID' | 'LOTTIE_TOO_MANY_LAYERS', message: string) {
    super(message);
  }
}

/** Parse, validate and clean a Lottie JSON buffer. Returns cleaned JSON string. */
export function cleanLottie(raw: unknown): Record<string, unknown> {
  const obj = (typeof raw === 'string' ? (JSON.parse(raw) as Record<string, unknown>) : raw) as Record<string, unknown>;

  if (typeof obj['v'] !== 'string' || !Array.isArray(obj['layers'])) {
    throw new LottieError('LOTTIE_INVALID', 'Файл не является корректной анимацией Lottie');
  }

  // М-4 · the layers of precompositions (`assets[].layers`) are layers too: they count towards the limit.
  const nested = Array.isArray(obj['assets']) ? (obj['assets'] as Array<Record<string, unknown>>).reduce((n, a) => n + (Array.isArray(a?.['layers']) ? (a['layers'] as unknown[]).length : 0), 0) : 0;
  const total = (obj['layers'] as unknown[]).length + nested;
  if (total > MAX_LAYERS) {
    throw new LottieError('LOTTIE_TOO_MANY_LAYERS', `Lottie-файл содержит ${total} слоёв — допустимо не более ${MAX_LAYERS} (TS-25)`);
  }

  // Strip expressions from all layers and shapes (recursive).
  stripExpressions(obj);

  // Remove external asset URLs (only keep embedded/inline data).
  if (Array.isArray(obj['assets'])) {
    for (const asset of obj['assets'] as Array<Record<string, unknown>>) {
      if (typeof asset['u'] === 'string' && !asset['u'].startsWith('data:')) {
        asset['u'] = '';
      }
      // Remove external path references.
      if (typeof asset['p'] === 'string' && asset['p'].startsWith('http')) {
        asset['p'] = '';
      }
    }
  }

  return obj;
}

/**
 * Recursively strip expression (`x`) fields from all Lottie value objects.
 * Expressions are JS code strings that `dotlottie-web` (ThorVG) ignores anyway,
 * but removing them ensures no JS payload is stored (TS-25).
 */
function stripExpressions(node: unknown): void {
  if (node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) stripExpressions(item);
    return;
  }
  const obj = node as Record<string, unknown>;
  // An expression is the string `x` of an animated property; elsewhere `x` is data (the expansion of a mask is an animated property
  // object, М-4), so only a string is removed.
  if (typeof obj['x'] === 'string') delete obj['x'];
  for (const val of Object.values(obj)) stripExpressions(val);
}

/** TS-25 · ADR-133 · limits of a `.lottie` archive: entries, unpacked total, one picture. */
const DOT_MAX_ENTRIES = 200;
const DOT_MAX_TOTAL = 20 * 1024 * 1024;
const DOT_MAX_IMAGE = 5 * 1024 * 1024;

/**
 * TS-25 · the pictures embedded in a Lottie (`data:image/...;base64,`) are decoded and written anew as PNG — nothing but pixels is
 * kept (no metadata, no other format pretending to be an image). A picture that is not one is removed.
 */
export async function reencodeEmbedded(obj: Record<string, unknown>): Promise<void> {
  if (!Array.isArray(obj['assets'])) return;
  const sharp = (await import('sharp')).default;
  for (const asset of obj['assets'] as Array<Record<string, unknown>>) {
    const u = asset['p'];
    if (typeof u !== 'string' || !u.startsWith('data:')) continue;
    const m = /^data:image\/(png|jpe?g|webp);base64,(.+)$/i.exec(u);
    const bytes = m ? Buffer.from(m[2]!, 'base64') : null;
    if (!bytes || bytes.length > DOT_MAX_IMAGE) {
      asset['p'] = '';
      continue;
    }
    try {
      const png = await sharp(bytes, { failOn: 'error' }).png().toBuffer();
      asset['p'] = `data:image/png;base64,${png.toString('base64')}`;
    } catch {
      asset['p'] = '';
    }
  }
}

/**
 * TS-25 · ADR-133 · a `.lottie` (dotLottie, a ZIP) is rebuilt from what it is allowed to hold: `manifest.json`, the animations
 * `animations/*.json` (cleaned like a Lottie JSON: no expressions, no outside addresses, layers limited) and the pictures
 * `images/*` (decoded and written anew as PNG). Anything else — scripts, other files, paths that climb out — is dropped. The sizes
 * the archive declares are checked before anything is unpacked (a ZIP bomb stops here). Returns the new archive.
 */
export async function cleanDotLottie(input: Buffer): Promise<Buffer> {
  const AdmZip = (await import('adm-zip')).default;
  const sharp = (await import('sharp')).default;
  let zip: InstanceType<typeof AdmZip>;
  try {
    zip = new AdmZip(input);
  } catch {
    throw new LottieError('LOTTIE_INVALID', 'Файл .lottie повреждён');
  }
  const entries = zip.getEntries().filter((e) => !e.isDirectory);
  if (entries.length > DOT_MAX_ENTRIES || entries.reduce((n, e) => n + e.header.size, 0) > DOT_MAX_TOTAL) {
    throw new LottieError('LOTTIE_INVALID', 'Файл .lottie слишком большой после распаковки (больше 20 МБ или 200 файлов)');
  }
  const out = new AdmZip();
  let animations = 0;
  for (const e of entries) {
    const name = e.entryName.replace(/\\/g, '/');
    if (name.includes('..') || name.startsWith('/')) continue;
    if (name === 'manifest.json') {
      try {
        out.addFile(name, Buffer.from(JSON.stringify(JSON.parse(e.getData().toString('utf8')))));
      } catch {
        throw new LottieError('LOTTIE_INVALID', 'В файле .lottie испорчен manifest.json');
      }
      continue;
    }
    if (/^(a|animations)\/[\w.-]+\.json$/.test(name)) {
      const clean = cleanLottie(e.getData().toString('utf8'));
      await reencodeEmbedded(clean);
      out.addFile(name, Buffer.from(JSON.stringify(clean)));
      animations += 1;
      continue;
    }
    if (/^(i|images)\/[\w.-]+\.(png|jpe?g|webp)$/i.test(name) && e.header.size <= DOT_MAX_IMAGE) {
      try {
        out.addFile(name.replace(/\.(jpe?g|webp)$/i, '.png'), await sharp(e.getData(), { failOn: 'error' }).png().toBuffer());
      } catch {
        // Not a picture: dropped.
      }
    }
  }
  if (animations === 0) throw new LottieError('LOTTIE_INVALID', 'В файле .lottie нет ни одной анимации');
  return out.toBuffer();
}
