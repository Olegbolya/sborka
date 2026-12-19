import { schema, type Tx } from '@blokum/db';
import { and, eq, inArray } from 'drizzle-orm';

// Call only after the same transaction has updated the owner. Preserve cleanup keys.
export async function revokeAccountExports(tx: Tx, ownerId: string): Promise<void> {
  const jobs = schema.accountExportJobs;
  const current = and(eq(jobs.ownerId, ownerId), inArray(jobs.status, ['READY', 'QUEUED', 'RUNNING']));
  await tx.select({ id: jobs.id }).from(jobs).where(current).orderBy(jobs.id).for('update');
  await tx.update(jobs).set({
    status: 'REVOKED', expectedReadyId: null, prepareUntil: null, leaseUntil: null,
  }).where(current);
}
