import { lstat, readdir, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { schema, type DbHandle, type Tx } from '@blokum/db';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { reserveExportDirectory } from './account-export-directory.js';
import { bindExportSlot } from './account-export-local-slot.js';

type Request = Readonly<{ ownerId: string; jobId: string; generation: number; expectedReadyId: string | null }>;
// Local Linux ext, XFS, tmpfs or a verified local overlay. Type alone cannot prove shared storage.
const supported = new Set([0xef53, 0x58465342, 0x01021994, 0x794c7630]);

// pg can emit an error while no query is pending (during filesystem I/O).
// Keep awaiting the transaction and reject even if a disconnect races COMMIT.
async function transaction<T>(pool: DbHandle['pool'], work: (tx: Tx) => Promise<T>) {
  const client = await pool.connect();
  let disconnected: Error | undefined;
  const onError = (error: Error) => { disconnected = error; };
  client.on('error', onError);
  try {
    const result = await drizzle(client, { schema }).transaction(work);
    if (disconnected) throw disconnected;
    return result;
  } finally {
    client.off('error', onError);
    client.release(disconnected);
  }
}

/**
 * Trusted provisioning must establish one local inode across all participants.
 * Never derive root or slot identity from a request. Future writers and GC must
 * take this same slot first and independently revalidate DB authority. A receipt
 * only identifies an empty directory. Any failure burns an already created marker.
 */
export async function bindExportReservation(
  { pool }: DbHandle, root: string, { dev, ino }: Readonly<{ dev: bigint; ino: bigint }>,
) {
  const withSlot = await bindExportSlot(root);
  async function verifySlot() {
    const path = join(root, '.slot-0');
    const slot = await lstat(path, { bigint: true });
    if (!slot.isFile() || slot.nlink !== 1n || slot.dev !== dev || slot.ino !== ino
      || (await lstat(root, { bigint: true })).dev !== dev || !supported.has((await statfs(path)).type)) {
      throw new Error('Unverified local export slot');
    }
  }
  await verifySlot();
  return ({ ownerId, jobId, generation, expectedReadyId }: Request) => withSlot(async () => {
    const { users, accountExportJobs: jobs, accountExportAttempts: attempts } = schema;
    const receipt = await transaction(pool, async (tx) => {
      const [owner] = await tx.select({ id: users.id }).from(users).where(and(
        eq(users.id, ownerId), eq(users.status, 'ACTIVE'), isNull(users.deletedAt),
      )).for('update');
      if (!owner) return null;
      const rows = await tx.select().from(jobs).where(and(
        eq(jobs.ownerId, ownerId), inArray(jobs.status, ['READY', 'RUNNING']),
      )).orderBy(jobs.id).for('update');
      const active = rows.find((row) => row.status === 'RUNNING');
      if (!active || active.id !== jobId || active.attempts !== generation || active.expectedReadyId !== expectedReadyId
        || (rows.find((row) => row.status === 'READY')?.id ?? null) !== expectedReadyId) return null;
      const [registration] = await tx.select().from(attempts).where(and(
        eq(attempts.jobId, jobId), eq(attempts.generation, generation),
      )).for('update');
      if (!registration) return null;

      // The above rows stay locked. Only time can change on this connection.
      const live = async () => {
        const [row] = await tx.select({ id: jobs.id }).from(jobs).where(and(
          eq(jobs.id, jobId), eq(jobs.ownerId, ownerId), eq(jobs.attempts, generation), eq(jobs.status, 'RUNNING'),
          sql`${jobs.leaseUntil} > clock_timestamp() AND ${jobs.prepareUntil} > clock_timestamp()`,
        ));
        return !!row;
      };
      await verifySlot();
      if (!await live()) return null;
      if (registration.directoryDev !== null) throw new Error('Occupied export directory');
      const result = await reserveExportDirectory(root, registration);
      await verifySlot();
      // Evidence of this one creation only. Inodes can be recycled. Never infer
      // ownership or permission to write/delete from a later stat or this pair.
      const path = join(root, registration.directoryId);
      const dir = await lstat(path, { bigint: true });
      if (!dir.isDirectory() || dir.dev !== result.dev || dir.ino !== result.ino
        || dir.dev !== dev || (dir.mode & 0o7777n) !== 0o700n || (await readdir(path)).length !== 0) {
        throw new Error('Export directory changed');
      }
      if (!await live()) throw new Error('Export lease expired during reservation');
      const [saved] = await tx.update(attempts).set({
        directoryDev: result.dev.toString(), directoryIno: result.ino.toString(),
      }).where(and(eq(attempts.jobId, jobId), eq(attempts.generation, generation),
        eq(attempts.directoryId, result.directoryId), isNull(attempts.directoryDev), isNull(attempts.directoryIno),
      )).returning({ id: attempts.directoryId });
      if (!saved || !await live()) throw new Error('Export receipt not confirmed');
      return result;
    });
    await verifySlot();
    return receipt;
  });
}
