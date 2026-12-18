import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { BadRequestException, HttpException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { and, eq, inArray, isNull, sql, sum } from 'drizzle-orm';
import { type Db, schema } from '@blokum/db';
import { createId } from '@blokum/schema';
import { isClamAvailable, scanFile, scannersRequired } from '@blokum/observability/clamav';
import { DB } from '../tokens.js';
import { fail } from '../admin/errors.js';
import { EntitlementsService } from '../entitlements/entitlements.service.js';
import { FeatureFlagsService } from '../admin/feature-flags.service.js';
import { checkStorageQuota, QuotaError } from '../media/entitlements.js';
import { LocalStorageService, mediaStoragePrefix } from '../media/storage.js';
import { type FontLicense, type FontProcessResult, storedFontHasCyrillic } from './font-processor.js';
import { processFontOffThread } from './font-thread.js';

/** Review P11.7-2, В-2 · how many fonts one person may upload in an hour. */
const FONT_UPLOADS_PER_HOUR = 20;

type FontStyles = (typeof schema.fonts.$inferSelect)['styles'];

export interface FontDto {
  id: string;
  family: string;
  displayName: string;
  styles: Record<string, { mediaId: string }>;
  hasCyrillic: boolean;
  license: FontLicense | null;
  createdAt: Date;
}

@Injectable()
export class FontsService {
  /** The times of the latest font uploads of each person (the hour limit). */
  private readonly uploads = new Map<string, number[]>();

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly storage: LocalStorageService,
    private readonly entitlements: EntitlementsService,
    @Optional() private readonly flags?: FeatureFlagsService,
  ) {}

  /**
   * Обрабатывает загруженный файл шрифта, сохраняет WOFF2 как медиафайл,
   * создаёт или обновляет запись шрифта (группировка по family + ownerId).
   */
  async upload(ownerId: string, buffer: Buffer, license: FontLicense): Promise<FontDto> {
    // М-6 · a font is an upload like any file: the switch of uploads (AD-07) stops it too.
    await this.flags?.require('UPLOADS_ENABLED', 'Загрузка файлов временно отключена.');
    // 04-TARIFFS §2: «Свои шрифты (TH-04)» — со второго тарифа («Праздник» и выше).
    const plan = await this.entitlements.planOf(ownerId);
    // Fonts of the library are uploaded by the administrators: the tariffs are for creators.
    const [who] = await this.db.select({ role: schema.users.role }).from(schema.users).where(eq(schema.users.id, ownerId));
    if (!plan.limits.ownFonts && who?.role !== 'ADMIN' && !(await this.entitlements.hasPass(ownerId))) throw fail(402, 'PLAN_LIMIT', `Свои шрифты недоступны на тарифе «${plan.title}».`);
    // Review P11.7-2, В-2 · converting a font is heavy: a person uploads at most 20 fonts an hour.
    const now = Date.now();
    const recent = (this.uploads.get(ownerId) ?? []).filter((t) => now - t < 3_600_000);
    if (recent.length >= FONT_UPLOADS_PER_HOUR) throw fail(429, 'TOO_MANY_FONTS', 'Слишком много загрузок шрифтов за час. Попробуйте позже.');
    recent.push(now);
    this.uploads.set(ownerId, recent);
    await this.scanUpload(buffer);
    let result: FontProcessResult;
    try {
      result = await processFontOffThread(buffer, license);
    } catch (e: unknown) {
      const err = e as { status?: number; code?: string; message?: string };
      if (err.status === 400) {
        throw new BadRequestException({ error: { code: err.code ?? 'FONT_ERROR', message: err.message ?? 'Ошибка обработки шрифта' } });
      }
      throw e;
    }

    const { family, styleKey, hasCyrillic, woff2Buffer } = result;

    // Сохраняем WOFF2 как медиафайл (kind=FONT_SOURCE, status=READY)
    const mediaId = createId();
    const key = `${ownerId}/${mediaId}`;
    await this.storage.save(Readable.from(woff2Buffer), key);

    // М-6 · the font takes room in the plan's storage: the check and the row go together under the owner's lock (as for files, М-3).
    const limits = await this.entitlements.limitsOf(ownerId);
    const activeFamily = and(eq(schema.fonts.ownerId, ownerId), eq(schema.fonts.family, family), isNull(schema.fonts.deletedAt));
    const { row, replaced } = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'media-quota:' + ownerId}))`);
      const [taken] = await tx.select({ total: sum(schema.media.bytes) }).from(schema.media).where(and(eq(schema.media.ownerId, ownerId), isNull(schema.media.deletedAt)));
      checkStorageQuota(Number(taken?.total ?? 0), woff2Buffer.length, limits);
      await tx.insert(schema.media).values({
        id: mediaId,
        ownerId,
        kind: 'FONT_SOURCE',
        status: 'READY',
        mime: 'font/woff2',
        bytes: woff2Buffer.length,
        sha256: computeSha256(woff2Buffer),
        variants: {},
      });

      const [existing] = await tx.select().from(schema.fonts).where(activeFamily).for('update');
      const styles: FontStyles = { ...existing?.styles, [styleKey]: { mediaId, hasCyrillic } };
      // М1 · the family is Cyrillic only if a current style is. Resolve old style entries by their WOFF2 only when they could change the answer.
      if (!Object.values(styles).some((style) => style.hasCyrillic === true)) await this.inspectLegacyStyles(ownerId, styles);
      const values = { styles, hasCyrillic: Object.values(styles).some((style) => style.hasCyrillic === true), license };
      const [row] = existing
        ? await tx.update(schema.fonts).set(values).where(eq(schema.fonts.id, existing.id)).returning()
        : await tx.insert(schema.fonts).values({ id: createId(), ownerId, family, ...values }).returning();
      if (!row) throw new Error('Запись шрифта не найдена после создания');
      return { row, replaced: existing?.styles[styleKey]?.mediaId };
    }).catch(async (e: unknown) => {
      await rm(this.storage.getPath(key), { force: true });
      if (e instanceof QuotaError) throw new HttpException({ error: { code: e.code, message: e.message } }, 402);
      throw e;
    });
    // М-7 · файл заменённого начертания больше никому не нужен — его место в квоте освобождается.
    if (replaced && replaced !== mediaId) await this.freeFiles(ownerId, [replaced]);
    return toDto(row);
  }

  private async inspectLegacyStyles(ownerId: string, styles: FontStyles): Promise<void> {
    for (const [key, style] of Object.entries(styles)) {
      if (style.hasCyrillic !== undefined) continue;
      let buffer: Buffer;
      try {
        const [media] = await this.db.select({ storagePrefix: schema.media.storagePrefix }).from(schema.media)
          .where(and(eq(schema.media.id, style.mediaId), eq(schema.media.ownerId, ownerId), eq(schema.media.kind, 'FONT_SOURCE'), isNull(schema.media.deletedAt)));
        if (!media) continue;
        buffer = await readFile(this.storage.getPath(`${mediaStoragePrefix(ownerId, media.storagePrefix)}/${style.mediaId}`));
      } catch (e) {
        // A missing file supplies no glyphs; keep coverage unknown if the file is later restored.
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw e;
      }
      styles[key] = { ...style, hasCyrillic: storedFontHasCyrillic(buffer) };
    }
  }

  /** Список шрифтов пользователя (не удалённых). */
  private async scanUpload(buffer: Buffer): Promise<void> {
    const unavailable = () => fail(503, 'FONT_SCANNER_UNAVAILABLE', 'Не удалось проверить шрифт антивирусом. Попробуйте загрузить его позже.');
    if (!(await isClamAvailable())) {
      if (scannersRequired()) throw unavailable();
      return;
    }
    const directory = await mkdtemp(join(tmpdir(), 'blokker-font-'));
    const filename = join(directory, 'upload');
    try {
      await writeFile(filename, buffer, { mode: 0o600 });
      const scan = await scanFile(filename, 30_000).catch(() => { throw unavailable(); });
      if (scan.isVirus) throw fail(422, 'FONT_MALWARE', 'Антивирус отклонил файл шрифта.');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  async list(ownerId: string): Promise<FontDto[]> {
    const rows = await this.db
      .select()
      .from(schema.fonts)
      .where(and(eq(schema.fonts.ownerId, ownerId), isNull(schema.fonts.deletedAt)));
    return rows.map(toDto);
  }

  async rename(ownerId: string, fontId: string, value: unknown): Promise<FontDto> {
    const font = and(eq(schema.fonts.id, fontId), eq(schema.fonts.ownerId, ownerId), isNull(schema.fonts.deletedAt));
    const [owned] = await this.db.select({ id: schema.fonts.id }).from(schema.fonts).where(font);
    if (!owned) throw new NotFoundException({ error: { code: 'FONT_NOT_FOUND', message: 'Шрифт не найден' } });
    const name = typeof value === 'string' ? value.trim() : '';
    if (!name || name.length > 120) throw fail(400, 'INVALID_FONT_NAME', 'Название шрифта должно содержать от 1 до 120 символов.');
    const [updated] = await this.db.update(schema.fonts).set({ displayName: name }).where(font).returning();
    if (!updated) throw new NotFoundException({ error: { code: 'FONT_NOT_FOUND', message: 'Шрифт не найден' } });
    return toDto(updated);
  }

  /**
   * Удаление шрифта. Ревью P11.7-2, М-7: вместе с записью уходят файлы WOFF2 его начертаний, и место в квоте освобождается
   * (файлы начертаний помечаются удалёнными и стираются с диска).
   */
  async delete(ownerId: string, fontId: string): Promise<void> {
    const [row] = await this.db
      .select({ id: schema.fonts.id, styles: schema.fonts.styles })
      .from(schema.fonts)
      .where(and(eq(schema.fonts.id, fontId), eq(schema.fonts.ownerId, ownerId), isNull(schema.fonts.deletedAt)));
    if (!row) throw new NotFoundException({ error: { code: 'FONT_NOT_FOUND', message: 'Шрифт не найден' } });
    await this.db.update(schema.fonts).set({ deletedAt: new Date() }).where(eq(schema.fonts.id, fontId));
    await this.freeFiles(ownerId, Object.values(row.styles ?? {}).map((s) => s.mediaId));
  }

  /** Файлы начертаний, которые больше не нужны: запись медиа — удалённой (квота считает только живые), файл — с диска. */
  private async freeFiles(ownerId: string, mediaIds: string[]): Promise<void> {
    if (mediaIds.length === 0) return;
    const gone = await this.db
      .update(schema.media)
      .set({ deletedAt: new Date() })
      .where(and(inArray(schema.media.id, mediaIds), eq(schema.media.ownerId, ownerId), eq(schema.media.kind, 'FONT_SOURCE'), isNull(schema.media.deletedAt)))
      .returning({ id: schema.media.id, storagePrefix: schema.media.storagePrefix });
    for (const m of gone) await this.storage.delete(`${mediaStoragePrefix(ownerId, m.storagePrefix)}/${m.id}`);
  }

  /** Получить шрифты по списку ID (для плеера). */
  async findByIds(fontIds: string[]): Promise<typeof schema.fonts.$inferSelect[]> {
    if (fontIds.length === 0) return [];
    return this.db
      .select()
      .from(schema.fonts)
      .where(and(inArray(schema.fonts.id, fontIds), isNull(schema.fonts.deletedAt)));
  }
}

function toDto(row: typeof schema.fonts.$inferSelect): FontDto {
  return {
    id: row.id,
    family: row.family,
    displayName: row.displayName ?? row.family,
    styles: Object.fromEntries(Object.entries(row.styles).map(([style, { mediaId }]) => [style, { mediaId }])),
    hasCyrillic: row.hasCyrillic,
    license: (row.license as FontLicense | null) ?? null,
    createdAt: row.createdAt,
  };
}

function computeSha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}
