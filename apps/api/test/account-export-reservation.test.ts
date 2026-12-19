import type * as Directory from '../src/auth/account-export-directory.js';
import { mkdir, mkdtemp, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claimAccountExport, createDb, enqueueAccountExport, schema } from '@blokum/db';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { reserveExportDirectory } from '../src/auth/account-export-directory.js';
import { bindExportReservation } from '../src/auth/account-export-reservation.js';
import { bindExportSlot } from '../src/auth/account-export-local-slot.js';
import { createTestDb, TEST_BASE_URL, type TestDb } from './helpers.js';

vi.mock(import('../src/auth/account-export-directory.js'), async (original) => {
  const actual = await original();
  return { reserveExportDirectory: vi.fn(actual.reserveExportDirectory) };
});

let t: TestDb;
let handle: ReturnType<typeof createDb>;
let base: string;
let root: string;
let reserve: Awaited<ReturnType<typeof bindExportReservation>>;
const jobs = schema.accountExportJobs;

beforeAll(async () => {
  const url = new URL(TEST_BASE_URL);
  if (url.protocol !== 'postgresql:' || url.hostname !== '127.0.0.1' || url.pathname !== '/blokum_test' || url.search) {
    throw new Error('Local test PostgreSQL only');
  }
  t = await createTestDb();
  handle = createDb(t.url, { applicationName: 'reservation-test', max: 1 });
  base = await mkdtemp(join(await realpath(tmpdir()), 'reservation-'));
  root = join(base, 'account-exports');
  await mkdir(root, { mode: 0o700 });
  const slot = join(root, '.slot-0');
  await writeFile(slot, '', { flag: 'wx', mode: 0o600 });
  reserve = await bindExportReservation(handle, root, await stat(slot, { bigint: true }));
}, 30_000);

afterAll(async () => {
  await handle?.close();
  await t?.drop();
  if (base) await rm(base, { recursive: true, force: true });
});

async function fixture() {
  const [owner] = await t.db.insert(schema.users).values({ displayName: 'Тест' }).returning();
  const ownerId = owner!.id;
  const { job } = await enqueueAccountExport(t.db, ownerId, null);
  const jobId = job!.id;
  const run = await claimAccountExport(t.db, ownerId, jobId);
  const key = { ownerId, jobId, generation: run!.attempts, expectedReadyId: null };
  const [row] = await t.db.insert(schema.accountExportAttempts).values({ jobId, generation: key.generation }).returning();
  return { key, row: row!, path: join(root, row!.directoryId) };
}

it('использует UUID реестра один раз и отклоняет неверные ключи', async () => {
  const { key, row, path } = await fixture();
  const before = await readdir(root);
  for (const change of [{ generation: 2 }, { ownerId: 'unknown' }, { jobId: 'unknown' }, { expectedReadyId: 'other' }]) {
    expect(await reserve({ ...key, ...change })).toBeNull();
  }
  expect(await readdir(root)).toEqual(before);
  const receipt = await reserve(key);
  expect(receipt).toMatchObject({ jobId: key.jobId, generation: key.generation, directoryId: row.directoryId });
  const dir = await stat(path, { bigint: true });
  const saved = { ...row, directoryDev: dir.dev.toString(), directoryIno: dir.ino.toString() };
  expect(await readFresh(key.jobId)).toEqual(saved);
  expect(await readdir(path)).toEqual([]);
  await rename(path, path + '.old');
  await mkdir(path, { mode: 0o700 });
  await expect(reserve(key)).rejects.toThrow('Occupied');
  expect(await readFresh(key.jobId)).toEqual(saved);
});

it('не создаёт имён без регистрации или после отзыва', async () => {
  const { key } = await fixture();
  const other = await fixture();
  await t.db.delete(schema.accountExportAttempts).where(eq(schema.accountExportAttempts.jobId, key.jobId));
  await t.db.update(jobs).set({ status: 'REVOKED', leaseUntil: null, prepareUntil: null }).where(eq(jobs.id, other.key.jobId));
  const before = await readdir(root);
  expect(await reserve(key)).toBeNull();
  expect(await reserve(other.key)).toBeNull();
  expect(await readdir(root)).toEqual(before);
});

it('после ожидания блокировки владельца видит истёкший lease до файлового вызова', async () => {
  const { key } = await fixture();
  const before = await readdir(root);
  let pending: ReturnType<typeof reserve> | undefined;
  try {
    await t.db.transaction(async (tx) => {
      await tx.select().from(schema.users).where(eq(schema.users.id, key.ownerId)).for('update');
      pending = reserve(key);
      void pending.catch(() => undefined);
      await expect.poll(async () => {
        await tx.execute(sql`select pg_stat_clear_snapshot()`);
        const result = await tx.execute<{ blocked: boolean }>(sql`
          select lease_until > clock_timestamp() and exists (
            select from pg_stat_activity where datname=current_database() and application_name='reservation-test'
              and pg_backend_pid()=any(pg_blocking_pids(pid))
          ) as blocked from account_export_jobs where id=${key.jobId}`);
        return result.rows[0]?.blocked;
      }, { timeout: 8000 }).toBe(true);
      await tx.update(jobs).set({ leaseUntil: sql`clock_timestamp() + interval '100 milliseconds'` }).where(eq(jobs.id, key.jobId));
      await tx.execute(sql`select pg_sleep_until(lease_until + interval '1 millisecond') from account_export_jobs where id=${key.jobId}`);
    });
  } finally { await pending; }
  expect(await pending).toBeNull();
  expect(await readdir(root)).toEqual(before);
}, 15000);

