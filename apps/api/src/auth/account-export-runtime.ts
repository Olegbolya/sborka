import type { DbHandle } from '@blokum/db';
import type { AccountService } from './account.service.js';
import { requestAccountExport } from './account-export-request.js';
import { bindReadyExportRead } from './account-export-reservation.js';
import { makeAccountExportResponses } from './account-export-responses.js';
import { revokeReadyExport } from './account-export-revoke.js';
import { bindAccountExportRunner } from './account-export-runner.js';
import { getAccountExportStatus } from './account-export-status.js';

// Bind both consumers to the same operator-provided root and inode. This does
// not register HTTP routes, start polling, provision storage, or close the DB.
export async function bindAccountExportRuntime(
  handle: DbHandle,
  account: AccountService,
  storage: Readonly<{ root: string; pin: Readonly<{ dev: bigint; ino: bigint }> }>,
  options?: Parameters<typeof bindAccountExportRunner>[4],
) {
  const { root, pin } = storage;
  const read = await bindReadyExportRead(handle, root, pin);
  const run = await bindAccountExportRunner(handle, account, root, pin, options);
  const responses = makeAccountExportResponses({
    request: (token, expectedReadyId) => requestAccountExport(handle, token, expectedReadyId),
    status: (token, jobId) => getAccountExportStatus(handle, token, jobId),
    read,
    revoke: (token, jobId) => revokeReadyExport(handle, token, jobId),
  });
  return { run, responses };
}
