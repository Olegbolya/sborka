import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, rmdir, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { reserveExportDirectory } from '../src/auth/account-export-directory.js';

const row = { jobId: 'abcdefghjkmnpqrs', generation: 1, directoryId: randomUUID() };
let base: string;
let root: string;
let path: string;
let marker: string;
beforeEach(async () => {
  base = await mkdtemp(join(await realpath(tmpdir()), 'namespace-test-'));
  root = join(base, 'account-exports');
  await mkdir(root, { mode: 0o700 });
  path = join(root, row.directoryId);
  marker = join(root, '.' + row.directoryId + '.reserved');
});
afterEach(async () => { await rm(base, { recursive: true, force: true }); });

it('создаёт один каталог при гонке и не заменяет inode при повторе', async () => {
  const results = await Promise.allSettled([reserveExportDirectory(root, row), reserveExportDirectory(root, row)]);
  const successes = results.filter((r) => r.status === 'fulfilled');
  expect(successes).toHaveLength(1);
  const info = await stat(path, { bigint: true });
  expect(successes[0]!.value).toEqual({ ...row, dev: info.dev, ino: info.ino });
  await expect(reserveExportDirectory(root, row)).rejects.toThrow();
  expect((await stat(path, { bigint: true })).ino).toBe(info.ino);
  expect(await readdir(path)).toEqual([]);
});

it('после перезапуска и удаления каталога не создаёт его заново', async () => {
  execFileSync(process.execPath, ['--experimental-transform-types', '--input-type=module', '-e', `
    import { reserveExportDirectory } from './src/auth/account-export-directory.ts';
    process.umask(0o777);
    await reserveExportDirectory(process.argv[1], JSON.parse(process.argv[2]));
  `, root, JSON.stringify(row)], { cwd: new URL('../', import.meta.url), env: {} });
  expect((await stat(path)).mode & 0o7777).toBe(0o700);
  expect((await stat(marker)).mode & 0o7777).toBe(0o600);
  await expect(reserveExportDirectory(root, row)).rejects.toThrow();
  await rmdir(path);
  await expect(reserveExportDirectory(root, row)).rejects.toMatchObject({ code: 'EEXIST' });
  await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('отвергает неверный UUID, поколение и подмену корня', async () => {
  for (const directoryId of ['../escape', row.directoryId + '\n', row.directoryId.toUpperCase(), '0'.repeat(36)]) {
    await expect(reserveExportDirectory(root, { ...row, directoryId })).rejects.toThrow('Invalid export registration');
  }
  await expect(reserveExportDirectory(root, { ...row, generation: 0 })).rejects.toThrow();
  await symlink(base, join(base, 'alias'));
  await expect(reserveExportDirectory(join(base, 'alias', 'account-exports'), row)).rejects.toThrow();
  await chmod(root, 0o755);
  await expect(reserveExportDirectory(root, row)).rejects.toThrow();
  expect(await readdir(root)).toEqual([]);
});

it.each(['directory', 'file', 'symlink', 'marker'])('не принимает посторонний объект %s', async (kind) => {
  const outside = join(base, 'outside');
  await writeFile(outside, 'untouched');
  if (kind === 'directory') await mkdir(path, { mode: 0o700 });
  if (kind === 'file') await writeFile(path, 'foreign');
  if (kind === 'symlink') await symlink(outside, path);
  if (kind === 'marker') await symlink(outside, marker);
  const names = await readdir(root);
  await expect(reserveExportDirectory(root, row)).rejects.toThrow();
  expect(await readdir(root)).toEqual(names);
  expect(await readFile(outside, 'utf8')).toBe('untouched');
});
