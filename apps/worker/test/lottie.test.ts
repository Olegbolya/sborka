import { describe, expect, it } from 'vitest';
import { cleanLottie, LottieError, cleanDotLottie, reencodeEmbedded } from '../src/media/lottie.js';

const baseLottie = () => ({ v: '5.9.0', ip: 0, op: 60, fr: 25, w: 100, h: 100, layers: [] as unknown[], assets: [] as unknown[] });

describe('TS-25 · Lottie cleanup', () => {
  it('принимает корректный пустой Lottie', () => {
    const result = cleanLottie(baseLottie());
    expect(result['v']).toBe('5.9.0');
  });

  it('отклоняет файл без поля v или layers', () => {
    expect(() => cleanLottie({ notLottie: true })).toThrow(LottieError);
    expect(() => cleanLottie({ v: '5.9' })).toThrow(LottieError);
  });

  it('TS-25 · удаляет выражения (поле x) из слоёв', () => {
    const lottie = {
      ...baseLottie(),
      layers: [
        {
          nm: 'layer1',
          ty: 4,
          ks: {
            p: { a: 0, k: [0, 0, 0], x: 'var $bm_rt = [0, 0, 0];' },
            r: { a: 0, k: 0, x: 'var $bm_rt = 0;' },
          },
          shapes: [{ nm: 's', ty: 'gr', x: 'var $bm_rt = null;' }],
        },
      ],
    };
    const cleaned = cleanLottie(lottie);
    const layer = (cleaned['layers'] as Array<Record<string, unknown>>)[0]!;
    const ks = layer['ks'] as Record<string, Record<string, unknown>>;
    expect(ks['p']!['x']).toBeUndefined();
    expect(ks['r']!['x']).toBeUndefined();
    const shape = ((layer['shapes'] as Array<Record<string, unknown>>)[0])!;
    expect(shape['x']).toBeUndefined();
  });

  it('TS-25 · удаляет внешние URL из ассетов', () => {
    const lottie = {
      ...baseLottie(),
      assets: [
        { id: 'img0', u: 'https://cdn.example.com/images/', p: 'cat.png' },
        { id: 'img1', u: 'data:image/png;base64,abc', p: 'inline.png' },
      ],
    };
    const cleaned = cleanLottie(lottie);
    const assets = cleaned['assets'] as Array<Record<string, unknown>>;
    expect(assets[0]!['u']).toBe('');
    expect(assets[0]!['p']).toBe('cat.png'); // path kept, only u cleared
    expect(assets[1]!['u']).toBe('data:image/png;base64,abc'); // inline data kept
  });

  it('TS-25 · 301 слой → ошибка LOTTIE_TOO_MANY_LAYERS', () => {
    const lottie = {
      ...baseLottie(),
      layers: Array.from({ length: 301 }, (_, i) => ({ nm: `l${i}`, ty: 4 })),
    };
    expect(() => cleanLottie(lottie)).toThrow(LottieError);
    try { cleanLottie(lottie); } catch (e) {
      expect(e).toBeInstanceOf(LottieError);
      expect((e as LottieError).code).toBe('LOTTIE_TOO_MANY_LAYERS');
    }
  });

  it('TS-25 · 300 слоёв принимается', () => {
    const lottie = {
      ...baseLottie(),
      layers: Array.from({ length: 300 }, (_, i) => ({ nm: `l${i}`, ty: 4 })),
    };
    expect(() => cleanLottie(lottie)).not.toThrow();
  });

  it('TS-25 · М-4 · слои прекомпозиций учитываются в лимите 300 слоёв', () => {
    const lottie = {
      ...baseLottie(),
      layers: Array.from({ length: 200 }, (_, i) => ({ nm: `l${i}`, ty: 4 })),
      assets: [{ id: 'comp_0', layers: Array.from({ length: 101 }, (_, i) => ({ nm: `p${i}`, ty: 4 })) }],
    };
    expect(() => cleanLottie(lottie)).toThrow(/301 слоёв/);
  });

  it('TS-25 · М-4 · расширение маски (поле x — анимируемое свойство) сохраняется, выражение-строка удаляется', () => {
    const lottie = {
      ...baseLottie(),
      layers: [{ nm: 'm', ty: 4, masksProperties: [{ mode: 'a', pt: { a: 0, k: {} }, o: { a: 0, k: 100, x: 'thisComp' }, x: { a: 0, k: 12 } }] }],
    };
    const cleaned = cleanLottie(lottie);
    const mask = ((cleaned['layers'] as Array<Record<string, unknown>>)[0]!['masksProperties'] as Array<Record<string, Record<string, unknown>>>)[0]!;
    expect(mask['x']).toEqual({ a: 0, k: 12 });
    expect(mask['o']!['x']).toBeUndefined();
  });

  it('TS-25 · вложенные выражения удаляются рекурсивно', () => {
    const lottie = {
      ...baseLottie(),
      layers: [{
        nm: 'deep',
        ty: 4,
        shapes: [{
          nm: 'g',
          ty: 'gr',
          it: [{ nm: 'p', ty: 'fl', x: 'should be removed' }],
        }],
      }],
    };
    const cleaned = cleanLottie(lottie);
    const shape = (((cleaned['layers'] as Array<Record<string, unknown>>)[0]!['shapes'] as Array<Record<string, unknown>>)[0]!['it'] as Array<Record<string, unknown>>)[0]!;
    expect(shape['x']).toBeUndefined();
  });
});

