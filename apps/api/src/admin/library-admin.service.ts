import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import AdmZip from 'adm-zip';
import { type Db, schema } from '@blokum/db';
import { createId } from '@blokum/schema';
import { API_CONFIG, DB, MEDIA_QUEUE } from '../tokens.js';
import { type ApiConfig } from '../config.js';
import { LocalStorageService } from '../media/storage.js';
import { MEDIA_PROCESS_JOB, type IMediaQueue } from '../media/media-jobs.js';
import { checkSignature, type MediaKind, SignatureError } from '../media/signatures.js';
import { AuditLogService } from '../auth/audit-log.service.js';
import { NotificationsService } from './notifications.service.js';
import { fail } from './errors.js';

/** ADR-133 · limits of one import: files, unpacked total, one file. */
const IMPORT_MAX_ENTRIES = 500;
const IMPORT_MAX_TOTAL = 300 * 1024 * 1024;
const IMPORT_MAX_FILE = 20 * 1024 * 1024;

const LICENSES = ['OWN', 'OFL', 'CC0', 'MIT', 'APACHE', 'CC_BY', 'LICENSED'] as const;
const KINDS = ['STICKERS', 'REACTIONS', 'BACKGROUNDS', 'SOUNDS', 'FONTS', 'ANIMATIONS'] as const;

function text(v: unknown, what: string, max = 500): string {
  const t = typeof v === 'string' ? v.trim() : '';
  if (!t) throw fail(422, 'REQUIRED', `${what}: обязательное поле`);
  if (t.length > max) throw fail(422, 'TOO_LONG', `${what}: не более ${max} символов`);
  return t;
}

function validLicense(v: unknown): typeof LICENSES[number] {
  if (LICENSES.includes(v as typeof LICENSES[number])) return v as typeof LICENSES[number];
  throw fail(422, 'INVALID_LICENSE', `Лицензия: допустимы ${LICENSES.join(', ')}`);
}

function validKind(v: unknown): typeof KINDS[number] {
  if (KINDS.includes(v as typeof KINDS[number])) return v as typeof KINDS[number];
  throw fail(422, 'INVALID_KIND', `Вид: допустимы ${KINDS.join(', ')}`);
}

