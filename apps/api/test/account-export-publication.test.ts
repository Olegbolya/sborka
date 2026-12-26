import type * as FileSystem from 'node:fs/promises';
import { link, mkdir, symlink, unlink, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claimAccountExport, createDb, enqueueAccountExport, runMigrations, schema } from '@blokum/db';
import { createId } from '@blokum/schema';
import { eq, sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { AccountExportArtifacts } from '../src/auth/account-export-artifact.js';
import { publishPreparedExport } from '../src/auth/account-export-publication.js';
import { dropTestDatabase } from './drop-test-database.js';

const name = 'blokum_t_' + createId(12);
let admin: pg.Client;
let handle: ReturnType<typeof createDb>;
let base: string;
let root: string;
let store: AccountExportArtifacts;
let created = false;

beforeAll(async () => {
  const url = new URL(process.env.DATABASE_URL ?? 'postgresql://blokum:blokum@127.0.0.1:5432/blokum_test');
  if (url.hostname !== '127.0.0.1' || url.pathname !== '/blokum_test' || url.search || url.protocol !== 'postgresql:') {
    throw new Error('Requires local test PostgreSQL');
  }
  admin = new pg.Client({ connectionString: url.href });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${name}"`);
  created = true;
  url.pathname = '/' + name;
  handle = createDb(url.href);
  await runMigrations(handle.db);
  base = await mkdtemp(join(await realpath(tmpdir()), 'publish-test-'));
  root = join(base, 'account-exports');
  await mkdir(root, { mode: 0o700 });
  store = new AccountExportArtifacts(root);
}, 30_000);

afterAll(async () => {
  try {
    await handle?.close();
    if (created) await dropTestDatabase(name, (query) => admin.query(query));
  } finally {
    await Promise.all([admin?.end(), base && rm(base, { recursive: true, force: true })]);
  }
});

const jobs = schema.accountExportJobs;
async function setup() {
  const { db } = handle;
  const [owner] = await db.insert(schema.users).values({ displayName: 'Тест' }).returning();
  const ownerId = owner!.id;
  async function attempt(expectedReadyId: string | null, value: number) {
    const { job } = await enqueueAccountExport(db, ownerId, expectedReadyId);
    const jobId = job!.id;
    const run = await claimAccountExport(db, ownerId, jobId);
    const generation = run!.attempts;
    const key = { ownerId, jobId, generation, expectedReadyId };
    const prepared = await store.prepare({ jobId, generation }, Uint8Array.of(value));
    const path = join(root, `${jobId}.${generation}.json`);
    const publish = () => publishPreparedExport(db, store, key, prepared);
    const status = async () => (await db.select().from(jobs).where(eq(jobs.id, jobId)))[0]?.status;
    return { key, prepared, path, publish, status };
  }
  const first = await attempt(null, 1);
  expect(await first.publish()).toBe('published');
  const next = await attempt(first.key.jobId, 2);
  return { first, next };
}

it('отвергает чужую попытку и занятый путь, сохраняя прежний READY', async () => {
  const { first, next } = await setup();
  await expect(publishPreparedExport(handle.db, store, next.key, first.prepared)).rejects.toThrow('attempt mismatch');
  await expect(publishPreparedExport(handle.db, store, next.key, { ...next.prepared, generation: 2 }))
    .rejects.toThrow('attempt mismatch');
  await writeFile(next.path, Uint8Array.of(3), { flag: 'wx', mode: 0o600 });
  await expect(next.publish()).rejects.toMatchObject({ code: 'EEXIST' });
  expect(await first.status()).toBe('READY');
  expect([...await readFile(first.path)]).toEqual([1]);
  expect([...await readFile(next.path)]).toEqual([3]);
  expect(await next.status()).toBe('RUNNING');
  const { ownerId, jobId } = next.key;
  await handle.db.update(jobs).set({
    createdAt: sql`now() - interval '2 minutes'`, leaseUntil: sql`now() - interval '1 second'`,
  }).where(eq(jobs.id, jobId));
  const retry = await claimAccountExport(handle.db, ownerId, jobId);
  expect(retry?.attempts).toBe(2);
  expect(await next.publish()).toBe('stale');
  const prepared = await store.prepare({ jobId, generation: 2 }, Uint8Array.of(4));
  expect(await publishPreparedExport(handle.db, store, { ...next.key, generation: 2 }, prepared)).toBe('published');
  expect(await first.status()).toBe('REVOKED');
  expect(await next.status()).toBe('READY');
  expect([...await readFile(join(root, jobId + '.2.json'))]).toEqual([4]);
  expect([...await readFile(next.path)]).toEqual([3]);
});

it('после отказа COMMIT повторно использует сохранённый inode и заменяет READY один раз', async () => {
  const { first, next } = await setup();
  const { pool } = handle;
  await pool.query(`
    CREATE FUNCTION fail_commit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'synthetic commit failure'; END; $$;
    CREATE CONSTRAINT TRIGGER fail_commit AFTER UPDATE ON account_export_jobs
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.status = 'READY') EXECUTE FUNCTION fail_commit();
  `);
  try {
    await expect(next.publish()).rejects.toMatchObject({ query: 'commit', cause: { message: 'synthetic commit failure' } });
  } finally {
    await pool.query('DROP TRIGGER fail_commit ON account_export_jobs');
  }
  expect(await first.status()).toBe('READY');
  expect([...await readFile(first.path)]).toEqual([1]);
  expect(await next.status()).toBe('RUNNING');
  expect([...await readFile(next.path)]).toEqual([2]);
  const before = await stat(next.path, { bigint: true });
  expect(before.ino).toBe(next.prepared.ino);
  expect(await next.publish()).toBe('published');
  expect(await next.publish()).toBe('already-ready');
  expect(await first.status()).toBe('REVOKED');
  expect(await next.status()).toBe('READY');
  expect(await stat(next.path, { bigint: true })).toMatchObject({ ino: before.ino, mtimeNs: before.mtimeNs });
  expect([...await readFile(next.path)]).toEqual([2]);
});

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof FileSystem>();
  return { ...fs, unlink: vi.fn(fs.unlink) };
});