describe('TS-25 · ADR-133 · архив .lottie пересобирается из разрешённых частей', () => {
  const anim = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ v: '5.7.0', fr: 30, ip: 0, op: 30, w: 100, h: 100, layers: [{ ty: 4, ks: { o: { a: 0, k: 100, x: 'alert(1)' } } }], ...extra });

  it('TS-25 · остаются manifest, очищенная анимация и картинка (перекодирована в PNG); скрипт, HTML и выход из папки — выброшены', async () => {
    const AdmZip = (await import('adm-zip')).default;
    const sharp = (await import('sharp')).default;
    const zip = new AdmZip();
    zip.addFile('manifest.json', Buffer.from(JSON.stringify({ version: '1', animations: [{ id: 'a1' }] })));
    zip.addFile('animations/a1.json', Buffer.from(JSON.stringify(anim())));
    zip.addFile('images/img_0.jpg', await sharp({ create: { width: 2, height: 2, channels: 3, background: '#ff0000' } }).jpeg().withMetadata().toBuffer());
    zip.addFile('images/fake.png', Buffer.from('<svg onload="alert(1)">'));
    zip.addFile('player.js', Buffer.from('alert(1)'));
    zip.addFile('index.html', Buffer.from('<script>alert(1)</script>'));
    zip.addFile('../../etc/evil.json', Buffer.from('{}'));
    const clean = new AdmZip(await cleanDotLottie(zip.toBuffer()));
    expect(clean.getEntries().map((e) => e.entryName).sort()).toEqual(['animations/a1.json', 'images/img_0.png', 'manifest.json']);
    expect(clean.readAsText('animations/a1.json')).not.toContain('alert');
    const png = clean.getEntry('images/img_0.png')!.getData();
    expect(png.subarray(1, 4).toString('ascii')).toBe('PNG');
  });

  it('TS-25 · архив без анимации, испорченный и «ZIP-бомба» отклоняются', async () => {
    const AdmZip = (await import('adm-zip')).default;
    const empty = new AdmZip();
    empty.addFile('readme.txt', Buffer.from('нет анимации'));
    await expect(cleanDotLottie(empty.toBuffer())).rejects.toThrow('В файле .lottie нет ни одной анимации');
    await expect(cleanDotLottie(Buffer.from('PK не архив'))).rejects.toThrow(LottieError);
    const bomb = new AdmZip();
    bomb.addFile('animations/a1.json', Buffer.alloc(21 * 1024 * 1024, 32));
    await expect(cleanDotLottie(bomb.toBuffer())).rejects.toThrow('слишком большой после распаковки');
  });

  it('TS-25 · встроенная картинка data: перекодируется в PNG, не-картинка удаляется', async () => {
    const sharp = (await import('sharp')).default;
    const jpg = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#00ff00' } }).jpeg().toBuffer();
    const obj = anim({ assets: [{ id: 'i1', p: `data:image/jpeg;base64,${jpg.toString('base64')}`, e: 1 }, { id: 'i2', p: `data:image/png;base64,${Buffer.from('<html>').toString('base64')}`, e: 1 }] });
    await reencodeEmbedded(obj);
    const assets = obj.assets as Array<{ p: string }>;
    expect(assets[0]!.p.startsWith('data:image/png;base64,')).toBe(true);
    expect(assets[1]!.p).toBe('');
  });
});
