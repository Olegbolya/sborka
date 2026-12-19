import { constants } from 'node:fs';
import { lstat, open, realpath, unlink } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';
import { SAFE_ALPHABET } from '@blokum/schema';

type Attempt = Readonly<{ jobId: string; generation: number }>;

/**
 * POSIX staging only. Provision a dedicated non-served directory under trusted,
 * stable parents. No untrusted writers (including same-uid path swaps).
 * The caller must serialize reads/removal with the writer and check DB ownership.
 * A leftover .part after a crash is never evidence of completion.
 */
export class AccountExportArtifacts {
  constructor(private readonly root: string) {}

  private async path({ jobId, generation }: Attempt) {
    if (typeof jobId !== 'string' || jobId.length !== 16 || [...jobId].some((c) => !SAFE_ALPHABET.includes(c))
      || !Number.isInteger(generation) || generation < 1 || generation > 2_147_483_647) {
      throw new Error('Invalid export attempt');
    }
    if (resolve(this.root) !== this.root || basename(this.root) !== 'account-exports'
      || this.root.split(sep).some((s) => ['media', 'blokum-media', 'web', 'public'].includes(s))
      || await realpath(this.root) !== this.root) throw new Error('Invalid export root');
    const dir = await lstat(this.root);
    if (!dir.isDirectory() || dir.uid !== process.geteuid?.() || (dir.mode & 0o7777) !== 0o700) {
      throw new Error('Unsafe export directory');
    }
    return join(this.root, `${jobId}.${generation}.part`);
  }

  async prepare(attempt: Attempt, bytes: Uint8Array): Promise<void> {
    const path = await this.path(attempt);
    const file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {
      try {
        await file.chmod(0o600);
        await file.writeFile(bytes);
        await file.sync();
      } finally {
        await file.close();
      }
    } catch (error) {
      await unlink(path);
      throw error;
    }
  }

  private async check(path: string) {
    const info = await lstat(path);
    if (!info.isFile() || info.nlink !== 1 || info.uid !== process.geteuid?.() || (info.mode & 0o7777) !== 0o600) {
      throw new Error('Unsafe export file');
    }
    return info;
  }

  async readPrepared(attempt: Attempt): Promise<Uint8Array> {
    const path = await this.path(attempt);
    const info = await this.check(path);
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const actual = await file.stat();
      if (actual.dev !== info.dev || actual.ino !== info.ino || actual.nlink !== 1) throw new Error('Export file changed');
      return await file.readFile();
    } finally {
      await file.close();
    }
  }

  async discard(attempt: Attempt): Promise<void> {
    const path = await this.path(attempt);
    try {
      await this.check(path);
      await unlink(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}
