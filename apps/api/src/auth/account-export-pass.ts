import type { bindSingleExportJob } from './account-export-single-job.js';

type ProcessOne = Awaited<ReturnType<typeof bindSingleExportJob>>;
type ListCandidates = (limit: number) => Promise<ReadonlyArray<{ id: string }>>;

// One manually invoked pass; no timer, retry loop, or worker registration.
export function makeAccountExportPass(list: ListCandidates, processOne: ProcessOne, limit = 4) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 8) throw new RangeError('Invalid export pass limit');
  let running = false;

  return async (signal?: AbortSignal) => {
    if (running || signal?.aborted) return null;
    running = true;
    try {
      const summary = { considered: 0, published: 0, skipped: 0, failed: 0 };
      const candidates = await list(limit);
      const seen = new Set<string>();
      for (const { id } of candidates.slice(0, limit)) {
        if (signal?.aborted) break;
        if (seen.has(id)) continue;
        seen.add(id);
        summary.considered++;
        try {
          const outcome = await processOne(id);
          if (outcome === 'published') summary.published++;
          else if (outcome === 'too-large') summary.failed++;
          else summary.skipped++;
        } catch {
          // A throw can include an ambiguous COMMIT. Never re-run or delete
          // within this pass; later discovery and cleanup reconcile DB state.
          summary.failed++;
        }
      }
      return summary;
    } finally {
      running = false;
    }
  };
}
