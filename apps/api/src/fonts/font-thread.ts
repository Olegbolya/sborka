import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { type FontLicense, type FontProcessResult, processFont } from './font-processor.js';

/** The built entry of the thread (dist); while the sources run directly (the tests), there is none and the work is done in place. */
const ENTRY = new URL('./font-thread-entry.js', import.meta.url);
const THREAD_TIMEOUT_MS = 120_000;

let queue: Promise<unknown> = Promise.resolve();

function inThread(buffer: Buffer, license: FontLicense | undefined): Promise<FontProcessResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(ENTRY, { workerData: { buffer: new Uint8Array(buffer), license } });
    const timer = setTimeout(() => {
      void worker.terminate();
      reject(Object.assign(new Error('Шрифт обрабатывается слишком долго. Попробуйте файл поменьше.'), { status: 400, code: 'FONT_TOO_SLOW' }));
    }, THREAD_TIMEOUT_MS);
    worker.once('message', (m: { ok: true; result: FontProcessResult } | { ok: false; status?: number; code?: string; message: string }) => {
      clearTimeout(timer);
      void worker.terminate();
      if (m.ok) resolve({ ...m.result, woff2Buffer: Buffer.from(m.result.woff2Buffer) });
      else reject(Object.assign(new Error(m.message), { status: m.status, code: m.code }));
    });
    worker.once('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}

/**
 * Review P11.7-2, В-2 · TS-26 · a font is converted in a worker thread, one at a time: a big font no longer stops the whole API (the
 * players of participants, the boards, the payments) for seconds. The queue keeps several uploads from taking all the cores.
 */
export function processFontOffThread(buffer: Buffer, license: FontLicense | undefined): Promise<FontProcessResult> {
  const run = (): Promise<FontProcessResult> => (existsSync(fileURLToPath(ENTRY)) ? inThread(buffer, license) : processFont(buffer, license));
  const next = queue.then(run, run);
  queue = next.catch(() => undefined);
  return next;
}
