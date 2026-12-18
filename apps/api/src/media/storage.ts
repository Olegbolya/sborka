import { createWriteStream } from 'node:fs';
import { mkdir, unlink, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/** P4.3: Storage interface — works with local disk now; S3 swap-in later. */
export interface StorageService {
  /** Save a stream to key; returns the absolute path. */
  save(stream: Readable, key: string): Promise<string>;
  /** Absolute path for a stored key. */
  getPath(key: string): string;
  /** Delete a stored key (no-op if missing). */
  delete(key: string): Promise<void>;
  /** Atomic move (same volume). */
  move(from: string, to: string): Promise<void>;
  /** Create necessary parent dirs for key. */
  ensureDir(key: string): Promise<void>;
}

/**
 * Ключ файла, который отдаётся людям. Загруженный файл лежит как `<владелец>/<id>`, но после проверки фоновая задача
 * перекодирует картинку (WebP/JPEG), кладёт её рядом как `<id>.webp` и удаляет исходник — тогда отдавать нужно именно
 * перекодированный файл (`variants.original`). Берём только имя файла и только если оно начинается с id, чтобы значение из базы
 * не могло вывести за папку владельца.
 */
export function mediaStoragePrefix(ownerId: string, storedPrefix: string | null | undefined): string {
  return storedPrefix ?? ownerId;
}

export function servedKey(ownerId: string, mediaId: string, variants: unknown, storedPrefix?: string | null): string {
  const prefix = mediaStoragePrefix(ownerId, storedPrefix);
  const original = (variants as { original?: unknown } | null | undefined)?.original;
  if (typeof original === 'string') {
    const name = path.basename(original);
    if (name === mediaId || name.startsWith(`${mediaId}.`)) return `${prefix}/${name}`;
  }
  return `${prefix}/${mediaId}`;
}

export class LocalStorageService implements StorageService {
  constructor(private readonly baseDir: string) {}

  getPath(key: string): string {
    // ASVS V12.3.1, V5.3.9: a key never leaves the storage folder, whatever it is made of.
    const full = path.resolve(this.baseDir, key);
    if (full !== path.resolve(this.baseDir) && !full.startsWith(path.resolve(this.baseDir) + path.sep)) throw new Error('Путь вне хранилища');
    return full;
  }

  async ensureDir(key: string): Promise<void> {
    await mkdir(path.dirname(this.getPath(key)), { recursive: true });
  }

  async save(stream: Readable, key: string): Promise<string> {
    const filePath = this.getPath(key);
    await mkdir(path.dirname(filePath), { recursive: true });
    const dest = createWriteStream(filePath);
    await pipeline(stream, dest);
    return filePath;
  }

  async delete(key: string): Promise<void> {
    try {
      await unlink(this.getPath(key));
    } catch (e: unknown) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }

  async move(from: string, to: string): Promise<void> {
    await mkdir(path.dirname(to), { recursive: true });
    await rename(from, to);
  }
}

/** Returns a file size for an existing path (bytes). */
export async function fileBytes(filePath: string): Promise<number> {
  const s = await stat(filePath);
  return s.size;
}

/** Saves a Buffer to the storage service under the given key. */
export async function saveBuffer(storage: StorageService, buffer: Buffer, key: string): Promise<string> {
  return storage.save(Readable.from(buffer), key);
}
