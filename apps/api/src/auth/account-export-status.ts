import { schema, type DbHandle } from '@blokum/db';
import { and, eq, inArray, or } from 'drizzle-orm';
import { lockExportOwner } from './account-export-session.js';

// Internal read model only. Same owner/session snapshot for READY and status.
// A tracked identifier is never an ownership credential.
export async function getAccountExportStatus(
  { db }: Pick<DbHandle, 'db'>, token: string, jobId?: string,
) {
  return db.transaction(async (tx) => {
    const owner = await lockExportOwner(tx, token, 'share');
    if (!owner) return null;
    const { sessions, users, accountExportJobs: jobs } = schema;
    const tracked = jobId === undefined
      ? inArray(jobs.status, ['QUEUED', 'RUNNING'])
      : eq(jobs.id, /^[A-Za-z0-9_-]{16}$/.test(jobId) ? jobId : '');
    const rows = await tx.select({ id: jobs.id, status: jobs.status }).from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .leftJoin(jobs, and(eq(jobs.ownerId, users.id), or(eq(jobs.status, 'READY'), tracked)))
      .where(owner.authorized);
    if (!rows.length) return null;
    const readyId = rows.find((row) => row.status === 'READY')?.id ?? null;
    const requested = jobId === undefined
      ? rows.find((row) => row.status === 'QUEUED' || row.status === 'RUNNING')
      : rows.find((row) => row.id === jobId);
    return {
      readyId,
      job: requested?.id && requested.status ? { id: requested.id, status: requested.status } : null,
    };
  });
}
