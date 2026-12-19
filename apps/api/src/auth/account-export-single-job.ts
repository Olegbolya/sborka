import { encodeExportJson } from './account-export-payload.js';
import { claimAccountExport, failAccountExportAttempt, registerAccountExportAttempt, schema, type DbHandle } from '@blokum/db';
import { eq } from 'drizzle-orm';
import type { AccountService } from './account.service.js';
import { bindDurablePublication, bindExportReservation, bindExportStaging } from './account-export-reservation.js';

// Internal manual harness only. Supply the same DB and AccountService as the
// synchronous export. No retries or compensation: an exception (including an
// ambiguous commit) leaves reconciliation to the queue and fenced cleanup.
export async function bindSingleExportJob(
  handle: DbHandle, account: AccountService, root: string, pin: Readonly<{ dev: bigint; ino: bigint }>,
) {
  const reserve = await bindExportReservation(handle, root, pin);
  const stage = await bindExportStaging(handle, root, pin);
  const publish = await bindDurablePublication(handle, root, pin);
  const { db } = handle;
  const jobs = schema.accountExportJobs;

  return async (jobId: string) => {
    // Discovery is only a hint. Claim rechecks owner and exact job under lock.
    const [hint] = await db.select({ owner: jobs.ownerId }).from(jobs).where(eq(jobs.id, jobId));
    if (!hint?.owner) return 'not-claimed' as const;
    const job = await claimAccountExport(db, hint.owner, jobId);
    if (!job?.ownerId) return 'not-claimed' as const;
    const key = { ownerId: job.ownerId, jobId: job.id, generation: job.attempts, expectedReadyId: job.expectedReadyId };
    const registered = await registerAccountExportAttempt(db, key.ownerId, key.jobId, key.generation);
    if (!registered) return 'stale' as const;

    // Neither slot nor queue locks are held for selection or serialization.
    // No request session: exportData omits isCurrent for every session.
    const data = await account.exportData(key.ownerId, '');
    if (data.profile.id !== key.ownerId || data.profile.status !== 'ACTIVE' || data.profile.deletedAt !== null) {
      return 'stale' as const;
    }
    const bytes = encodeExportJson(JSON.stringify(data, null, 2));
    if (!bytes) return await failAccountExportAttempt(db, key) ? 'too-large' as const : 'stale' as const;
    if (!await reserve(key) || !await stage(key, bytes)) return 'stale' as const;
    return publish(key);
  };
}
