import { copyFile, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { HttpException, Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { schema, type Db } from '@blokum/db';
import { ProjectDocument, createId } from '@blokum/schema';
import { DB } from '../tokens.js';
import { EntitlementsService } from '../entitlements/entitlements.service.js';
import { LocalStorageService, mediaStoragePrefix } from '../media/storage.js';

/** ids of the creator's own media and fonts the document refers to (`{source:'media', id}` and `{kind:'font', id}`). */
function referenced(doc: unknown): { media: Set<string>; fonts: Set<string> } {
  const media = new Set<string>();
  const fonts = new Set<string>();
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if (o.source === 'media' && typeof o.id === 'string') media.add(o.id);
      if (o.kind === 'font' && typeof o.id === 'string') fonts.add(o.id);
      Object.values(o).forEach(walk);
    }
  };
  walk(doc);
  return { media, fonts };
}

/** The document with every reference to a copied file or font pointed at the copy; references to the library stay. */
function repoint(doc: unknown, media: Map<string, string>, fonts: Map<string, string>): unknown {
  if (Array.isArray(doc)) return doc.map((v) => repoint(v, media, fonts));
  if (!doc || typeof doc !== 'object') return doc;
  const o = doc as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) out[k] = repoint(v, media, fonts);
  if (o.source === 'media' && typeof o.id === 'string' && media.has(o.id)) out.id = media.get(o.id);
  if (o.kind === 'font' && typeof o.id === 'string' && fonts.has(o.id)) out.id = fonts.get(o.id);
  return out;
}

/**
 * ADR-120, ADR-164 · the files and fonts of one owner that a document refers to, copied into the account of another (new ids, the files
 * themselves copied on disk), and the document pointed at the copies. Used by «Скопировать себе» and by a project made from a system
 * template (whose files belong to the administrator who published it). The copies count towards the storage of the new owner.
 */
@Injectable()
export class FileCopierService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly entitlements: EntitlementsService,
    private readonly storage: LocalStorageService,
  ) {}

  async bring(fromOwner: string, userId: string, source: ProjectDocument): Promise<ProjectDocument> {
    if (fromOwner === userId) return source;
    const refs = referenced(source);
    const fontRows = refs.fonts.size
      ? await this.db
          .select()
          .from(schema.fonts)
          .where(and(eq(schema.fonts.ownerId, fromOwner), inArray(schema.fonts.id, [...refs.fonts]), isNull(schema.fonts.deletedAt)))
      : [];
    // The files of the fonts are media too; they are copied with the rest.
    for (const f of fontRows) for (const style of Object.values(f.styles)) refs.media.add(style.mediaId);
    const mediaRows = refs.media.size
      ? await this.db
          .select()
          .from(schema.media)
          .where(and(eq(schema.media.ownerId, fromOwner), inArray(schema.media.id, [...refs.media]), isNull(schema.media.deletedAt)))
      : [];

    const mediaIds = new Map(mediaRows.map((m) => [m.id, createId()]));
    const fontIds = new Map(fontRows.map((f) => [f.id, createId()]));
    const result = ProjectDocument.parse(repoint(source, mediaIds, fontIds));
    if (mediaRows.length === 0 && fontRows.length === 0) return result;

    const limit = mediaRows.length > 0 ? (await this.entitlements.planOf(userId)).limits.storageBytes : 0;
    const written: string[] = [];
    try {
      await this.db.transaction(async (tx) => {
        // The copy and ordinary uploads share one quota lock for the destination account.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'media-quota:' + userId}))`);
        if (mediaRows.length > 0) {
          const adding = mediaRows.reduce((n, m) => n + m.bytes, 0);
          const [used] = await tx
            .select({ bytes: sql<string>`coalesce(sum(${schema.media.bytes}), 0)` })
            .from(schema.media)
            .where(and(eq(schema.media.ownerId, userId), isNull(schema.media.deletedAt)));
          if (Number(used?.bytes ?? 0) + adding > limit) {
            throw new HttpException({ error: { code: 'PLAN_LIMIT', message: 'В вашем хранилище не хватает места для файлов этой сборки. Освободите место или перейдите на тариф выше.' } }, 402);
          }
          for (const m of mediaRows) await this.copyFiles(mediaStoragePrefix(fromOwner, m.storagePrefix), m.id, userId, mediaIds.get(m.id)!, m.variants, written);
          await tx.insert(schema.media).values(
            mediaRows.map((m) => ({
              ...m,
              id: mediaIds.get(m.id)!,
              ownerId: userId,
              storagePrefix: null,
              variants: this.repointVariants(m.variants, mediaStoragePrefix(fromOwner, m.storagePrefix), m.id, userId, mediaIds.get(m.id)!),
              legalHold: false,
              createdAt: new Date(),
            })),
          );
        }
        if (fontRows.length > 0) {
          await tx.insert(schema.fonts).values(
            fontRows.map((f) => ({
              ...f,
              id: fontIds.get(f.id)!,
              ownerId: userId,
              styles: Object.fromEntries(Object.entries(f.styles).map(([k, v]) => [k, { ...v, mediaId: mediaIds.get(v.mediaId) ?? v.mediaId }])),
              createdAt: new Date(),
            })),
          );
        }
      });
    } catch (e) {
      await Promise.allSettled(written.map((file) => rm(file, { force: true })));
      throw e;
    }
    return result;
  }

  /** The stored files of one media item (the source, the re-encoded file and its width variants) under the new owner and id. */
  private async copyFiles(fromOwner: string, fromId: string, toOwner: string, toId: string, variants: unknown, written: string[]): Promise<void> {
    const names = new Set<string>([fromId]);
    for (const v of Object.values((variants ?? {}) as Record<string, unknown>)) {
      if (typeof v !== 'string') continue;
      const name = path.basename(v);
      if (name === fromId || name.startsWith(`${fromId}.`) || name.startsWith(`${fromId}_`)) names.add(name);
    }
    await mkdir(path.dirname(this.storage.getPath(`${toOwner}/${toId}`)), { recursive: true });
    for (const name of names) {
      const target = `${toOwner}/${toId}${name.slice(fromId.length)}`;
      try {
        const file = this.storage.getPath(target);
        await copyFile(this.storage.getPath(`${fromOwner}/${name}`), file);
        written.push(file);
      } catch (e) {
        // The source of an image is deleted after re-encoding: only the files that exist are copied.
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      }
    }
  }

  /** Paths in `variants` point at the new owner's folder and the new id (same shape as the worker writes them). */
  private repointVariants(variants: unknown, fromOwner: string, fromId: string, toOwner: string, toId: string): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries((variants ?? {}) as Record<string, unknown>)) {
      if (typeof v !== 'string') {
        out[k] = v;
        continue;
      }
      const name = path.basename(v);
      if (name !== fromId && !name.startsWith(`${fromId}.`) && !name.startsWith(`${fromId}_`)) {
        out[k] = v;
        continue;
      }
      const renamed = `${toId}${name.slice(fromId.length)}`;
      out[k] = path.isAbsolute(v) ? this.storage.getPath(`${toOwner}/${renamed}`) : path.posix.join(path.posix.dirname(v).replace(fromOwner, toOwner), renamed);
    }
    return out;
  }
}
