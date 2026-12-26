import assert from 'node:assert/strict';
import { once } from 'node:events';
import { stat } from 'node:fs/promises';
import { register } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { claimAccountExport, createDb, registerAccountExportAttempt } from '@blokum/db';

// Use the repository TypeScript source without a build or a new dependency.
// Limit extension mapping to production auth modules with strip-only syntax.
register('data:text/javascript,' + encodeURIComponent(`
  export function initialize(root) { scope = root; }
  let scope;
  export function resolve(specifier, context, next) {
    if (specifier.startsWith('./') && specifier.endsWith('.js') && context.parentURL?.startsWith(scope)) {
      return next(specifier.slice(0, -3) + '.ts', context);
    }
    return next(specifier, context);
  }`), { parentURL: import.meta.url, data: new URL('../../src/auth/', import.meta.url).href });

const [{ url, root, ownerId, jobId, hold }] = await once(process, 'message');
const dbUrl = new URL(url);
assert.equal(dbUrl.protocol, 'postgresql:');
assert.equal(dbUrl.hostname, '127.0.0.1');
assert.match(dbUrl.pathname, /^\/blokum_t_[A-Za-z0-9_-]+$/);
assert.equal(dbUrl.search, '');
assert.equal(basename(root), 'account-exports');
assert.match(basename(dirname(root)), /^reservation-/);
const { bindDurablePublication, bindExportReservation, bindExportStaging } =
  await import('../../src/auth/account-export-reservation.ts');
const handle = createDb(url, { applicationName: 'export-process-test', max: 1 });
try {
  const claimed = await claimAccountExport(handle.db, ownerId, jobId);
  if (!claimed) {
    process.send({ outcome: 'not-claimed' });
  } else {
    const key = { ownerId, jobId, generation: claimed.attempts, expectedReadyId: claimed.expectedReadyId };
    assert(await registerAccountExportAttempt(handle.db, ownerId, jobId, key.generation));
    const pin = await stat(join(root, '.slot-0'), { bigint: true });
    const reserve = await bindExportReservation(handle, root, pin);
    const stage = await bindExportStaging(handle, root, pin);
    assert(await reserve(key));
    assert(await stage(key, new TextEncoder().encode('{"recovered":true}')));
    if (hold) {
      // Parent terminates this process only after staged bytes are durable.
      const disconnected = once(process, 'disconnect');
      process.send({ outcome: 'staged', generation: key.generation });
      await disconnected;
    } else {
      const publish = await bindDurablePublication(handle, root, pin);
      process.send({ outcome: await publish(key), generation: key.generation });
    }
  }
} finally {
  await handle.close();
}
if (process.connected) process.disconnect();