it('разрыв соединения после mkdir не возвращает подтверждение и не открывает имя повторно', async () => {
  const { key, row, path } = await fixture();
  const contender = await bindExportSlot(root);
  const actual = await vi.importActual<typeof Directory>('../src/auth/account-export-directory.js');
  vi.mocked(reserveExportDirectory).mockImplementationOnce(async (...args) => {
    const result = await actual.reserveExportDirectory(...args);
    const killed = await t.db.execute<{ ok: boolean }>(sql`select pg_terminate_backend(pid, 3000) as ok
      from pg_stat_activity where datname=current_database() and application_name='reservation-test' and state='idle in transaction'`);
    expect(killed.rows).toEqual([{ ok: true }]);
    await expect(contender(() => Promise.resolve(), 250)).rejects.toThrow('slot busy');
    return result;
  });
  await expect(reserve(key)).rejects.toThrow(/query|connection|client/i);
  expect(await readFresh(key.jobId)).toEqual(row);
  const dir = await stat(path, { bigint: true });
  expect(dir.mode & 0o777n).toBe(0o700n);
  expect(await readdir(path)).toEqual([]);
  expect((await stat(join(root, '.' + row.directoryId + '.reserved'))).isFile()).toBe(true);
  await expect(reserve(key)).rejects.toThrow('Occupied');
  expect((await stat(path, { bigint: true })).ino).toBe(dir.ino);
});

it('отвергает несовпадение с доверенным inode слота', async () => {
  const { dev, ino } = await stat(join(root, '.slot-0'), { bigint: true });
  await expect(bindExportReservation(handle, root, { dev, ino: ino + 1n })).rejects.toThrow('Unverified');
});

async function readFresh(jobId: string) {
  const fresh = createDb(t.url);
  try {
    const attempts = schema.accountExportAttempts;
    return (await fresh.db.select().from(attempts).where(eq(attempts.jobId, jobId)))[0];
  } finally {
    await fresh.close();
  }
}

it('откат COMMIT оставляет каталог пустым и не восстанавливает пару по имени', async () => {
  const { key, row, path } = await fixture();
  await t.db.execute(sql`CREATE FUNCTION reject_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'receipt rollback'; END; $$`);
  await t.db.execute(sql`CREATE CONSTRAINT TRIGGER reject_receipt AFTER UPDATE ON account_export_attempts
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION reject_receipt()`);
  try {
    await expect(reserve(key)).rejects.toMatchObject({ cause: { message: 'receipt rollback' } });
  } finally {
    await t.db.execute(sql`DROP TRIGGER reject_receipt ON account_export_attempts`);
  }
  expect(await readdir(path)).toEqual([]);
  expect((await stat(join(root, '.' + row.directoryId + '.reserved'))).isFile()).toBe(true);
  await expect(reserve(key)).rejects.toThrow('Occupied');
  expect(await readFresh(key.jobId)).toEqual(row);
});

it('хранит полный uint64, запрещает неполную пару, замену и сброс', async () => {
  const { key } = await fixture();
  const attempts = schema.accountExportAttempts;
  const where = eq(attempts.jobId, key.jobId);
  const update = (directoryDev: string | null, directoryIno: string | null) =>
    t.db.update(attempts).set({ directoryDev, directoryIno }).where(where);
  const invalid = { cause: { code: '23514' } };
  await expect(update('1', null)).rejects.toMatchObject(invalid);
  await expect(update(null, '1')).rejects.toMatchObject(invalid);
  await expect(update('1', '18446744073709551616')).rejects.toMatchObject(invalid);
  const max = '18446744073709551615';
  await update(max, '9007199254740993');
  await expect(update('2', '3')).rejects.toMatchObject(invalid);
  await expect(update(null, null)).rejects.toMatchObject(invalid);
  await expect(t.db.update(attempts).set({ directoryId: sql`gen_random_uuid()` }).where(where)).rejects.toMatchObject(invalid);
  await expect(t.db.delete(attempts).where(where)).rejects.toMatchObject(invalid);
  expect(await readFresh(key.jobId)).toMatchObject({ directoryDev: max, directoryIno: '9007199254740993' });
});

it('подмена каталога до подтверждения не создаёт запись по чужому inode', async () => {
  const { key, row, path } = await fixture();
  const actual = await vi.importActual<typeof Directory>('../src/auth/account-export-directory.js');
  vi.mocked(reserveExportDirectory).mockImplementationOnce(async (...args) => {
    const result = await actual.reserveExportDirectory(...args);
    await rename(path, path + '.original');
    await mkdir(path, { mode: 0o700 });
    return result;
  });
  await expect(reserve(key)).rejects.toThrow('Export directory changed');
  expect(await readFresh(key.jobId)).toEqual(row);
  await expect(reserve(key)).rejects.toThrow('Occupied');
});

it('после отзыва подтверждение остаётся только метаданными', async () => {
  const { key } = await fixture();
  expect(await reserve(key)).not.toBeNull();
  const saved = await readFresh(key.jobId);
  await t.db.delete(schema.users).where(eq(schema.users.id, key.ownerId));
  expect(await reserve(key)).toBeNull();
  expect(await readFresh(key.jobId)).toEqual(saved);
});
