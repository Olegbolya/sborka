import { listAccountExportCandidates, type DbHandle } from '@blokum/db';
import type { AccountService } from './account.service.js';
import { makeAccountExportLoop } from './account-export-loop.js';
import { makeAccountExportPass } from './account-export-pass.js';
import { bindSingleExportJob } from './account-export-single-job.js';

type RunnerOptions = Readonly<{
  limit?: number;
  intervalMs?: number;
  wait?: Parameters<typeof makeAccountExportLoop>[2];
}>;

// Bind only. The caller supplies a trusted local storage pin and owns the
// AbortSignal and process lifecycle; no timers or queue work start on import.
export async function bindAccountExportRunner(
  handle: DbHandle,
  account: AccountService,
  root: string,
  pin: Readonly<{ dev: bigint; ino: bigint }>,
  options: RunnerOptions = {},
) {
  const processOne = await bindSingleExportJob(handle, account, root, pin);
  const pass = makeAccountExportPass((limit) => listAccountExportCandidates(handle.db, limit), processOne, options.limit);
  return makeAccountExportLoop(pass, options.intervalMs ?? 10_000, options.wait);
}
