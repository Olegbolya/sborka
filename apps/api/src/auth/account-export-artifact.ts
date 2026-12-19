import { constants } from 'node:fs';
import { link, lstat, open, realpath, unlink } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';
import { schema, type DbHandle } from '@blokum/db';
import { eq } from 'drizzle-orm';
import { SAFE_ALPHABET } from '@blokum/schema';

type Prepared = Attempt & Readonly<{ dev: bigint; ino: bigint }>;
type Attempt = Readonly<{ jobId: string; generation: number }>;

/**
 * Private POSIX storage. Provision a dedicated non-served directory under trusted,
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

  async prepare(attempt: Attempt, bytes: Uint8Array): Promise<Prepared> {
    const key = { ...attempt };
    const path = await this.path(key);
    const file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {
      try {
        await file.chmod(0o600);
        await file.writeFile(bytes);
        await file.sync();
        const { dev, ino } = await file.stat({ bigint: true });
        return { ...key, dev, ino };
      } finally {
        await file.close();
      }
    } catch (error) {
      await unlink(path);
      throw error;
    }
  }

  private async check(path: string, links = 1) {
    const info = await lstat(path);
    if (!info.isFile() || info.nlink !== links || info.uid !== process.geteuid?.() || (info.mode & 0o7777) !== 0o600) {
      throw new Error('Unsafe export file');
    }
    return info;
  }

  /**
   * Under the caller's per-attempt lock, after prepare resolves. Never reuse an
   * attempt or its receipt after cleanup (inode numbers can be recycled).
   * link creates the private name atomically without replacement. Any failure
   * leaves DB publication forbidden. Retry with the same receipt while retained.
   */
  async promote({ jobId, generation, dev, ino }: Prepared): Promise<void> {
    const part = await this.path({ jobId, generation });
    const final = part.replace(/\.part$/, '.json');
    const verify = async (name: string, links: number) => {
      await this.check(name, links);
      const info = await lstat(name, { bigint: true });
      if (info.dev !== dev || info.ino !== ino) throw new Error('Export inode mismatch');
    };
    const dir = await open(this.root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      const source = await lstat(part).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      if (source) {
        if (source.nlink === 1) {
          await verify(part, 1);
          await link(part, final);
        }
        // Also handles interruption after link. Neither name may point elsewhere.
        await verify(part, 2);
        await verify(final, 2);
        await dir.sync();
        await unlink(part);
      }
      await verify(final, 1);
      await dir.sync();
    } finally {
      await dir.close();
    }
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

  /**
   * Only a retained prepare receipt in the same private root, never a guessed inode.
   * Use a top-level handle after commit: revocation in a caller's transaction could roll back.
   * No job deletion or generation reuse. A false result leaves all names untouched.
   */
  async cleanupOrphan({ db }: DbHandle, { jobId, generation, dev, ino }: Prepared): Promise<boolean> {
    const part = await this.path({ jobId, generation });
    const final = part.replace(/\.part$/, '.json');
    const jobs = schema.accountExportJobs;
    return db.transaction(async (tx) => {
      // Unlocked hint only. Recheck after locking owner -> job, as in publication.
      const [hint] = await tx.select({ owner: jobs.ownerId }).from(jobs).where(eq(jobs.id, jobId));
      if (!hint) return false;
      if (hint.owner !== null) {
        const [owner] = await tx.select({ id: schema.users.id }).from(schema.users)
          .where(eq(schema.users.id, hint.owner)).for('update');
        if (!owner) return false;
      }
      const [job] = await tx.select().from(jobs).where(eq(jobs.id, jobId)).for('update');
      if (!job || job.ownerId !== hint.owner || generation > job.attempts) return false;
      // FK SET NULL is irreversible (0057). Never take an owner lock after this point.
      if (job.ownerId === null && job.status !== 'REVOKED') return false;
      if (generation === job.attempts && job.status !== 'REVOKED' && job.status !== 'FAILED') return false;

      const inspect = (path: string) => lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      const staged = await inspect(part);
      const saved = await inspect(final);
      const links = staged && saved ? 2n : 1n;
      // Validate both names before removing either. Two names are valid only for
      // the exact link/unlink interruption of this attempt, with no third link.
      for (const entry of [staged, saved]) {
        if (entry && (!entry.isFile() || entry.dev !== dev || entry.ino !== ino || entry.nlink !== links
          || entry.uid !== BigInt(process.geteuid!()) || (entry.mode & 0o7777n) !== 0o600n)) {
          throw new Error('Unsafe export cleanup');
        }
      }
      const dir = await open(this.root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      try {
        if (staged) await unlink(part);
        if (saved) await unlink(final);
        await dir.sync();
      } finally {
        await dir.close();
      }
      return true;
    });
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
