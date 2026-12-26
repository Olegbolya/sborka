import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { appendFile, lstat, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { BadRequestException, HttpException, Inject, Injectable, NotFoundException, type OnModuleDestroy, type OnModuleInit, Optional } from '@nestjs/common';
import { FeatureFlagsService } from '../admin/feature-flags.service.js';
import { and, eq, isNull, sql, sum } from 'drizzle-orm';
import { type Db, schema } from '@blokum/db';
import { createId } from '@blokum/schema';
import { DB, MEDIA_QUEUE } from '../tokens.js';
import { mediaStoragePrefix, servedKey } from './storage.js';
import { checkSignature, SignatureError } from './signatures.js';
import { EntitlementsService } from '../entitlements/entitlements.service.js';
import { checkFileSize, checkStorageQuota, QuotaError, storageNotice } from './entitlements.js';
import { NotificationsService } from '../admin/notifications.service.js';
import { LocalStorageService } from './storage.js';
import { MEDIA_PROCESS_JOB, type IMediaQueue } from './media-jobs.js';

export interface UploadedMediaDto {
  id: string;
  kind: string;
  status: string;
  mime: string;
  bytes: number;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  createdAt: Date;
}

export interface MediaListItem extends UploadedMediaDto {
  variants: Record<string, unknown>;
}

export interface MediaUsage {
  /** ADR-133: a project (its draft or the published version) and an own element are usages too. */
  kind: 'theme' | 'template' | 'library_item' | 'project' | 'element';
  id: string;
  name: string;
}

@Injectable()
export class MediaService implements OnModuleInit, OnModuleDestroy {
  private sweepTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(MEDIA_QUEUE) private readonly queue: IMediaQueue,
    private readonly storage: LocalStorageService,
    private readonly entitlements: EntitlementsService,
    @Optional() private readonly flags?: FeatureFlagsService,
    @Optional() private readonly notices?: NotificationsService,
  ) {}

  /** P4.1/B-02…B-07: Direct upload from buffer (multer memoryStorage). */
  async uploadBuffer(ownerId: string, buffer: Buffer): Promise<UploadedMediaDto> {
    await this.flags?.require('UPLOADS_ENABLED', 'Загрузка файлов временно отключена.');
    const result = await checkSignature(buffer).catch((e: unknown) => {
      if (e instanceof SignatureError) throw makeError(e.code, e.message);
      throw e;
    });
    const { kind, mime } = result;

    const limits = await this.entitlements.limitsOf(ownerId);
    try { checkFileSize(kind, buffer.length, limits); } catch (e) {
      if (e instanceof QuotaError) throw makeError(e.code, e.message); throw e;
    }
    // A first look refuses a file that cannot fit before it is written; the binding check is made with the row (М-3).
    await this.checkQuota(ownerId, buffer.length);

    const mediaId = createId();
    const key = `${ownerId}/${mediaId}`;
    await this.storage.save(Readable.from(buffer), key);

    const sha256 = computeSha256(buffer);
    const { row, used } = await this.insertWithinQuota(ownerId, { id: mediaId, ownerId, kind, status: 'UPLOADED', mime, bytes: buffer.length, sha256, variants: {} }, this.storage.getPath(key));

    await this.queue.add(MEDIA_PROCESS_JOB, { mediaId, ownerId, filePath: this.storage.getPath(key), mime, kind, maxVideoHeight: limits.maxVideoHeight, maxVideoSeconds: limits.maxVideoSeconds });
    await this.tellStorage(ownerId, used, buffer.length, limits.storageBytes);

    return rowToDto(row);
  }

  /**
   * The temporary file of a chunked upload belongs to the user who started it: the path has their id, so another user who has
   * learned the session id reaches nothing (N-04), and an id that is not one of ours cannot walk out of the folder.
   */
  private uploadPath(ownerId: string, sessionId: string): string {
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(sessionId) || !/^[A-Za-z0-9_-]{6,64}$/.test(ownerId)) throw makeError('NOT_FOUND', 'Сессия загрузки не найдена или истекла');
    return this.storage.getPath(`tmp/${ownerId}/session_${sessionId}`);
  }

  /** P4.1 · ADR-133: the largest single file the plan accepts, whatever its kind (the kind is known only when the file is complete). */
  private static largestFile(limits: { maxImageBytes: number; maxGifBytes: number; maxVideoBytes: number }): number {
    return Math.max(limits.maxImageBytes, limits.maxGifBytes, limits.maxVideoBytes, LOTTIE_MAX_BYTES);
  }

  /** The temporary uploads of a user that are still open: their declared sizes (they hold room in the quota until done). */
  private async openSessions(ownerId: string): Promise<Array<{ id: string; totalBytes: number; createdAt: number }>> {
    const dir = path.dirname(this.uploadPath(ownerId, 'probe0'));
    const names = await readdir(dir).catch(() => [] as string[]);
    const out: Array<{ id: string; totalBytes: number; createdAt: number }> = [];
    for (const name of names) {
      const m = /^session_([A-Za-z0-9_-]{6,64})\.json$/.exec(name);
      if (!m) continue;
      const meta = JSON.parse(await readFile(path.join(dir, name), 'utf8').catch(() => '{}')) as { totalBytes?: number; createdAt?: number };
      if (typeof meta.totalBytes === 'number' && typeof meta.createdAt === 'number') out.push({ id: m[1]!, totalBytes: meta.totalBytes, createdAt: meta.createdAt });
    }
    return out;
  }

  private async sessionMeta(ownerId: string, sessionId: string): Promise<{ totalBytes: number; createdAt: number }> {
    const raw = await readFile(`${this.uploadPath(ownerId, sessionId)}.json`, 'utf8').catch(() => {
      throw makeError('NOT_FOUND', 'Сессия загрузки не найдена или истекла');
    });
    const meta = JSON.parse(raw) as { totalBytes?: unknown; createdAt?: unknown };
    if (typeof meta.totalBytes !== 'number' || typeof meta.createdAt !== 'number') throw makeError('NOT_FOUND', 'Сессия загрузки не найдена или истекла');
    return { totalBytes: meta.totalBytes, createdAt: meta.createdAt };
  }

  private async dropSession(ownerId: string, sessionId: string): Promise<void> {
    const file = this.uploadPath(ownerId, sessionId);
    await rm(file, { force: true });
    await rm(`${file}.json`, { force: true });
  }

  /**
   * P4.1 · ADR-133 · start of an upload in parts (large files; nginx takes up to 25 MB per request). The declared size is checked
   * against the plan (the largest file of any kind) and the quota together with the other open uploads of the person; at most
   * three uploads are open at once; an upload left for a day is removed.
   */
  async startSession(ownerId: string, totalBytes: number): Promise<string> {
    await this.flags?.require('UPLOADS_ENABLED', 'Загрузка файлов временно отключена.');
    const limits = await this.entitlements.limitsOf(ownerId);
    const largest = MediaService.largestFile(limits);
    if (totalBytes > largest) {
      throw makeError('FILE_TOO_LARGE', `Файл больше допустимого на вашем тарифе: ${Math.ceil(totalBytes / 1024 / 1024)} МБ, можно до ${Math.floor(largest / 1024 / 1024)} МБ`);
    }
    const sessionId = createId();
    const sessionPath = this.uploadPath(ownerId, sessionId);
    const partialMeta = `${sessionPath}.json.partial`;
    let created = false;
    let published = false;
    try {
      await this.db.transaction(async tx => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'media-quota:' + ownerId}))`);
        await this.purgeOwnerUploads(ownerId, Date.now());
        const open = await this.openSessions(ownerId);
        if (open.length >= MAX_OPEN_UPLOADS) throw makeError('TOO_MANY_UPLOADS', 'Уже идут три загрузки. Дождитесь их окончания и повторите.');
        await this.checkQuota(ownerId, totalBytes + open.reduce((n, o) => n + o.totalBytes, 0), tx, limits);
        await mkdir(path.dirname(sessionPath), { recursive: true });
        await writeFile(sessionPath, Buffer.alloc(0), { flag: 'wx' });
        created = true;
        await writeFile(partialMeta, JSON.stringify({ totalBytes, createdAt: Date.now() }), { flag: 'wx' });
        await rename(partialMeta, `${sessionPath}.json`);
        published = true;
      });
    } catch (e) {
      if (created) {
        const paths = [sessionPath, partialMeta, ...(published ? [`${sessionPath}.json`] : [])];
        await Promise.allSettled(paths.map(file => rm(file, { force: true })));
      }
      throw e;
    }
    return sessionId;
  }

  /** P4.1: append a chunk; more than was declared is refused and the upload is dropped. */
  async appendChunk(ownerId: string, sessionId: string, chunk: Buffer): Promise<{ received: number }> {
    const sessionPath = this.uploadPath(ownerId, sessionId);
    const meta = await this.sessionMeta(ownerId, sessionId);
    const now = await stat(sessionPath).catch(() => {
      throw makeError('NOT_FOUND', 'Сессия загрузки не найдена или истекла');
    });
    if (now.size + chunk.length > meta.totalBytes) {
      await this.dropSession(ownerId, sessionId);
      throw makeError('UPLOAD_TOO_LARGE', 'Прислано больше, чем было заявлено. Начните загрузку заново.');
    }
    await appendFile(sessionPath, chunk);
    return { received: now.size + chunk.length };
  }

  /** P4.1: finalise an upload in parts — the size must be the declared one; the file is checked by its head, never read whole. */
  async completeSession(ownerId: string, sessionId: string): Promise<UploadedMediaDto> {
    const sessionPath = this.uploadPath(ownerId, sessionId);
    const meta = await this.sessionMeta(ownerId, sessionId);
    const size = (await stat(sessionPath).catch(() => {
      throw makeError('NOT_FOUND', 'Сессия загрузки не найдена или истекла');
    })).size;
    if (size !== meta.totalBytes) throw makeError('UPLOAD_INCOMPLETE', `Файл загружен не полностью: ${size} из ${meta.totalBytes} байт.`);
    // The type is found by the head of the file; a Lottie JSON (≤ 5 МБ by TS-25) is read whole, nothing else is.
    const head = await readHead(sessionPath, 64 * 1024);
    const probe = head.subarray(0, 512).toString('utf8').trimStart().startsWith('{') && size <= LOTTIE_MAX_BYTES ? await readFile(sessionPath) : head;
    const result = await checkSignature(probe).catch((e: unknown) => {
      if (e instanceof SignatureError) throw makeError(e.code, e.message);
      throw e;
    });
    const { kind, mime } = result;

    const limits = await this.entitlements.limitsOf(ownerId);
    try { checkFileSize(kind, size, limits); } catch (e) {
      await this.dropSession(ownerId, sessionId);
      if (e instanceof QuotaError) throw makeError(e.code, e.message); throw e;
    }
    await this.checkQuota(ownerId, size);

    const mediaId = createId();
    const destPath = this.storage.getPath(`${ownerId}/${mediaId}`);
    const sha256 = await sha256OfFile(sessionPath);
    await this.storage.move(sessionPath, destPath);
    await rm(`${sessionPath}.json`, { force: true });

    const { row, used } = await this.insertWithinQuota(ownerId, { id: mediaId, ownerId, kind, status: 'UPLOADED', mime, bytes: size, sha256, variants: {} }, destPath);

    await this.queue.add(MEDIA_PROCESS_JOB, { mediaId, ownerId, filePath: destPath, mime, kind, maxVideoHeight: limits.maxVideoHeight, maxVideoSeconds: limits.maxVideoSeconds });
    await this.tellStorage(ownerId, used, size, limits.storageBytes);

    return rowToDto(row);
  }

  /**
   * ADR-133 · uploads in parts left unfinished for a day are removed (the file and its note). `ownerId` limits it to one person;
   * without it every person's temporary folder is swept (the hourly timer). Returns how many were removed.
   */
  async purgeStaleUploads(now = Date.now(), ownerId?: string): Promise<number> {
    const root = this.storage.getPath('tmp');
    const owners = ownerId ? [ownerId] : await readdir(root).catch(() => [] as string[]);
    let removed = 0;
    for (const owner of owners) {
      if (!/^[A-Za-z0-9_-]{6,64}$/.test(owner)) continue;
      removed += await this.db.transaction(async tx => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'media-quota:' + owner}))`);
        return this.purgeOwnerUploads(owner, now);
      });
    }
    return removed;
  }

  /** Called with the owner lock held, so a new session cannot publish during cleanup. */
  private async purgeOwnerUploads(owner: string, now: number): Promise<number> {
    let removed = 0;
    for (const session of await this.openSessions(owner)) {
      if (now - session.createdAt < STALE_UPLOAD_MS) continue;
      await this.dropSession(owner, session.id);
      removed += 1;
    }

    // A restart between creating the temporary file and publishing its
    // metadata leaves no session to enumerate. Keep unknown entries intact.
    const dir = path.dirname(this.uploadPath(owner, 'probe0'));
    const names = await readdir(dir).catch(() => [] as string[]);
    const orphans = new Set(names.flatMap(name => {
      const match = /^session_([A-Za-z0-9_-]{6,64})(?:\.json\.partial)?$/.exec(name);
      return match ? [match[1]!] : [];
    }));
    const inspect = (file: string) => lstat(file).catch((e: unknown) => {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    });
    for (const id of orphans) {
      const file = this.uploadPath(owner, id);
      if (await inspect(`${file}.json`)) continue;
      const candidates = [file, `${file}.json.partial`];
      const info = await Promise.all(candidates.map(inspect));
      if (info.every(entry => !entry) || info.some(entry =>
        entry && (!entry.isFile() || entry.nlink !== 1 || now - entry.mtimeMs < STALE_UPLOAD_MS),
      )) continue;
      for (const [i, candidate] of candidates.entries()) {
        if (info[i]) await rm(candidate, { force: true });
      }
      removed += 1;
    }
    return removed;
  }

  onModuleInit(): void {
    if (process.env.NODE_ENV !== 'production') return;
    this.sweepTimer = setInterval(() => void this.purgeStaleUploads().catch(() => undefined), 3_600_000);
    this.sweepTimer.unref();
  }

  onModuleDestroy(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
  }

  /** P4.4/D-08: List user's media files with cursor pagination. */
  async list(ownerId: string, opts: { kind?: string; cursor?: string; limit?: number }): Promise<{ items: MediaListItem[]; nextCursor: string | null }> {
    // М-2 · a wrong number or kind in the address is a clear refusal, not a server error.
    if (opts.limit !== undefined && (!Number.isInteger(opts.limit) || opts.limit < 1)) throw makeError('BAD_LIMIT', 'Сколько файлов показать: целое число от 1 до 100.');
    if (opts.kind !== undefined && opts.kind !== '' && !MEDIA_KINDS.includes(opts.kind as (typeof MEDIA_KINDS)[number])) throw makeError('BAD_KIND', 'Такого вида файлов нет. Можно: картинки, GIF, видео, звук, анимация.');
    const limit = Math.min(opts.limit ?? 20, 100);
    const filters = [
      eq(schema.media.ownerId, ownerId),
      isNull(schema.media.deletedAt),
      opts.kind ? eq(schema.media.kind, opts.kind as typeof schema.media.$inferSelect.kind) : undefined,
      opts.cursor
        ? sql`${schema.media.createdAt} < (select created_at from ${schema.media} where id = ${opts.cursor})`
        : undefined,
    ].filter(Boolean) as Parameters<typeof and>;

    const rows = await this.db
      .select()
      .from(schema.media)
      .where(and(...filters))
      .orderBy(sql`${schema.media.createdAt} desc`)
      .limit(limit + 1);

    const hasMore = rows.length > limit;
    const items = rows.slice(0, limit).map(rowToListDto);
    return { items, nextCursor: hasMore ? (items[items.length - 1]?.id ?? null) : null };
  }

  /**
   * The owner's own file for the editor (a photo in a fill, a preview): the original as it was uploaded. The public
   * player gets processed files from the media domain (P4.3); this one never serves anybody but the owner.
   */
  async fileOf(ownerId: string, mediaId: string): Promise<{ path: string; mime: string }> {
    const [row] = await this.db
      .select({ mime: schema.media.mime, status: schema.media.status, storagePrefix: schema.media.storagePrefix, variants: schema.media.variants })
      .from(schema.media)
      .where(and(eq(schema.media.id, mediaId), eq(schema.media.ownerId, ownerId), isNull(schema.media.deletedAt)));
    if (!row || row.status === 'BLOCKED' || row.status === 'REJECTED') throw makeError('NOT_FOUND', 'Медиафайл не найден');
    return { path: this.storage.getPath(servedKey(ownerId, mediaId, row.variants, row.storagePrefix)), mime: row.mime };
  }

  /** P4.4/D-08: Delete media — block if in use unless confirm=true. */
  async delete(
    ownerId: string,
    mediaId: string,
    confirm: boolean,
  ): Promise<{ deleted: boolean; usages: MediaUsage[] }> {
    const [row] = await this.db
      .select({ id: schema.media.id, storagePrefix: schema.media.storagePrefix, variants: schema.media.variants })
      .from(schema.media)
      .where(and(eq(schema.media.id, mediaId), eq(schema.media.ownerId, ownerId), isNull(schema.media.deletedAt)));
    if (!row) throw makeError('NOT_FOUND', 'Медиафайл не найден');

    const usages = await this.findUsages(mediaId, ownerId);
    if (usages.length > 0 && !confirm) {
      return { deleted: false, usages };
    }

    const [removed] = await this.db.update(schema.media).set({ deletedAt: new Date() })
      .where(and(eq(schema.media.id, mediaId), eq(schema.media.ownerId, ownerId), isNull(schema.media.deletedAt)))
      .returning({ held: schema.media.legalHold });
    if (!removed) throw makeError('NOT_FOUND', 'Медиафайл не найден');
    // Remove the listing, but retain the bytes until the hold is lifted and retention runs.
    if (removed.held) return { deleted: true, usages: [] };
    // Вместе с исходником уходят перекодированный файл и его варианты по ширине (лежат рядом, имя начинается с id).
    const prefix = mediaStoragePrefix(ownerId, row.storagePrefix);
    const keys = new Set<string>([`${prefix}/${mediaId}`, servedKey(ownerId, mediaId, row.variants, row.storagePrefix)]);
    for (const v of Object.values((row.variants ?? {}))) {
      if (typeof v !== 'string') continue;
      const name = path.basename(v);
      if (name === mediaId || name.startsWith(`${mediaId}.`) || name.startsWith(`${mediaId}_`)) keys.add(`${prefix}/${name}`);
    }
    for (const key of keys) await this.storage.delete(key);

    return { deleted: true, usages: [] };
  }

  private async findUsages(mediaId: string, ownerId: string): Promise<MediaUsage[]> {
    const usages: MediaUsage[] = [];

    const themes = await this.db
      .select({ id: schema.themes.id, name: schema.themes.name })
      .from(schema.themes)
      .where(and(eq(schema.themes.coverMediaId, mediaId), isNull(schema.themes.deletedAt)));
    for (const t of themes) usages.push({ kind: 'theme', id: t.id, name: t.name });

    const tmpl = await this.db
      .select({ id: schema.templates.id, name: schema.templates.name })
      .from(schema.templates)
      .where(and(eq(schema.templates.coverMediaId, mediaId), isNull(schema.templates.deletedAt)));
    for (const t of tmpl) usages.push({ kind: 'template', id: t.id, name: t.name });

    const lib = await this.db
      .select({ id: schema.libraryItems.id, title: schema.libraryItems.title })
      .from(schema.libraryItems)
      .where(and(eq(schema.libraryItems.mediaId, mediaId), eq(schema.libraryItems.active, true)));
    for (const t of lib) usages.push({ kind: 'library_item', id: t.id, name: t.title });

    // ADR-133 · the draft or the published version of a project refers to the file anywhere in its document (a block, a fill, a meme,
    // a transition, the preview picture): an id is 16 safe characters, so the quoted id in the JSON is the reference.
    const quoted = `%"${mediaId}"%`;
    const projects = await this.db
      .selectDistinct({ id: schema.projects.id, title: schema.projects.title })
      .from(schema.projects)
      .innerJoin(schema.projectVersions, sql`${schema.projectVersions.id} in (${schema.projects.draftVersionId}, ${schema.projects.publishedVersionId})`)
      .where(and(eq(schema.projects.ownerId, ownerId), isNull(schema.projects.deletedAt), sql`${schema.projectVersions.document}::text like ${quoted}`));
    for (const p of projects) usages.push({ kind: 'project', id: p.id, name: p.title });

    const elements = await this.db
      .select({ id: schema.savedElements.id, name: schema.savedElements.name })
      .from(schema.savedElements)
      .where(and(eq(schema.savedElements.ownerId, ownerId), isNull(schema.savedElements.deletedAt), sql`(${schema.savedElements.coverMediaId} = ${mediaId} or ${schema.savedElements.fragment}::text like ${quoted})`));
    for (const e of elements) usages.push({ kind: 'element', id: e.id, name: e.name });

    return usages;
  }

  /** D-07 · «о лимитах»: the upload that takes the storage past 80 % or 95 % of the plan — one message in the cabinet. */
  private async tellStorage(ownerId: string, usedBefore: number, fileBytes: number, limitBytes: number): Promise<void> {
    const notice = storageNotice(usedBefore, usedBefore + fileBytes, limitBytes);
    if (notice && this.notices) await this.notices.notify({ userId: ownerId, kind: notice.kind, title: notice.title, body: notice.body }).catch(() => undefined);
  }

  /**
   * М-3 · the quota is checked and the row written in one transaction under a lock per owner: two uploads at the same moment
   * are counted one after the other, so together they cannot pass the plan's storage. A file that does not fit is removed.
   */
  private async insertWithinQuota(ownerId: string, values: typeof schema.media.$inferInsert, filePath: string): Promise<{ row: typeof schema.media.$inferSelect; used: number }> {
    const limits = await this.entitlements.limitsOf(ownerId);
    try {
      return await this.db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'media-quota:' + ownerId}))`);
        const [result] = await tx
          .select({ total: sum(schema.media.bytes) })
          .from(schema.media)
          .where(and(eq(schema.media.ownerId, ownerId), isNull(schema.media.deletedAt)));
        const used = Number(result?.total ?? 0);
        checkStorageQuota(used, values.bytes, limits);
        const [row] = await tx.insert(schema.media).values(values).returning();
        if (!row) throw new Error('Запись медиафайла не создана');
        return { row, used };
      });
    } catch (e) {
      await rm(filePath, { force: true });
      if (e instanceof QuotaError) throw makeError(e.code, e.message);
      throw e;
    }
  }

  /** The bytes already taken; throws when this file does not fit. */
  private async checkQuota(
    ownerId: string, fileBytes: number, db: Pick<Db, 'select'> = this.db, limits?: Parameters<typeof checkStorageQuota>[2],
  ): Promise<number> {
    const [result] = await db
      .select({ total: sum(schema.media.bytes) })
      .from(schema.media)
      .where(and(eq(schema.media.ownerId, ownerId), isNull(schema.media.deletedAt)));
    const used = Number(result?.total ?? 0);
    try {
      checkStorageQuota(used, fileBytes, limits ?? await this.entitlements.limitsOf(ownerId));
    } catch (e) {
      if (e instanceof QuotaError) throw makeError(e.code, e.message);
      throw e;
    }
    return used;
  }
}

const MEDIA_KINDS = ['IMAGE', 'GIF', 'VIDEO', 'AUDIO', 'LOTTIE'] as const;

function makeError(code: string, message: string): HttpException {
  const body = { error: { code, message } };
  if (code === 'NOT_FOUND') return new NotFoundException(body);
  if (code === 'QUOTA_EXCEEDED') return new HttpException(body, 402);
  return new BadRequestException(body);
}

function rowToDto(row: typeof schema.media.$inferSelect): UploadedMediaDto {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    mime: row.mime,
    bytes: row.bytes,
    width: row.width,
    height: row.height,
    durationMs: row.durationMs,
    createdAt: row.createdAt,
  };
}

function rowToListDto(row: typeof schema.media.$inferSelect): MediaListItem {
  return { ...rowToDto(row), variants: row.variants ?? {} };
}

/** TS-25: a Lottie file is at most 5 МБ (the same limit as in `entitlements.ts`). */
const LOTTIE_MAX_BYTES = 5 * 1024 * 1024;
const MAX_OPEN_UPLOADS = 3;
const STALE_UPLOAD_MS = 24 * 3_600_000;

/** The first `bytes` of a file. */
async function readHead(file: string, bytes: number): Promise<Buffer> {
  const handle = await open(file, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buf, 0, bytes, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** SHA-256 of a file read as a stream (a large video is never held in memory). */
function sha256OfFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file).on('data', (c) => hash.update(c)).on('end', () => resolve(hash.digest('hex'))).on('error', reject);
  });
}

function computeSha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}
