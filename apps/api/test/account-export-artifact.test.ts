import { execFileSync } from 'node:child_process';
import { chmod, link, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { AccountExportArtifacts } from '../src/auth/account-export-artifact.js';

const first = { jobId: 'abcdefghjkmnpqrs', generation: 1 };
const second = { ...first, generation: 2 };
const bytes = Uint8Array.of(123, 125);
let base: string;
let root: string;
let path: string;
let store: AccountExportArtifacts;

beforeEach(async () => {
  base = await mkdtemp(join(await realpath(tmpdir()), 'export-test-'));
  root = join(base, 'account-exports');
  await mkdir(root, { mode: 0o700 });
  path = join(root, `${first.jobId}.1.part`);
  store = new AccountExportArtifacts(root);
});
afterEach(async () => { await rm(base, { recursive: true, force: true }); });

it('изолирует попытки и удаляет только указанную запись', async () => {
  await store.prepare(first, bytes);
  expect((await stat(path)).mode & 0o777).toBe(0o600);
  await expect(store.prepare(first, Uint8Array.of(0))).rejects.toMatchObject({ code: 'EEXIST' });
  expect([...await store.readPrepared(first)]).toEqual([...bytes]);
  await store.prepare(second, Uint8Array.of(7));
  await store.discard(first);
  await store.discard(first);
  await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
  expect([...await store.readPrepared(second)]).toEqual([7]);
});

it('при конкурентной записи побеждает только один создатель', async () => {
  const results = await Promise.allSettled([1, 2].map((n) => store.prepare(first, Uint8Array.of(n))));
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect([...await store.readPrepared(first)]).toEqual([results[0]?.status === 'fulfilled' ? 1 : 2]);
});

it('отклоняет выход за корень, неверный алфавит и поколения', async () => {
  for (const jobId of ['../abcdefghjkmnp', first.jobId + '\n', 'a'.repeat(15), 'i'.repeat(16), '0'.repeat(16)]) {
    await expect(store.prepare({ ...first, jobId }, bytes)).rejects.toThrow('Invalid export attempt');
  }
  for (const generation of [0, -1, 1.1, NaN, Infinity, 2 ** 31]) {
    await expect(store.discard({ ...first, generation })).rejects.toThrow('Invalid export attempt');
  }
});

it('отклоняет публичный путь, подменённый родитель и открытые права', async () => {
  await symlink(base, join(base, 'alias'));
  for (const parent of ['media', 'web', 'public', 'alias']) {
    const other = new AccountExportArtifacts(join(base, parent, 'account-exports'));
    await expect(other.prepare(first, bytes)).rejects.toThrow('Invalid export root');
  }
  await chmod(root, 0o755);
  await expect(store.prepare(first, bytes)).rejects.toThrow('Unsafe export directory');
});

it('не читает, не заменяет и не удаляет ссылки', async () => {
  const outside = join(base, 'outside');
  await writeFile(outside, bytes, { mode: 0o600 });
  for (const make of [symlink, link]) {
    await make(outside, path);
    await expect(store.readPrepared(first)).rejects.toThrow('Unsafe export file');
    await expect(store.prepare(first, Uint8Array.of(0))).rejects.toMatchObject({ code: 'EEXIST' });
    await expect(store.discard(first)).rejects.toThrow('Unsafe export file');
    await unlink(path);
    expect([...await readFile(outside)]).toEqual([...bytes]);
  }
});

it('сохраняет режим 0600 при строгой маске отдельного процесса', async () => {
  execFileSync(process.execPath, ['--experimental-transform-types', '--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { stat } from 'node:fs/promises';
    import { AccountExportArtifacts } from './src/auth/account-export-artifact.ts';
    const [, root, path, jobId] = process.argv;
    const store = new AccountExportArtifacts(root);
    const attempt = { jobId, generation: 1 };
    process.umask(0o777);
    await store.prepare(attempt, Uint8Array.of(42));
    assert.equal((await stat(path)).mode & 0o7777, 0o600);
    assert.deepEqual([...await store.readPrepared(attempt)], [42]);
    await store.discard(attempt);
  `, root, path, first.jobId], { cwd: new URL('../', import.meta.url), env: {} });
  await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
});

const finalPath = (generation = 1) => join(root, `${first.jobId}.${generation}.json`);

it('переносит закрытые попытки независимо и повторяет завершённый перенос', async () => {
  const a = await store.prepare(first, bytes);
  const b = await store.prepare(second, Uint8Array.of(7));
  await Promise.all([store.promote(a), store.promote(b)]);
  await store.promote(a);
  await store.discard(first);
  expect([...await readFile(finalPath())]).toEqual([...bytes]);
  expect([...await readFile(finalPath(2))]).toEqual([7]);
  expect((await stat(finalPath(), { bigint: true })).ino).toBe(a.ino);
  await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('после прерывания между link и unlink снимает только проверенное временное имя', async () => {
  const a = await store.prepare(first, bytes);
  await link(path, finalPath());
  await expect(store.discard(first)).rejects.toThrow('Unsafe export file');
  await expect(store.promote({ ...a, ino: a.ino + 1n })).rejects.toThrow('inode mismatch');
  expect((await stat(path)).nlink).toBe(2);
  await store.promote(a);
  await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await stat(finalPath())).nlink).toBe(1);
  expect([...await readFile(finalPath())]).toEqual([...bytes]);
});

it('не заменяет занятое имя и не принимает чужой inode при повторе', async () => {
  const a = await store.prepare(first, bytes);
  await writeFile(finalPath(), Uint8Array.of(9), { mode: 0o600 });
  await expect(store.promote(a)).rejects.toMatchObject({ code: 'EEXIST' });
  await store.discard(first);
  await expect(store.promote(a)).rejects.toThrow('inode mismatch');
  expect([...await readFile(finalPath())]).toEqual([9]);
});

it('отклоняет постороннюю жёсткую или символическую ссылку', async () => {
  const a = await store.prepare(first, bytes);
  await symlink(path, finalPath());
  await expect(store.promote(a)).rejects.toMatchObject({ code: 'EEXIST' });
  await link(path, join(base, 'extra'));
  await expect(store.promote(a)).rejects.toThrow('Unsafe export file');
  expect((await stat(path)).nlink).toBe(2);
});

it('при гонке одного поколения сохраняет один файл и допускает повтор', async () => {
  const a = await store.prepare(first, bytes);
  const results = await Promise.allSettled([store.promote(a), store.promote(a)]);
  expect(results.some((r) => r.status === 'fulfilled')).toBe(true);
  await store.promote(a);
  expect([...await readFile(finalPath())]).toEqual([...bytes]);
});
