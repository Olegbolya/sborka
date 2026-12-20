import type { listAccountExportCleanupCandidates } from '@blokum/db';
import type { bindExportContentCleanup } from './account-export-reservation.js';

type Candidate = Awaited<ReturnType<typeof listAccountExportCleanupCandidates>>[number];
type List = (limit: number, after?: Candidate) => Promise<ReadonlyArray<Candidate>>;
type Clean = Awaited<ReturnType<typeof bindExportContentCleanup>>;

// Manually invoked, serialized pass. The cursor is advisory and process-local;
// reaching the end resets it so transient failures and newly eligible rows retry.
export function makeAccountExportCleanupPass(list: List, clean: Clean, limit = 4) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 8) throw new RangeError('Invalid export cleanup pass limit');
  let after: Candidate | undefined;
  let running = false;
  return async (signal?: AbortSignal) => {
    if (running || signal?.aborted) return null;
    running = true;
    try {
      const summary = { considered: 0, removed: 0, empty: 0, protected: 0, failed: 0 };
      const candidates = await list(limit, after);
      if (candidates.length === 0 && !signal?.aborted) after = undefined;
      const seen = new Set<string>();
      for (const { jobId, generation } of candidates.slice(0, limit)) {
        if (signal?.aborted) break;
        const key = `${jobId}:${generation}`;
        if (seen.has(key)) continue;
        seen.add(key);
        summary.considered++;
        try {
          const outcome = await clean(jobId, generation);
          summary[outcome]++;
        } catch {
          summary.failed++;
        }
        // Advance only past attempted candidates, including refused/failed
        // ones. Do not retry the same row within this pass or starve later ones.
        after = { jobId, generation };
      }
      return summary;
    } finally {
      running = false;
    }
  };
}
