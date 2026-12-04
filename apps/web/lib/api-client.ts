import { REQUEST_ID_HEADER } from '@blokum/observability';

/** Address of the API for server-side calls (same machine, docs/02-ARCHITECTURE.md §3). */
export const API_INTERNAL_URL = process.env.API_INTERNAL_URL ?? `http://127.0.0.1:${process.env.API_PORT ?? 3100}`;

/**
 * Server-side call to the API that keeps the request id of the incoming page request,
 * so web, API and worker logs of one user action share the same id.
 */
export async function apiFetch(path: string, init: RequestInit & { requestId?: string | null } = {}): Promise<Response> {
  const { requestId, headers, ...rest } = init;
  const h = new Headers(headers);
  if (requestId) h.set(REQUEST_ID_HEADER, requestId);
  if (!h.has('accept')) h.set('accept', 'application/json');
  const url = new URL(path.startsWith('/') ? path : `/${path}`, API_INTERNAL_URL);
  return fetch(url, { ...rest, headers: h, cache: 'no-store' });
}

/** Pauses between attempts while the API restarts during a release: about 11 s in all, longer than a cold start of the API. */
export const API_RESTART_WAITS_MS = [250, 500, 1000, 2000, 3000, 4000] as const;

/**
 * N-03 (release without downtime, review P11.7-3 В-5) · a server-side call that waits out a restart of the API. PM2 runs one
 * API process; while `deploy.sh` reloads it, the port is closed for a few seconds and `fetch` throws. A page made on the server
 * (the participant's `/s/…`) retries the call instead of showing an error. Any answer of the API — even an error — is returned
 * as is: only a call that did not reach the API at all is repeated.
 */
export async function apiFetchPatient(
  path: string,
  init: RequestInit & { requestId?: string | null } = {},
  opts: { call?: typeof apiFetch; wait?: (ms: number) => Promise<void>; waits?: readonly number[] } = {},
): Promise<Response> {
  const call = opts.call ?? apiFetch;
  const wait = opts.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const waits = opts.waits ?? API_RESTART_WAITS_MS;
  for (let attempt = 0; ; attempt++) {
    try {
      return await call(path, init);
    } catch (e) {
      if (attempt >= waits.length) throw e;
      await wait(waits[attempt]!);
    }
  }
}
