import type { requestAccountExport } from './account-export-request.js';
import type { getAccountExportStatus } from './account-export-status.js';

type RequestResult = Awaited<ReturnType<typeof requestAccountExport>>;
type StatusResult = Awaited<ReturnType<typeof getAccountExportStatus>>;
type Reply = Readonly<{ status: number; headers: Readonly<Record<string, string>>; body?: unknown }>;
const noStore = Object.freeze({ 'Cache-Control': 'no-store' });

function reply(status: number, body?: unknown): Reply {
  return body === undefined ? { status, headers: noStore } : { status, headers: noStore, body };
}

// Response policy only. No routes are registered here. A future adapter must
// establish the same cookie/authorization boundary and verify CSRF out of band.
export function makeAccountExportResponses(deps: Readonly<{
  request: (token: string, expectedReadyId: string | null) => Promise<RequestResult>;
  status: (token: string, jobId?: string) => Promise<StatusResult>;
  read: (token: string, jobId: string) => Promise<Uint8Array | null>;
  revoke: (token: string, jobId: string) => Promise<boolean>;
}>) {
  async function safe(work: () => Promise<Reply>): Promise<Reply> {
    try {
      return await work();
    } catch {
      return reply(503, { code: 'EXPORT_UNAVAILABLE' });
    }
  }

  return {
    request(token: string | null, expectedReadyId: string | null, csrfVerified: boolean): Promise<Reply> {
      if (!token) return Promise.resolve(reply(401));
      if (csrfVerified !== true) return Promise.resolve(reply(403));
      return safe(async () => {
        const value = await deps.request(token, expectedReadyId);
        if (value.kind === 'inactive') return reply(401);
        if (value.kind === 'conflict') return reply(409, { code: 'EXPORT_READY_CHANGED' });
        if (!('job' in value) || !value.job) return reply(503, { code: 'EXPORT_UNAVAILABLE' });
        const { id, status } = value.job;
        return reply(value.kind === 'created' ? 202 : 200, { id, status });
      });
    },
    status(token: string | null, jobId?: string): Promise<Reply> {
      if (!token) return Promise.resolve(reply(401));
      return safe(async () => {
        const value = await deps.status(token, jobId);
        if (!value) return reply(401);
        const { readyId, job } = value;
        return reply(200, { readyId, job: job ? { id: job.id, status: job.status } : null });
      });
    },
    download(token: string | null, jobId: string): Promise<Reply> {
      if (!token) return Promise.resolve(reply(401));
      return safe(async () => {
        const bytes = await deps.read(token, jobId);
        if (!bytes) return reply(404);
        return {
          status: 200,
          headers: {
            ...noStore,
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': 'attachment; filename="blokum-export.json"',
            'X-Content-Type-Options': 'nosniff',
          },
          body: bytes,
        };
      });
    },
    remove(token: string | null, jobId: string, csrfVerified: boolean): Promise<Reply> {
      if (!token) return Promise.resolve(reply(401));
      if (csrfVerified !== true) return Promise.resolve(reply(403));
      return safe(async () => await deps.revoke(token, jobId) ? reply(204) : reply(404));
    },
  };
}
