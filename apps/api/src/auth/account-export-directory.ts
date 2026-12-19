import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, realpath } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';
import type { schema } from '@blokum/db';
import { SAFE_ALPHABET } from '@blokum/schema';

type Registration = Readonly<Pick<typeof schema.accountExportAttempts.$inferSelect, 'jobId' | 'generation' | 'directoryId'>>;
const directoryFlags = constants.O_DIRECTORY | constants.O_RDONLY | constants.O_NOFOLLOW;

/**
 * Provision once under a trusted, stable, non-served POSIX root. Caller supplies a
 * committed registry row and must fence creators against revocation and GC.
 * The permanent empty reservation burns the UUID before mkdir. EEXIST or any
 * interruption means fail closed: never adopt, repair or remove an existing path.
 * A receipt identifies the new directory only. It grants no write or cleanup rights.
 */
export async function reserveExportDirectory(root: string, { directoryId, jobId, generation }: Registration) {
  if (typeof directoryId !== 'string' || directoryId.length !== 36
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(directoryId)
    || typeof jobId !== 'string' || jobId.length !== 16 || [...jobId].some((c) => !SAFE_ALPHABET.includes(c))
    || !Number.isInteger(generation) || generation < 1 || generation > 2_147_483_647) {
    throw new Error('Invalid export registration');
  }
  if (resolve(root) !== root || basename(root) !== 'account-exports'
    || root.split(sep).some((s) => ['media', 'blokum-media', 'web', 'public'].includes(s))
    || await realpath(root) !== root) throw new Error('Invalid private root');

  const parent = await open(root, directoryFlags);
  try {
    const info = await parent.stat();
    if (info.uid !== process.geteuid?.() || (info.mode & 0o7777) !== 0o700) throw new Error('Unsafe private root');
    const path = join(root, directoryId);
    const occupied = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (occupied) throw new Error('Occupied export directory');
    const marker = await open(join(root, `.${directoryId}.reserved`),
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
    try {
      await marker.chmod(0o600);
      await marker.sync();
    } finally {
      await marker.close();
    }
    await parent.sync();

    await mkdir(path, { mode: 0o700 });
    // Only the exclusive creator can reach chmod. Restore bits lost to a strict umask.
    await chmod(path, 0o700);
    const child = await open(path, directoryFlags);
    try {
      const dir = await child.stat({ bigint: true });
      if (dir.uid !== BigInt(info.uid) || (dir.mode & 0o7777n) !== 0o700n) throw new Error('Unsafe export directory');
      await child.sync();
      await parent.sync();
      return { jobId, generation, directoryId, dev: dir.dev, ino: dir.ino };
    } finally {
      await child.close();
    }
  } finally {
    await parent.close();
  }
}