it('уборка сохраняет READY, действующую попытку и неизвестное задание', async () => {
  const { first, next } = await setup();
  const unknown = await store.prepare({ jobId: createId(), generation: 1 }, Uint8Array.of(9));
  for (const receipt of [first.prepared, next.prepared, unknown]) {
    expect(await store.cleanupOrphan(handle, receipt)).toBe(false);
  }
  expect([...await readFile(first.path)]).toEqual([1]);
  expect([...await store.readPrepared(next.prepared)]).toEqual([2]);
  expect([...await store.readPrepared(unknown)]).toEqual([9]);
  await next.publish();
  expect(await store.cleanupOrphan(handle, first.prepared)).toBe(true);
  expect(await store.cleanupOrphan(handle, first.prepared)).toBe(true);
  await expect(stat(first.path)).rejects.toMatchObject({ code: 'ENOENT' });
  expect([...await readFile(next.path)]).toEqual([2]);
  expect(await first.status()).toBe('REVOKED');
});

it('после перехвата убирает только прежнее поколение и повторяет частичный unlink', async () => {
  const { first, next } = await setup();
  const { jobId, ownerId } = next.key;
  const part = join(root, jobId + '.1.part');
  await link(part, next.path);
  await handle.db.update(jobs).set({
    createdAt: sql`now() - interval '2 minutes'`, leaseUntil: sql`now() - interval '1 second'`,
  }).where(eq(jobs.id, jobId));
  expect(await store.cleanupOrphan(handle, next.prepared)).toBe(false);
  expect((await claimAccountExport(handle.db, ownerId, jobId))?.attempts).toBe(2);
  const current = await store.prepare({ jobId, generation: 2 }, Uint8Array.of(4));
  const fs = await vi.importActual<typeof FileSystem>('node:fs/promises');
  vi.mocked(unlink).mockImplementationOnce(fs.unlink).mockRejectedValueOnce(new Error('unlink failed'));
  await expect(store.cleanupOrphan(handle, next.prepared)).rejects.toThrow('unlink failed');
  await expect(stat(part)).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await stat(next.path)).nlink).toBe(1);
  expect(await store.cleanupOrphan(handle, next.prepared)).toBe(true);
  await expect(stat(next.path)).rejects.toMatchObject({ code: 'ENOENT' });
  expect([...await store.readPrepared(current)]).toEqual([4]);
  expect([...await readFile(first.path)]).toEqual([1]);
});

it('после удаления владельца отклоняет подмену, лишние ссылки и разные inode', async () => {
  const { first, next } = await setup();
  const part = join(root, next.key.jobId + '.1.part');
  await handle.db.delete(schema.users).where(eq(schema.users.id, next.key.ownerId));
  const cleanup = () => store.cleanupOrphan(handle, next.prepared);
  await symlink(first.path, next.path);
  await expect(cleanup()).rejects.toThrow('Unsafe export cleanup');
  await unlink(next.path);
  await writeFile(next.path, Uint8Array.of(8), { mode: 0o600, flag: 'wx' });
  await expect(cleanup()).rejects.toThrow('Unsafe export cleanup');
  expect([...await readFile(next.path)]).toEqual([8]);
  await unlink(next.path);
  await link(part, next.path);
  const extra = join(base, 'extra');
  await link(part, extra);
  await expect(cleanup()).rejects.toThrow('Unsafe export cleanup');
  expect((await stat(part)).nlink).toBe(3);
  await unlink(extra);
  expect(await cleanup()).toBe(true);
  for (const path of [part, next.path]) await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await store.cleanupOrphan(handle, first.prepared)).toBe(true);
  expect(await first.status()).toBe('REVOKED');
  expect(await next.status()).toBe('REVOKED');
});
