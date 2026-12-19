import { enqueueAccountExportInTransaction, schema, type DbHandle } from '@blokum/db';
import { eq } from 'drizzle-orm';
import { lockExportOwner } from './account-export-session.js';

// Runtime-neutral request. The caller must pass null only for an initial export;
// replacement names the exact READY the owner confirmed.
export function requestAccountExport(
  { db }: Pick<DbHandle, 'db'>, token: string, expectedReadyId: string | null,
) {
  return db.transaction(async (tx) => {
    const owner = await lockExportOwner(tx, token, 'update');
    if (!owner) return { kind: 'inactive' } as const;
    const { sessions, users } = schema;
    const result = await enqueueAccountExportInTransaction(tx, owner.id, expectedReadyId, async () => {
      const [live] = await tx.select({ id: sessions.id }).from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId)).where(owner.authorized);
      return !!live;
    });
    if ('job' in result && result.job) {
      return { kind: result.kind, job: { id: result.job.id, status: result.job.status } };
    }
    return { kind: result.kind };
  });
}
