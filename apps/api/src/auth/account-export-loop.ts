import { setTimeout as delay } from 'node:timers/promises';
import type { makeAccountExportPass } from './account-export-pass.js';

type Pass = ReturnType<typeof makeAccountExportPass>;
type Wait = (intervalMs: number, signal: AbortSignal) => Promise<void>;
const wait: Wait = (intervalMs, signal) => delay(intervalMs, undefined, { signal });

// Internal loop only. No application or worker calls this automatically.
// A stop ends polling, not the current DB/file transaction. Report discovery
// failures as counts without spreading payloads or internal paths to callers.
export function makeAccountExportLoop(pass: Pass, intervalMs: number, sleep: Wait = wait) {
  if (!Number.isInteger(intervalMs) || intervalMs < 1_000 || intervalMs > 300_000) {
    throw new RangeError('Invalid export poll interval');
  }
  let running = false;
  return async (signal: AbortSignal): Promise<{ passes: number; discoveryFailures: number } | null> => {
    if (running) return null;
    running = true;
    const result = { passes: 0, discoveryFailures: 0 };
    try {
      while (!signal.aborted) {
        try {
          if (await pass(signal)) result.passes++;
        } catch {
          result.discoveryFailures++;
        }
        if (signal.aborted) break;
        try {
          await sleep(intervalMs, signal);
        } catch (error) {
          if (!signal.aborted) throw error;
        }
      }
      return result;
    } finally { running = false; }
  };
}
