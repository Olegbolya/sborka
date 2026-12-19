import { schema, type DbHandle, type Tx } from '@blokum/db';
import { and, eq, inArray, or } from 'drizzle-orm';
import { lockExportOwner } from './account-export-session.js';

// Call only after the same transaction has updated the owner. Preserve cleanup keys.
export async function revokeAccountExports(tx: Tx, ownerId: string): Promise<void> {
  const jobs = schema.accountExportJobs;
  const current = and(eq(jobs.ownerId, ownerId), inArray(jobs.status, ['READY', 'QUEUED', 'RUNNING']));
  await tx.select({ id: jobs.id }).from(jobs).where(current).orderBy(jobs.id).for('update');
  await tx.update(jobs).set({
    status: 'REVOKED', expectedReadyId: null, prepareUntil: null, leaseUntil: null,
  }).where(current);
}

// DB only. Never acquire a slot after locking the owner. Readers hold SHARE
// on the same owner through COMMIT. Cleanup takes its own slot after commit.
export async function revokeReadyExport({ db }: DbHandle, token: string, jobId: string) {
  if (typeof jobId !== 'string') return false;
  return db.transaction(async tx => {
    const owner = await lockExportOwner(tx, token, 'update');
    if (!owner) return false;
    const { sessions, users, accountExportJobs: jobs } = schema;
    const targets = and(eq(jobs.ownerId, owner.id), or(
      and(eq(jobs.id, jobId), eq(jobs.status, 'READY')),
      and(eq(jobs.expectedReadyId, jobId), inArray(jobs.status, ['QUEUED', 'RUNNING'])),
    ));
    const locked = await tx.select({ id: jobs.id, status: jobs.status }).from(jobs)
      .where(targets).orderBy(jobs.id).for('update');
    if (!locked.some(row => row.id === jobId && row.status === 'READY')) return false;

    // Fresh statement snapshot orders this decision against logout, just as
    // for a read. All mutable targets are locked until commit or rollback.
    const [live] = await tx.select({ id: sessions.id }).from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId)).where(owner.authorized);
    if (!live) return false;
    const changed = await tx.update(jobs).set({
      status: 'REVOKED', expectedReadyId: null, prepareUntil: null, leaseUntil: null,
    }).where(targets).returning({ id: jobs.id });
    if (changed.length !== locked.length || !changed.some(row => row.id === jobId)) {
      throw new Error('Incomplete account export revocation');
    }
    return true;
  });
}