/** AD-10 · управление библиотекой платформы: коллекции, единицы, массовый импорт, снятие (LB-04). */
@Injectable()
export class LibraryAdminService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditLogService,
    private readonly notify: NotificationsService,
    @Inject(API_CONFIG) private readonly config: ApiConfig,
    @Optional() @Inject(MEDIA_QUEUE) private readonly queue?: IMediaQueue,
  ) {
    this.storage = new LocalStorageService(config.mediaDir);
  }

  private readonly storage: LocalStorageService;

  // ── Collections ──────────────────────────────────────────────────────────

  async createCollection(body: unknown, adminId: string) {
    const b = body as Record<string, unknown>;
    const kind = validKind(b.kind);
    const title = text(b.title, 'Название', 100);
    const sort = typeof b.sort === 'number' ? b.sort : 0;
    const id = createId();
    await this.db.insert(schema.libraryCollections).values({ id, kind, title, sort, active: true });
    await this.audit.log({ action: 'LIBRARY_COLLECTION_CREATE', actorId: adminId, targetType: 'library_collection', targetId: id, meta: { kind, title } });
    const [row] = await this.db.select().from(schema.libraryCollections).where(eq(schema.libraryCollections.id, id));
    return row!;
  }

  async deleteCollection(id: string, adminId: string) {
    const [col] = await this.db.select({ id: schema.libraryCollections.id }).from(schema.libraryCollections).where(eq(schema.libraryCollections.id, id));
    if (!col) throw fail(404, 'NOT_FOUND', 'Коллекция не найдена');
    await this.db.delete(schema.libraryItems).where(eq(schema.libraryItems.collectionId, id));
    await this.db.delete(schema.libraryCollections).where(eq(schema.libraryCollections.id, id));
    await this.audit.log({ action: 'LIBRARY_COLLECTION_DELETE', actorId: adminId, targetType: 'library_collection', targetId: id });
  }

  async listCollections() {
    return this.db
      .select()
      .from(schema.libraryCollections)
      .orderBy(asc(schema.libraryCollections.sort), asc(schema.libraryCollections.title));
  }

  // ── Items ─────────────────────────────────────────────────────────────────

  async addItem(body: unknown, adminId: string) {
    const b = body as Record<string, unknown>;
    const collectionId = text(b.collectionId, 'collectionId', 50);
    const [col] = await this.db.select({ id: schema.libraryCollections.id }).from(schema.libraryCollections).where(eq(schema.libraryCollections.id, collectionId));
    if (!col) throw fail(404, 'NOT_FOUND', 'Коллекция не найдена');

    // Exactly one asset: mediaId xor fontId (LB-01)
    const mediaId = typeof b.mediaId === 'string' && b.mediaId ? b.mediaId : null;
    const fontId = typeof b.fontId === 'string' && b.fontId ? b.fontId : null;
    if ((mediaId !== null) === (fontId !== null)) {
      throw fail(422, 'ONE_ASSET_REQUIRED', 'Требуется ровно один ассет: mediaId или fontId');
    }
    if (mediaId) {
      const [m] = await this.db.select({ id: schema.media.id }).from(schema.media).where(eq(schema.media.id, mediaId));
      if (!m) throw fail(404, 'MEDIA_NOT_FOUND', 'Медиафайл не найден');
    }
    if (fontId) {
      const [f] = await this.db.select({ id: schema.fonts.id }).from(schema.fonts).where(eq(schema.fonts.id, fontId));
      if (!f) throw fail(404, 'FONT_NOT_FOUND', 'Шрифт не найден');
    }

    const title = text(b.title, 'Название', 200);
    const license = validLicense(b.license);
    const author = text(b.author, 'Автор', 200);
    const source = text(b.source, 'Источник', 500);
    const attribution = typeof b.attribution === 'string' ? b.attribution.trim() : null;
    const tags = Array.isArray(b.tags) ? (b.tags as unknown[]).filter((t): t is string => typeof t === 'string').map((t) => t.trim()).filter(Boolean) : [];

    const id = createId();
    await this.db.insert(schema.libraryItems).values({
      id,
      collectionId,
      mediaId,
      fontId,
      title,
      tags,
      license,
      author,
      source,
      attribution: attribution || null,
      rightsConfirmedById: adminId,
      rightsConfirmedAt: new Date(),
      active: true,
    });
    await this.audit.log({ action: 'LIBRARY_ITEM_ADD', actorId: adminId, targetType: 'library_item', targetId: id, meta: { collectionId, title, license } });
    const [row] = await this.db.select().from(schema.libraryItems).where(eq(schema.libraryItems.id, id));
    return row!;
  }

  /**
   * AD-10, LB-05 · массовый импорт: ZIP + CSV-описание.
   * CSV-формат (первая строка — заголовки):
   * filename,collection_id,title,license,author,source,attribution,tags
   */
  async importZip(zipBuffer: Buffer, adminId: string): Promise<{ imported: number; errors: string[] }> {
    const zip = new AdmZip(zipBuffer);
    const entries = zip.getEntries();
    // ADR-133 · a ZIP bomb is stopped by the sizes the archive declares, before anything is unpacked.
    if (entries.length > IMPORT_MAX_ENTRIES) throw fail(422, 'ZIP_TOO_MANY', `В архиве больше ${IMPORT_MAX_ENTRIES} файлов.`);
    const declared = entries.reduce((n, e) => n + (e.header.size ?? 0), 0);
    if (declared > IMPORT_MAX_TOTAL) throw fail(422, 'ZIP_TOO_LARGE', `Распакованный архив больше ${IMPORT_MAX_TOTAL / 1024 / 1024} МБ.`);
    const tooBig = entries.find((e) => !e.isDirectory && e.header.size > IMPORT_MAX_FILE);
    if (tooBig) throw fail(422, 'ZIP_FILE_TOO_LARGE', `Файл ${tooBig.entryName} больше ${IMPORT_MAX_FILE / 1024 / 1024} МБ.`);

    // Find CSV manifest
    const csvEntry = entries.find((e) => e.name.toLowerCase().endsWith('.csv') && !e.name.startsWith('__MACOSX'));
    if (!csvEntry) throw fail(422, 'CSV_MISSING', 'В ZIP нет CSV-манифеста (filename,collection_id,title,license,author,source,attribution,tags)');

    const csvText = csvEntry.getData().toString('utf8');
    const rows = parseCsv(csvText);
    if (rows.length === 0) throw fail(422, 'CSV_EMPTY', 'CSV-манифест пуст');

    const headers = rows[0]!;
    const col = (name: string) => headers.indexOf(name);
    const iFile = col('filename');
    const iColl = col('collection_id');
    const iTitle = col('title');
    const iLicense = col('license');
    const iAuthor = col('author');
    const iSource = col('source');
    const iAttr = col('attribution');
    const iTags = col('tags');
    if ([iFile, iColl, iTitle, iLicense, iAuthor, iSource].some((i) => i === -1)) {
      throw fail(422, 'CSV_HEADERS', 'CSV: обязательные колонки: filename, collection_id, title, license, author, source');
    }

    const fileMap = new Map<string, Buffer>();
    for (const e of entries) {
      if (!e.isDirectory && !e.name.toLowerCase().endsWith('.csv')) {
        fileMap.set(e.name, e.getData());
      }
    }

    let imported = 0;
    const errors: string[] = [];

    for (let i = 1; i < rows.length; i++) {
      const r = rows[i]!;
      try {
        const filename = (r[iFile] ?? '').trim();
        const collectionId = (r[iColl] ?? '').trim();
        const title = (r[iTitle] ?? '').trim();
        const license = (r[iLicense] ?? '').trim();
        const author = (r[iAuthor] ?? '').trim();
        const source = (r[iSource] ?? '').trim();
        const attribution = iAttr >= 0 ? (r[iAttr] ?? '').trim() : '';
        const tagsRaw = iTags >= 0 ? (r[iTags] ?? '').trim() : '';
        const tags = tagsRaw ? tagsRaw.split('|').map((t) => t.trim()).filter(Boolean) : [];

        if (!filename || !collectionId || !title || !license || !author || !source) {
          errors.push(`Строка ${i + 1}: пустые обязательные поля`);
          continue;
        }
        validLicense(license);

        const [col2] = await this.db.select({ id: schema.libraryCollections.id }).from(schema.libraryCollections).where(eq(schema.libraryCollections.id, collectionId));
        if (!col2) { errors.push(`Строка ${i + 1}: коллекция ${collectionId} не найдена`); continue; }

        const fileBuf = fileMap.get(filename);
        if (!fileBuf) { errors.push(`Строка ${i + 1}: файл ${filename} не найден в ZIP`); continue; }

        // ADR-133 · the file is checked by its content, saved and handed to the worker like any upload (antivirus, EXIF, variants);
        // the participant sees it only once it is READY.
        const stored = await this.storeFile(fileBuf, adminId);
        if ('error' in stored) { errors.push(`Строка ${i + 1}: ${stored.error}`); continue; }
        const { mediaId } = stored;

        await this.db.insert(schema.libraryItems).values({
          id: createId(),
          collectionId,
          mediaId,
          fontId: null,
          title,
          tags,
          license: license as typeof LICENSES[number],
          author,
          source,
          attribution: attribution || null,
          rightsConfirmedById: adminId,
          rightsConfirmedAt: new Date(),
          // The administrator confirmed the rights by importing; the file reaches participants only after processing (READY).
          active: true,
        });
        imported += 1;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        errors.push(`Строка ${i + 1}: ${msg}`);
      }
    }

    await this.audit.log({ action: 'LIBRARY_IMPORT', actorId: adminId, targetType: 'library_import', targetId: adminId, meta: { imported, errors: errors.length } });
    return { imported, errors };
  }

  /**
   * ADR-133 · one file of the library: checked by its content, saved under the administrator and handed to the worker like any
   * upload (antivirus, metadata, variants); participants see it only once it is READY.
   */
  private async storeFile(buf: Buffer, adminId: string): Promise<{ mediaId: string } | { error: string }> {
    if (buf.length === 0) return { error: 'файл пустой' };
    if (buf.length > IMPORT_MAX_FILE) return { error: `файл больше ${IMPORT_MAX_FILE / 1024 / 1024} МБ` };
    let detected: { kind: MediaKind; mime: string };
    try {
      detected = await checkSignature(buf);
    } catch (e) {
      return { error: e instanceof SignatureError ? e.message : 'файл не распознан' };
    }
    const mediaId = createId();
    const filePath = this.storage.getPath(`${adminId}/${mediaId}`);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, buf);
    await this.db.insert(schema.media).values({
      id: mediaId,
      ownerId: adminId,
      kind: detected.kind,
      status: 'UPLOADED',
      mime: detected.mime,
      bytes: buf.length,
      sha256: createHash('sha256').update(buf).digest('hex'),
      variants: {},
    });
    await this.queue?.add(MEDIA_PROCESS_JOB, { mediaId, ownerId: adminId, filePath, mime: detected.mime, kind: detected.kind });
    return { mediaId };
  }

  /** AD-10 · one item uploaded as a file with its licence card (the admin page «Библиотека»). Fonts come in by the font id. */
  async uploadItem(file: Buffer, body: unknown, adminId: string) {
    const b = (body ?? {}) as Record<string, unknown>;
    const collectionId = text(b.collectionId, 'Коллекция', 50);
    const [col] = await this.db.select({ kind: schema.libraryCollections.kind }).from(schema.libraryCollections).where(eq(schema.libraryCollections.id, collectionId));
    if (!col) throw fail(404, 'NOT_FOUND', 'Коллекция не найдена');
    if (col.kind === 'FONTS') throw fail(422, 'FONT_BY_ID', 'Шрифт добавляется по номеру уже загруженного шрифта, а не файлом.');
    // The card is checked before the file is stored: a refused card leaves nothing behind.
    text(b.title, 'Название', 200);
    validLicense(b.license);
    text(b.author, 'Автор', 200);
    text(b.source, 'Источник', 500);
    const stored = await this.storeFile(file, adminId);
    if ('error' in stored) throw fail(422, 'FILE_REJECTED', `Файл не принят: ${stored.error}.`);
    const tags = typeof b.tags === 'string' ? b.tags.split(/[|,]/).map((t) => t.trim()).filter(Boolean) : b.tags;
    return this.addItem({ ...b, tags, mediaId: stored.mediaId, fontId: null }, adminId);
  }

  /** AD-10 · the items of a collection for the admin page: active and withdrawn, with the processing status of the file. */
  async listItems(collectionId: string) {
    return this.db
      .select({
        id: schema.libraryItems.id,
        title: schema.libraryItems.title,
        license: schema.libraryItems.license,
        author: schema.libraryItems.author,
        source: schema.libraryItems.source,
        attribution: schema.libraryItems.attribution,
        tags: schema.libraryItems.tags,
        active: schema.libraryItems.active,
        withdrawnAt: schema.libraryItems.withdrawnAt,
        withdrawReason: schema.libraryItems.withdrawReason,
        mediaId: schema.libraryItems.mediaId,
        fontId: schema.libraryItems.fontId,
        mediaStatus: schema.media.status,
        mediaKind: schema.media.kind,
      })
      .from(schema.libraryItems)
      .leftJoin(schema.media, eq(schema.media.id, schema.libraryItems.mediaId))
      .where(eq(schema.libraryItems.collectionId, collectionId))
      .orderBy(asc(schema.libraryItems.title));
  }

  /**
   * AD-10, LB-04 · снятие единицы. Деактивирует единицу — в опубликованных сборках ссылка
   * source:'library' вернёт stub='blocked' (через mediaOf в play.service.ts). Уведомляет авторов.
   */
  async withdrawItem(itemId: string, reason: string, adminId: string) {
    const [item] = await this.db
      .select({ id: schema.libraryItems.id, mediaId: schema.libraryItems.mediaId, title: schema.libraryItems.title })
      .from(schema.libraryItems)
      .where(eq(schema.libraryItems.id, itemId));
    if (!item) throw fail(404, 'NOT_FOUND', 'Единица не найдена');

    await this.db
      .update(schema.libraryItems)
      .set({ active: false, withdrawnAt: new Date(), withdrawReason: reason })
      .where(eq(schema.libraryItems.id, itemId));

    // Уведомляем создателей, использующих этот ресурс (LB-04)
    await this.notifyCreatorsUsingItem(itemId, item.title, reason);

    await this.audit.log({ action: 'LIBRARY_ITEM_WITHDRAW', actorId: adminId, targetType: 'library_item', targetId: itemId, meta: { reason } });
  }

  /** AD-10 · манифест лицензий: все активные единицы с карточками лицензий. */
  async licenseManifest() {
    const rows = await this.db
      .select({
        id: schema.libraryItems.id,
        collectionId: schema.libraryItems.collectionId,
        title: schema.libraryItems.title,
        license: schema.libraryItems.license,
        author: schema.libraryItems.author,
        source: schema.libraryItems.source,
        attribution: schema.libraryItems.attribution,
        tags: schema.libraryItems.tags,
        mediaId: schema.libraryItems.mediaId,
        fontId: schema.libraryItems.fontId,
        collectionTitle: schema.libraryCollections.title,
        collectionKind: schema.libraryCollections.kind,
      })
      .from(schema.libraryItems)
      .innerJoin(schema.libraryCollections, eq(schema.libraryCollections.id, schema.libraryItems.collectionId))
      .where(and(eq(schema.libraryItems.active, true), eq(schema.libraryCollections.active, true)))
      .orderBy(asc(schema.libraryCollections.sort), asc(schema.libraryItems.title));
    return rows;
  }

  // ── Private ───────────────────────────────────────────────────────────────

  /**
   * LB-04 · Notify creators whose published version or draft references this library item (review P11.7-2, M-5: drafts too —
   * otherwise the owner learns of it only at publishing). One notice per project; the text says whether the published
   * version is affected. The notification is best-effort — failures do not roll back the withdrawal.
   */
  private async notifyCreatorsUsingItem(itemId: string, itemTitle: string, reason: string): Promise<void> {
    try {
      const like = '%' + itemId + '%';
      const rows = await this.db
        .select({ ownerId: schema.projects.ownerId, projectId: schema.projects.id, versionId: schema.projectVersions.id, published: schema.projects.publishedVersionId })
        .from(schema.projectVersions)
        .innerJoin(
          schema.projects,
          sql`(${schema.projects.publishedVersionId} = ${schema.projectVersions.id} or ${schema.projects.draftVersionId} = ${schema.projectVersions.id})`,
        )
        .where(and(isNull(schema.projects.deletedAt), sql`${schema.projectVersions.document}::text like ${like}`));
      const byProject = new Map<string, { ownerId: string; inPublished: boolean }>();
      for (const r of rows) {
        const seen = byProject.get(r.projectId) ?? { ownerId: r.ownerId, inPublished: false };
        if (r.published === r.versionId) seen.inPublished = true;
        byProject.set(r.projectId, seen);
      }
      const why = reason ? ': ' + reason : '';
      for (const [projectId, v] of byProject) {
        await this.notify.notify({
          userId: v.ownerId,
          kind: 'LIBRARY_ITEM_WITHDRAWN',
          title: 'Ресурс библиотеки снят',
          body: v.inPublished
            ? `Ресурс «${itemTitle}» был снят с публикации${why}. Он будет заменён заглушкой в ваших опубликованных сборках.`
            : `Ресурс «${itemTitle}» был снят с публикации${why}. Он есть в черновике сборки — замените его до публикации, иначе участники увидят заглушку.`,
          projectId,
        });
      }
    } catch {
      // best-effort
    }
  }
}

/**
 * CSV-парсер по RFC 4180: поля в кавычках, удвоенная кавычка внутри них и переносы строк внутри кавычек (ревью P11.7-2,
 * М-4: описание с переносом больше не разрывает строку). Пустые строки вне кавычек пропускаются.
 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  const src = text.replace(/^\uFEFF/, '');
  let row: string[] = [];
  let field = '';
  let inQuote = false;
  const endRow = () => {
    row.push(field);
    if (row.length > 1 || row[0]!.trim() !== '') rows.push(row);
    row = [];
    field = '';
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (inQuote) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }
        else inQuote = false;
      } else if (ch === '\r') {
        // \r\n и одиночный \r внутри кавычек — один перенос строки.
        field += '\n';
        if (src[i + 1] === '\n') i++;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuote = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      endRow();
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) endRow();
  return rows;
}
