import { spawn } from 'node:child_process';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';

function verify(info: BigIntStats, directory: boolean, pinned?: BigIntStats) {
  if (info.uid !== BigInt(process.geteuid!()) || (info.mode & 0o7777n) !== (directory ? 0o700n : 0o600n)
    || (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1n || info.size !== 0n)
    || (pinned && (info.dev !== pinned.dev || info.ino !== pinned.ino || info.birthtimeNs !== pinned.birthtimeNs))) {
    throw new Error('Unsafe or replaced export slot');
  }
}

/**
 * Trusted deployment configuration only. A single pre-provisioned local Linux slot
 * shared by every participant. Root, ancestors and inode must remain stable even
 * across restarts. Advisory only. Acquire before DB locks and await all I/O in work.
 */
export async function bindExportSlot(privateRoot: string) {
  if (process.platform !== 'linux' || !process.geteuid) throw new Error('Linux export slot required');
  if (resolve(privateRoot) !== privateRoot || basename(privateRoot) !== 'account-exports'
    || await realpath(privateRoot) !== privateRoot) throw new Error('Invalid export root');
  const path = join(privateRoot, '.slot-0');
  const root = await lstat(privateRoot, { bigint: true });
  verify(root, true);
  const pinned = await lstat(path, { bigint: true });
  verify(pinned, false);

  async function checkNames() {
    if (await realpath(privateRoot) !== privateRoot) throw new Error('Invalid export root');
    verify(await lstat(privateRoot, { bigint: true }), true, root);
    verify(await lstat(path, { bigint: true }), false, pinned);
  }

  return async function withSlot<T>(work: () => Promise<T>, waitMs = 2000): Promise<T> {
    if (!Number.isInteger(waitMs) || waitMs < 1 || waitMs > 10_000) throw new RangeError('Invalid slot timeout');
    const deadline = performance.now() + waitMs;
    await checkNames();
    const fd = await open(path, constants.O_RDWR | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    try {
      verify(await fd.stat({ bigint: true }), false, pinned);
      const remaining = Math.floor(deadline - performance.now());
      if (remaining < 1) throw new Error('Export slot timeout');
      // FD 3 is a duplicate of the same open file description. Only the helper
      // has a timeout. Its successful exit leaves the lock held by our handle.
      const helper = spawn('/usr/bin/flock', ['-x', '-E', '73', '-w', (remaining / 1000).toFixed(3), '3'], {
        shell: false, env: {}, stdio: ['ignore', 'ignore', 'ignore', fd.fd],
        timeout: remaining + 500, killSignal: 'SIGKILL',
      });
      await once(helper, 'close');
      const { exitCode: code, signalCode: signal } = helper;
      if (code === 73) throw new Error('Export slot busy');
      if (signal || code !== 0) throw new Error('Export slot helper failed');
      await checkNames();
      verify(await fd.stat({ bigint: true }), false, pinned);
      if (performance.now() >= deadline) throw new Error('Export slot timeout');
      return await work();
    } finally {
      await fd.close();
    }
  };
}
