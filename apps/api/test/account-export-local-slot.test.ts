import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmod, link, mkdir, mkdtemp, open, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindExportSlot } from '../src/auth/account-export-local-slot.js';

describe.skipIf(process.platform !== 'linux')('локальный слот выгрузки', () => {
  let base: string;
  let root: string;
  let path: string;
  beforeEach(async () => {
    base = await mkdtemp(join(await realpath(tmpdir()), 'slot-test-'));
    root = join(base, 'account-exports');
    await mkdir(root, { mode: 0o700 });
    path = join(root, '.slot-0');
    await writeFile(path, '', { mode: 0o600, flag: 'wx' });
  });
  afterEach(async () => { await rm(base, { recursive: true, force: true }); });

  async function probe() {
    const fd = await open(path, 'r+');
    try {
      return spawnSync('/usr/bin/flock', ['-n', '-E', '73', '3'], {
        stdio: ['ignore', 'ignore', 'ignore', fd.fd], timeout: 2000, env: {},
      }).status;
    } finally { await fd.close(); }
  }

  it('держит слот после выхода helper до завершения callback, включая исключение', async () => {
    const run = await bindExportSlot(root);
    await expect(run(async () => {
      expect(await probe()).toBe(73);
      const forbidden = vi.fn(() => Promise.resolve());
      await expect(run(forbidden, 250)).rejects.toThrow('slot busy');
      expect(forbidden).not.toHaveBeenCalled();
      expect(await probe()).toBe(73);
      throw new Error('synthetic I/O failure');
    })).rejects.toThrow('synthetic I/O failure');
    expect(await probe()).toBe(0);
  });

  it('две копии Node конкурируют, после SIGKILL держателя слот доступен', async () => {
    const run = await bindExportSlot(root);
    const child = spawn(process.execPath, ['--experimental-transform-types', '--input-type=module', '-e', `
      import { bindExportSlot } from './src/auth/account-export-local-slot.ts';
      const run = await bindExportSlot(process.argv[1]);
      await run(async () => {
        process.send('held');
        await new Promise(resolve => process.once('message', resolve));
      });
    `, root], {
      cwd: new URL('../', import.meta.url), env: {}, stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      timeout: 12000, killSignal: 'SIGKILL',
    });
    const exit = once(child, 'exit');
    try {
      const [message] = await once(child, 'message', { signal: AbortSignal.timeout(6000) });
      expect(message).toBe('held');
      expect(await probe()).toBe(73);
      const callback = vi.fn(() => Promise.resolve('acquired'));
      await expect(run(callback, 300)).rejects.toThrow('slot busy');
      expect(callback).not.toHaveBeenCalled();
      child.kill('SIGKILL');
      expect(await exit).toEqual([null, 'SIGKILL']);
      expect(await run(callback)).toBe('acquired');
      expect(callback).toHaveBeenCalledTimes(1);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exit;
    }
  }, 15000);

  it.each(['missing', 'replacement', 'symlink', 'hardlink', 'directory', 'mode', 'root'])('отказ при %s', async (kind) => {
    const run = await bindExportSlot(root);
    const other = join(base, 'other');
    if (kind === 'missing') await unlink(path);
    if (kind === 'replacement') {
      await rename(path, other);
      await writeFile(path, '', { mode: 0o600 });
    }
    if (kind === 'symlink') {
      await rename(path, other);
      await symlink(other, path);
    }
    if (kind === 'hardlink') await link(path, other);
    if (kind === 'directory') {
      await unlink(path);
      await mkdir(path);
    }
    if (kind === 'mode') await chmod(path, 0o644);
    if (kind === 'root') await chmod(root, 0o755);
    const forbidden = vi.fn(() => Promise.resolve());
    await expect(run(forbidden)).rejects.toThrow();
    expect(forbidden).not.toHaveBeenCalled();
    if (kind !== 'replacement') await expect(bindExportSlot(root)).rejects.toThrow();
  });
});
