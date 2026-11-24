import { parentPort, workerData } from 'node:worker_threads';
import { type FontLicense, processFont } from './font-processor.js';

/** Review P11.7-2, В-2 · runs in a worker thread: the subsetting and WOFF2 compression do not stop the event loop of the API. */
const { buffer, license } = workerData as { buffer: Uint8Array; license: FontLicense | undefined };
processFont(Buffer.from(buffer), license).then(
  (result) => parentPort?.postMessage({ ok: true, result }),
  (e: unknown) => {
    const err = e as { status?: number; code?: string; message?: string };
    parentPort?.postMessage({ ok: false, status: err.status, code: err.code, message: err.message ?? 'Ошибка обработки шрифта' });
  },
);
