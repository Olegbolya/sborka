import { publishAccountExport, type Db } from '@blokum/db';
import type { AccountExportArtifacts } from './account-export-artifact.js';

type Prepared = Awaited<ReturnType<AccountExportArtifacts['prepare']>>;
type Publication = Parameters<typeof publishAccountExport>[1];

/**
 * Internal only. Use the trusted private store that prepared the closed file before locking.
 * Never unlink on error: COMMIT may have succeeded. Retry the same attempt to reconcile.
 * Orphan GC, lifecycle revocation, worker, routes and UI are separate integration steps.
 */
export function publishPreparedExport(
  db: Db, store: AccountExportArtifacts, publication: Publication, prepared: Prepared,
) {
  const { jobId, generation, dev, ino } = prepared;
  return publishAccountExport(db, publication, async (locked) => {
    if (locked.jobId !== jobId || locked.generation !== generation) throw new Error('Export attempt mismatch');
    // Await both directory syncs before attesting. A timeout race would release locks early.
    await store.promote({ jobId, generation, dev, ino });
    return { jobId, generation, durable: true };
  });
}
