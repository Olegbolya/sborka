import { bindAccountExportRuntime } from '../src/auth/account-export-runtime.js';
import { execFileSync, fork } from 'node:child_process';
import { once } from 'node:events';
import { Controller, Get, Param, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import request from 'supertest';
import { API_PREFIX } from '../src/app.js';
import { writeAccountExportReply } from '../src/auth/account-export-http.js';
import { makeAccountExportResponses } from '../src/auth/account-export-responses.js';
import { EXPORT_PAYLOAD_BYTES } from '../src/auth/account-export-payload.js';
import { AccountController } from '../src/auth/account.controller.js';
import { AccountService } from '../src/auth/account.service.js';
import { TotpService } from '../src/auth/totp.service.js';
import { bindSingleExportJob } from '../src/auth/account-export-single-job.js';
import { revokeReadyExport } from '../src/auth/account-export-revoke.js';
import { AccountMergeService } from '../src/auth/account-merge.service.js';
import { AuditLogService } from '../src/auth/audit-log.service.js';
import type { OAuthService } from '../src/auth/oauth.service.js';
import { parseSessionCookie, SessionService } from '../src/auth/session.service.js';
import type * as FileSystem from 'node:fs/promises';
import type * as Directory from '../src/auth/account-export-directory.js';
import { symlink, mkdir, mkdtemp, readdir, realpath, rename, rm, stat, writeFile, readFile, unlink, link, open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claimAccountExport, createDb, enqueueAccountExport, schema } from '@blokum/db';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { reserveExportDirectory } from '../src/auth/account-export-directory.js';
import { bindReadyExportRead, bindExportContentCleanup, bindDurablePublication, bindExportReservation, bindExportStaging } from '../src/auth/account-export-reservation.js';
import { bindExportSlot } from '../src/auth/account-export-local-slot.js';
import { createTestDb, startTestApp, TEST_BASE_URL, testConfig, type TestDb } from './helpers.js';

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

async function fixture(replacing = false) {
  const [owner] = await t.db.insert(schema.users).values({ displayName: 'Тест' }).returning();
  const ownerId = owner!.id;
  const [ready] = replacing ? await t.db.insert(jobs).values({ ownerId, status: 'READY', attempts: 1 }).returning() : [];
  return nextAttempt(ownerId, ready);
}

async function nextAttempt(ownerId: string, ready?: typeof jobs.$inferSelect) {
  const { job } = await enqueueAccountExport(t.db, ownerId, ready?.id ?? null);
  const jobId = job!.id;
  const run = await claimAccountExport(t.db, ownerId, jobId);
  const key = { ownerId, jobId, generation: run!.attempts, expectedReadyId: ready?.id ?? null };
  const [row] = await t.db.insert(schema.accountExportAttempts).values({ jobId, generation: key.generation }).returning();
  return { key, ready, row: row!, path: join(root, row!.directoryId) };
}

it('обработчик публикует файл, а уборка удаляет только отозванные байты', async () => {
  const db = handle.db;
  const [owner] = await db.insert(schema.users).values({ displayName: 'Владелец очереди' }).returning();
  const ownerId = owner!.id;
  const token = await new SessionService(db).create(ownerId);
  const account = new AccountService(db, testConfig, null, new TotpService(db, testConfig), new AuditLogService(db));
  let stop = new AbortController();
  const pin = await stat(join(root, '.slot-0'), { bigint: true });
  await expect(bindAccountExportRuntime(handle, account, { root, pin: { dev: pin.dev, ino: pin.ino + 1n } }))
    .rejects.toThrow('Unverified local export slot');
  const { run, responses, sweep } = await bindAccountExportRuntime(handle, account, { root, pin }, {
    limit: 1,
    wait: () => { stop.abort(); return Promise.resolve(); },
  });
  expect((await responses.request(token, null, false)).status).toBe(403);
  const queued = await responses.request(token, null, true);
  expect(queued.status).toBe(202);
  const { id } = queued.body as { id: string };
  expect((await responses.download(token, id)).status).toBe(404);

  expect(await run(stop.signal)).toEqual({ passes: 1, discoveryFailures: 0 });
  expect((await responses.status(token, id)).body).toEqual({ readyId: id, job: { id, status: 'READY' } });
  const first = await responses.download(token, id);
  expect(first.status).toBe(200);
  if (!(first.body instanceof Uint8Array)) throw new Error('Expected export bytes');
  const parsed = JSON.parse(new TextDecoder().decode(first.body)) as { profile: { id: string } };
  expect(parsed.profile.id).toBe(ownerId);
  stop = new AbortController();
  expect(await run(stop.signal)).toEqual({ passes: 1, discoveryFailures: 0 });
  expect((await responses.download(token, id)).body).toEqual(first.body);
  const [row] = await db.select({ attempts: jobs.attempts, status: jobs.status }).from(jobs).where(eq(jobs.id, id));
  expect(row).toEqual({ attempts: 1, status: 'READY' });
  const [other] = await db.insert(schema.users).values({ displayName: 'Другой владелец' }).returning();
  const otherToken = await new SessionService(db).create(other!.id);
  const added = await responses.request(otherToken, null, true);
  expect(added.status).toBe(202);
  const { id: otherId } = added.body as { id: string };
  stop = new AbortController();
  expect(await run(stop.signal)).toEqual({ passes: 1, discoveryFailures: 0 });
  const otherReady = await responses.download(otherToken, otherId);
  expect(otherReady.status).toBe(200);

  const firstPath = join(root, (await readFresh(id))!.directoryId, 'payload.json');
  const otherPath = join(root, (await readFresh(otherId))!.directoryId, 'payload.json');
  const otherBytes = await readFile(otherPath);
  expect(await readFile(firstPath)).toEqual(Buffer.from(first.body));
  expect((await responses.remove(token, id, true)).status).toBe(204);
  expect((await responses.download(token, id)).status).toBe(404);
  expect(await readFile(firstPath)).toEqual(Buffer.from(first.body)); // revocation alone doesn't unlink
  expect(await sweep()).toEqual({ considered: 1, removed: 1, empty: 0, protected: 0, failed: 0 });
  await expect(stat(firstPath)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(otherPath)).toEqual(otherBytes);
  expect((await responses.download(otherToken, otherId)).body).toEqual(otherReady.body);
  expect(await sweep()).toMatchObject({ considered: 0 });
  expect(await sweep()).toMatchObject({ considered: 1, empty: 1 });
});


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
  expect(await readdir(path)).toEqual(['.identity']);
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
  await t.db.delete(schema.users).where(eq(schema.users.id, key.ownerId));
  expect(await clean(key)).toBe('protected');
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
  expect(await readdir(path)).toEqual(['.identity']);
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
  expect(await readdir(path)).toEqual(['.identity']);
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

vi.mock(import('node:fs/promises'), async (original) => {
  const fs = await original();
  return { ...fs, open: vi.fn(fs.open), unlink: vi.fn(fs.unlink) };
});

const payload = Uint8Array.of(123, 125);
const staging = async (db = handle) => bindExportStaging(db, root, await stat(join(root, '.slot-0'), { bigint: true }));

it('новый сеанс пишет один раз в подтверждённый каталог и сохраняет READY', async () => {
  const { key, ready, path, row } = await fixture(true);
  await reserve(key);
  const anchor = await stat(join(root, '.' + row.directoryId + '.reserved'), { bigint: true });
  expect(anchor.nlink).toBe(2n);
  expect((await stat(join(path, '.identity'), { bigint: true })).ino).toBe(anchor.ino);
  const fresh = createDb(t.url);
  try {
    const stage = await staging(fresh);
    await expect(stage(key, new Uint8Array(EXPORT_PAYLOAD_BYTES + 1))).rejects.toThrow('size');
    expect(await stage({ ...key, expectedReadyId: null }, payload)).toBe(false);
    expect(await stage(key, payload)).toBe(true);
    await expect(stage(key, Uint8Array.of(7))).rejects.toThrow('contents');
    const file = join(path, 'payload.part');
    expect((await stat(file)).mode & 0o7777).toBe(0o600);
    expect([...await readFile(file)]).toEqual([...payload]);
    expect(await t.db.select().from(jobs).where(eq(jobs.id, ready!.id))).toEqual([ready]);
  } finally { await fresh.close(); }
});

it.each(['missing', 'copy', 'replacement', 'foreign'])('не принимает подмену %s', async (kind) => {
  const { key, row, path } = await fixture();
  await reserve(key);
  const identity = join(path, '.identity');
  if (kind === 'replacement') {
    await rename(path, path + '.original');
    await mkdir(path, { mode: 0o700 });
  } else {
    await unlink(identity);
    if (kind === 'copy') await writeFile(identity, '', { mode: 0o600 });
    if (kind === 'foreign') {
      await link(join(root, '.' + row.directoryId + '.reserved'), path + '.extra');
      await writeFile(identity, '', { mode: 0o600 });
    }
  }
  const stage = await staging();
  await expect(stage(key, payload)).rejects.toThrow();
  await expect(stat(join(path, 'payload.part'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('нет записи до подтверждения, при неизвестном задании и после перехвата', async () => {
  const { key, path } = await fixture();
  const stage = await staging();
  expect(await stage(key, payload)).toBe(false);
  await reserve(key);
  expect(await stage({ ...key, jobId: 'unknown' }, payload)).toBe(false);
  await t.db.update(jobs).set({
    createdAt: sql`now() - interval '2 minutes'`, leaseUntil: sql`now() - interval '1 second'`,
  }).where(eq(jobs.id, key.jobId));
  expect(await stage(key, payload)).toBe(false);
  expect((await claimAccountExport(t.db, key.ownerId, key.jobId))?.attempts).toBe(2);
  expect(await stage(key, payload)).toBe(false);
  expect(await stage({ ...key, generation: 2 }, payload)).toBe(false);
  expect(await readdir(path)).toEqual(['.identity']);
});

it.each(['before', 'partial', 'disconnect'])('не принимает оставшийся файл после %s', async (kind) => {
  const { key, path } = await fixture();
  await reserve(key);
  const stage = await staging();
  const file = join(path, 'payload.part');
  const fs = await vi.importActual<typeof FileSystem>('node:fs/promises');
  vi.mocked(open).mockImplementation(async (...args) => {
    const fd = await fs.open(...args);
    if (args[0] === file) {
      vi.spyOn(fd, 'writeFile').mockImplementationOnce(async () => {
        const origin = await stat(join(path, '.origin'), { bigint: true });
        expect(origin).toMatchObject({ ino: (await fd.stat({ bigint: true })).ino, nlink: 2n, size: 0n });
        if (kind === 'before') throw new Error('synthetic interruption');
        await fd.write(payload.subarray(0, 1));
        if (kind === 'partial') throw new Error('synthetic interruption');
        await fd.write(payload.subarray(1));
        await t.db.execute(sql`select pg_terminate_backend(pid, 3000) from pg_stat_activity
          where datname=current_database() and application_name='reservation-test' and state='idle in transaction'`);
      });
    }
    return fd;
  });
  try {
    await expect(stage(key, payload)).rejects.toThrow(kind !== 'disconnect' ? /synthetic interruption/ : /client|query|connection/i);
  } finally { vi.mocked(open).mockReset(); }
  await expect(stage(key, payload)).rejects.toThrow('contents');
  expect((await stat(file)).mode & 0o7777).toBe(0o600);
  expect([...await readFile(file)]).toEqual(kind === 'before' ? [] : kind === 'partial' ? [123] : [123, 125]);
  expect(await clean(key)).toBe('protected');
  await expect((await publication())(key)).rejects.toThrow();
  await expect(stat(join(path, "payload.json"))).rejects.toMatchObject({ code: "ENOENT" });
  await t.db.delete(schema.users).where(eq(schema.users.id, key.ownerId));
  expect(await clean(key)).toBe('removed');
  expect(await readdir(path)).toEqual(['.identity']);
  expect(await clean(key)).toBe('empty');
});

const publication = async (db = handle) =>
  bindDurablePublication(db, root, await stat(join(root, '.slot-0'), { bigint: true }));

it.each(['occupied', 'copied seal', 'extra link', 'handoff'])('отказ публикации при %s', async kind => {
  const { key, path, ready } = await fixture(true);
  await reserve(key);
  expect(await (await staging())(key, payload)).toBe(true);
  const final = join(path, 'payload.json');
  const seal = join(path, '.sealed');
  const publish = await publication();
  if (kind === 'occupied') await writeFile(final, 'foreign', { mode: 0o600 });
  if (kind === 'copied seal') {
    await unlink(seal);
    await writeFile(seal, payload, { mode: 0o600 });
  }
  if (kind === 'extra link') await link(seal, path + '.extra');
  if (kind === 'handoff') {
    await t.db.update(jobs).set({
      createdAt: sql`now() - interval '2 minutes'`, leaseUntil: sql`now() - interval '1 second'`,
    }).where(eq(jobs.id, key.jobId));
    expect((await claimAccountExport(t.db, key.ownerId, key.jobId))?.attempts).toBe(2);
    expect(await publish(key)).toBe('stale');
    await expect(publish({ ...key, generation: 2 })).rejects.toThrow('registration');
  } else await expect(publish(key)).rejects.toThrow('Unsafe');
  if (kind === 'occupied') expect(await readFile(final, 'utf8')).toBe('foreign');
  else await expect(stat(final)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await t.db.select().from(jobs).where(eq(jobs.id, ready!.id))).toEqual([ready]);
});

it('после отказа COMMIT другой сеанс завершает замену без перезаписи', async () => {
  const first = await fixture();
  const stage = await staging();
  const publish = await publication();
  await reserve(first.key);
  expect(await stage(first.key, Uint8Array.of(1))).toBe(true);
  expect(await publish(first.key)).toBe('published');
  const old = join(first.path, 'payload.json');
  const get = async (id: string) => (await t.db.select().from(jobs).where(eq(jobs.id, id)))[0]!;
  const ready = await get(first.key.jobId);
  const { key, path } = await nextAttempt(first.key.ownerId, ready);
  await reserve(key);
  expect(await stage(key, payload)).toBe(true);
  const final = join(path, 'payload.json');
  const inode = (await stat(join(path, 'payload.part'), { bigint: true })).ino;
  expect(await publish({ ...key, expectedReadyId: null })).toBe('stale');
  await expect(stat(final)).rejects.toMatchObject({ code: 'ENOENT' });
  await handle.pool.query(`
    CREATE FUNCTION fail_commit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'synthetic commit failure'; END; $$;
    CREATE CONSTRAINT TRIGGER fail_commit AFTER UPDATE ON account_export_jobs
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.status = 'READY') EXECUTE FUNCTION fail_commit();
  `);
  try {
    await expect(publish(key)).rejects.toMatchObject({ query: 'commit', cause: { message: 'synthetic commit failure' } });
  } finally {
    await handle.pool.query('DROP TRIGGER fail_commit ON account_export_jobs');
  }
  expect(await get(ready.id)).toEqual(ready);
  expect([...await readFile(old)]).toEqual([1]);
  expect((await get(key.jobId)).status).toBe('RUNNING');
  expect((await stat(final, { bigint: true })).ino).toBe(inode);
  const fresh = createDb(t.url);
  try {
    const retry = await publication(fresh);
    expect(await retry(key)).toBe('published');
    expect(await retry(key)).toBe('already-ready');
  } finally { await fresh.close(); }
  expect((await get(ready.id)).status).toBe('REVOKED');
  expect(await get(key.jobId)).toMatchObject({ status: 'READY', prepareUntil: null, leaseUntil: null });
  expect(await stat(final, { bigint: true })).toMatchObject({ ino: inode, nlink: 4n });
  expect([...await readFile(final)]).toEqual([...payload]);
  expect([...await readFile(old)]).toEqual([1]);
});

async function clean(key: { jobId: string; generation: number }) {
  const fresh = createDb(t.url);
  try {
    const cleanup = await bindExportContentCleanup(fresh, root, await stat(join(root, '.slot-0'), { bigint: true }));
    return await cleanup(key.jobId, key.generation);
  } finally { await fresh.close(); }
}

async function sealedAttempt() {
  const item = await fixture();
  await reserve(item.key);
  expect(await (await staging())(item.key, payload)).toBe(true);
  return item;
}

it('повтор после потери ответа COMMIT сохраняет READY и байты другого владельца', async () => {
  const first = await sealedAttempt();
  const other = await sealedAttempt();
  const publish = await publication();
  await publish(first.key);
  expect(await clean(first.key)).toBe('protected');
  expect(await clean(other.key)).toBe('protected');
  expect(await clean({ ...other.key, jobId: 'unknown' })).toBe('protected');
  await t.db.update(jobs).set({ status: 'FAILED', leaseUntil: null, prepareUntil: null })
    .where(eq(jobs.id, other.key.jobId));
  expect(await clean(other.key)).toBe('removed');
  expect(await readdir(other.path)).toEqual(['.identity']);
  expect([...await readFile(join(first.path, 'payload.json'))]).toEqual([...payload]);
  expect(await publish(first.key)).toBe('already-ready');
});

it('после перехвата удаляет sealed и не впускает старого писателя', async () => {
  const { key, path } = await sealedAttempt();
  const writer = await staging();
  await t.db.update(jobs).set({
    createdAt: sql`now() - interval '2 minutes'`, leaseUntil: sql`now() - interval '1 second'`,
  }).where(eq(jobs.id, key.jobId));
  expect(await clean(key)).toBe('protected');
  expect((await claimAccountExport(t.db, key.ownerId, key.jobId))?.attempts).toBe(2);
  expect(await clean(key)).toBe('removed');
  expect(await writer(key, payload)).toBe(false);
  expect(await readdir(path)).toEqual(['.identity']);
});

it.each([1, 2, 3, 4])('после удаления владельца продолжает с %i unlink', async count => {
  const { key, path, row } = await sealedAttempt();
  expect(await (await publication())(key)).toBe('published');
  await t.db.delete(schema.users).where(eq(schema.users.id, key.ownerId));
  const fs = await vi.importActual<typeof FileSystem>('node:fs/promises');
  let done = 0;
  vi.mocked(unlink).mockImplementation(async name => {
    if (done === count) throw new Error('synthetic unlink');
    await fs.unlink(name);
    done++;
  });
  try {
    await expect(clean(key)).rejects.toThrow(/synthetic unlink/);
  } finally { vi.mocked(unlink).mockReset(); }
  expect(done).toBe(count);
  expect(await clean(key)).toBe('removed');
  expect(await clean(key)).toBe('empty');
  expect(await readdir(path)).toEqual(['.identity']);
  expect((await stat(join(root, '.' + row.directoryId + '.reserved'))).nlink).toBe(2);
});

it.each(['partial', 'foreign', 'extra', 'link'])('оставляет сомнительный набор %s', async kind => {
  const { key, path } = await sealedAttempt();
  await t.db.delete(schema.users).where(eq(schema.users.id, key.ownerId));
  if (kind === 'partial') {
    await unlink(join(path, '.sealed'));
    await unlink(join(path, '.origin'));
  }
  if (kind === 'foreign') await writeFile(join(path, 'payload.json'), 'foreign', { mode: 0o600 });
  if (kind === 'extra') await writeFile(join(path, 'unexpected'), 'other');
  if (kind === 'link') await link(join(path, '.sealed'), path + '.outside');
  const before = await readdir(path);
  await expect(clean(key)).rejects.toThrow();
  expect(await readdir(path)).toEqual(before);
  expect([...await readFile(join(path, 'payload.part'))]).toEqual([...payload]);
  if (kind === 'foreign') expect(await readFile(join(path, 'payload.json'), 'utf8')).toBe('foreign');
});

it('не пишет байты при отказе fsync каталога с origin', async () => {
  const { key, path } = await fixture();
  await reserve(key);
  const stage = await staging();
  const fs = await vi.importActual<typeof FileSystem>('node:fs/promises');
  vi.mocked(open).mockImplementation(async (...args) => {
    const fd = await fs.open(...args);
    if (args[0] === path) vi.spyOn(fd, 'sync').mockRejectedValueOnce(new Error('origin sync failed'));
    return fd;
  });
  try {
    await expect(stage(key, payload)).rejects.toThrow('origin sync failed');
  } finally { vi.mocked(open).mockReset(); }
  const file = await stat(join(path, 'payload.part'), { bigint: true });
  expect(file.size).toBe(0n);
  expect(await stat(join(path, '.origin'), { bigint: true })).toMatchObject({ ino: file.ino, nlink: 2n });
  await t.db.delete(schema.users).where(eq(schema.users.id, key.ownerId));
  expect(await clean(key)).toBe('removed');
});

it('копия origin не доказывает принадлежность незавершённой записи', async () => {
  const { key, path } = await sealedAttempt();
  await unlink(join(path, '.sealed'));
  await unlink(join(path, '.origin'));
  await writeFile(join(path, '.origin'), payload, { mode: 0o600 });
  await t.db.delete(schema.users).where(eq(schema.users.id, key.ownerId));
  await expect(clean(key)).rejects.toThrow('Unsafe');
  for (const name of ['.origin', 'payload.part']) expect([...await readFile(join(path, name))]).toEqual([...payload]);
});

it('прежняя пара с seal допускает только уборку после отзыва', async () => {
  const { key, path } = await sealedAttempt();
  await unlink(join(path, '.origin'));
  await expect((await publication())(key)).rejects.toThrow();
  expect(await clean(key)).toBe('protected');
  await t.db.delete(schema.users).where(eq(schema.users.id, key.ownerId));
  expect(await clean(key)).toBe('removed');
});

async function readReady(token: string, id: string) {
  const fresh = createDb(t.url);
  try {
    const read = await bindReadyExportRead(fresh, root, await stat(join(root, '.slot-0'), { bigint: true }));
    return await read(token, id);
  } finally { await fresh.close(); }
}

async function publishedSession() {
  const item = await sealedAttempt();
  expect(await (await publication())(item.key)).toBe('published');
  const sessions = new SessionService(t.db);
  const token = await sessions.create(item.key.ownerId);
  return { ...item, sessions, token };
}

it('READY доступен новому входу владельца независимо от возраста', async () => {
  const { key, sessions, token } = await publishedSession();
  const other = await publishedSession();
  await t.db.update(jobs).set({ createdAt: sql`now() - interval '2 years'` }).where(eq(jobs.id, key.jobId));
  expect(await readReady(token, key.jobId)).toEqual(payload);
  expect(await readReady(other.token, key.jobId)).toBeNull();
  expect(await readReady(token, 'unknown')).toBeNull();
  const session = (await sessions.validate(token))!;
  expect(await readReady(session.id, key.jobId)).toBeNull();
  await sessions.revoke(session.id, key.ownerId);
  expect(await readReady(token, key.jobId)).toBeNull();
  expect(await readReady(await sessions.create(key.ownerId), key.jobId)).toEqual(payload);
});

it('копия на новых inode не подменяет исходную выдачу и не возвращает отозванный файл', async () => {
  const { key, path, row, token } = await publishedSession();
  const temp = await mkdtemp(join(base, 'copied-'));
  const restored = join(temp, 'account-exports');
  try {
    await mkdir(restored, { mode: 0o700 });
    execFileSync('cp', ['-a', '--', join(root, '.slot-0'), join(root, `.${row.directoryId}.reserved`), path, restored],
      { timeout: 5000 });
    const copied = join(restored, row.directoryId);
    expect((await stat(copied, { bigint: true })).ino).not.toBe((await stat(path, { bigint: true })).ino);
    const file = join(copied, 'payload.json');
    expect((await stat(file, { bigint: true })).nlink).toBe(4n);
    expect((await stat(join(copied, '.identity'), { bigint: true })).nlink).toBe(2n);
    expect(new Uint8Array(await readFile(file))).toEqual(payload);
    const sourcePin = await stat(join(root, '.slot-0'), { bigint: true });
    const copyPin = await stat(join(restored, '.slot-0'), { bigint: true });
    await expect(bindReadyExportRead(handle, restored, sourcePin)).rejects.toThrow('Unverified local export slot');

    const read = await bindReadyExportRead(handle, restored, copyPin);
    await expect(read(token, key.jobId)).rejects.toThrow('Export directory changed');
    expect(await readReady(token, key.jobId)).toEqual(payload);
    expect(await revokeReadyExport(handle, token, key.jobId)).toBe(true);
    expect(await read(token, key.jobId)).toBeNull();
    expect(new Uint8Array(await readFile(file))).toEqual(payload);
  } finally { await rm(temp, { recursive: true, force: true }); }
});

it('выдаёт старый READY по HTTP после повторного входа только его владельцу', async () => {
  const { key, sessions, token } = await publishedSession();
  const other = await publishedSession();
  await t.db.update(jobs).set({ createdAt: sql`now() - interval '2 years'` }).where(eq(jobs.id, key.jobId));

  const policy = makeAccountExportResponses({
    request: () => Promise.resolve({ kind: 'inactive' }),
    status: () => Promise.resolve(null),
    read: readReady,
    revoke: () => Promise.resolve(false),
  });

  @Controller('auth/account/export-test-only')
  class DownloadFixtureController {
    @Get(':id/download')
    async download(@Param('id') id: string, @Req() req: Request, @Res() res: Response): Promise<void> {
      writeAccountExportReply(res, await policy.download(parseSessionCookie(req.headers.cookie), id));
    }
  }

  const app = await startTestApp({ db: t.db, extraControllers: [DownloadFixtureController] });
  try {
    const route = `/${API_PREFIX}/auth/account/export-test-only/${key.jobId}/download`;
    const get = (sessionToken: string) => request(app.http()).get(route).set('Cookie', `session=${sessionToken}`);
    const first = await get(token).expect(200).expect('Cache-Control', 'no-store');
    expect(first.text).toBe(new TextDecoder().decode(payload));
    await get(other.token).expect(404).expect('Cache-Control', 'no-store').expect('');
    const session = (await sessions.validate(token))!;
    await sessions.revoke(session.id, key.ownerId);
    await get(token).expect(401);

    const renewed = await sessions.create(key.ownerId);
    const later = await get(renewed).expect(200).expect('Cache-Control', 'no-store')
      .expect('Content-Disposition', 'attachment; filename="blokum-export.json"');
    expect(later.text).toBe(first.text);
  } finally { await app.app.close(); }
});

it('после остановки отдельного процесса новый исполнитель не теряет прежний READY', async () => {
  const { key: old, token } = await publishedSession();
  const next = (await enqueueAccountExport(t.db, old.ownerId, old.jobId)).job!;
  const start = (hold: boolean) => {
    const child = fork(new URL('./experiments/account-export-recovery.mjs', import.meta.url), [], {
      execArgv: ['--experimental-strip-types'],
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      timeout: 15_000,
      killSignal: 'SIGKILL',
    });
    const exited = once(child, 'exit');
    const result = Promise.race([
      once(child, 'message').then(([message]) => message as { outcome: string; generation?: number }),
      exited.then(() => { throw new Error('Export child exited without a result'); }),
    ]);
    child.send({ url: t.url, root, ownerId: old.ownerId, jobId: next.id, hold });
    return { child, exited, result };
  };

  const interrupted = start(true);
  try {
    expect(await interrupted.result).toEqual({ outcome: 'staged', generation: 1 });
  } finally {
    interrupted.child.kill('SIGKILL');
    await interrupted.exited;
  }

  expect(await readReady(token, old.jobId)).toEqual(payload);
  expect(await readReady(token, next.id)).toBeNull();

  const blocked = start(false);
  try {
    expect(await blocked.result).toEqual({ outcome: 'not-claimed' });
  } finally { await blocked.exited; }
  expect(await readReady(token, old.jobId)).toEqual(payload);
  expect(await readReady(token, next.id)).toBeNull();

  await t.db.update(jobs).set({
    createdAt: sql`now() - interval '2 minutes'`,
    leaseUntil: sql`now() - interval '1 second'`,
  }).where(eq(jobs.id, next.id));
  const recovered = start(false);
  try {
    expect(await recovered.result).toEqual({ outcome: 'published', generation: 2 });
  } finally { await recovered.exited; }
  expect(await readReady(token, old.jobId)).toBeNull();
  expect(await readReady(token, next.id)).toEqual(new TextEncoder().encode('{"recovered":true}'));
  const ready = await t.db.select({ id: jobs.id }).from(jobs)
    .where(and(eq(jobs.ownerId, old.ownerId), eq(jobs.status, 'READY')));
  expect(ready).toEqual([{ id: next.id }]);
}, 60_000);

it.each(['expired', 'absolute', 'blocked', 'deleted'])('не выдаёт байты при %s', async kind => {
  const { key, token } = await publishedSession();
  if (kind === 'expired' || kind === 'absolute') {
    await t.db.update(schema.sessions).set(kind === 'expired'
      ? { expiresAt: sql`clock_timestamp() - interval '1 second'` }
      : { createdAt: sql`clock_timestamp() - interval '31 days'` }).where(eq(schema.sessions.userId, key.ownerId));
  } else {
    await t.db.update(schema.users).set(kind === 'blocked'
      ? { status: 'BLOCKED' } : { status: 'DELETED', deletedAt: new Date() }).where(eq(schema.users.id, key.ownerId));
  }
  expect(await readReady(token, key.jobId)).toBeNull();
});

it('logout во время чтения запрещает возврат, владелец и задание остаются заблокированы', async () => {
  const { key, path, sessions, token } = await publishedSession();
  const fs = await vi.importActual<typeof FileSystem>('node:fs/promises');
  let revoked = false;
  vi.mocked(open).mockImplementation(async (...args) => {
    const fd = await fs.open(...args);
    if (args[0] === join(path, 'payload.json')) {
      const close = fd.close.bind(fd);
      vi.spyOn(fd, 'close').mockImplementationOnce(async () => {
        await close();
        for (const query of [
          sql`select id from users where id = ${key.ownerId} for update nowait`,
          sql`select id from account_export_jobs where id = ${key.jobId} for update nowait`,
          sql`select job_id from account_export_attempts where job_id = ${key.jobId} for update nowait`,
        ]) await expect(t.db.execute(query)).rejects.toMatchObject({ cause: { code: '55P03' } });
        await sessions.revokeAll(key.ownerId);
        revoked = true;
      });
    }
    return fd;
  });
  try {
    expect(await readReady(token, key.jobId)).toBeNull();
    expect(revoked).toBe(true);
  } finally { vi.mocked(open).mockReset(); }
});

it('до замены доступен прежний READY, после только новый', async () => {
  const { key, token } = await publishedSession();
  const [ready] = await t.db.select().from(jobs).where(eq(jobs.id, key.jobId));
  const next = await nextAttempt(key.ownerId, ready);
  await reserve(next.key);
  expect(await (await staging())(next.key, Uint8Array.of(42))).toBe(true);
  expect(await readReady(token, next.key.jobId)).toBeNull();
  expect(await readReady(token, key.jobId)).toEqual(payload);
  expect(await (await publication())(next.key)).toBe('published');
  expect(await readReady(token, key.jobId)).toBeNull();
  expect(await revokeReadyExport(handle, token, key.jobId)).toBe(false);
  expect(await readReady(token, next.key.jobId)).toEqual(Uint8Array.of(42));
});

it('после merge ни один сеанс не получает поглощённый файл', async () => {
  const from = await publishedSession();
  const keep = await publishedSession();
  await t.db.insert(schema.authIdentities).values({
    userId: from.key.ownerId, provider: 'VK', providerUserId: 'synthetic-read',
  });
  const oauth: Pick<OAuthService, 'mergeOffer' | 'dropMergeOffer'> = {
    mergeOffer: () => Promise.resolve({ fromUserId: from.key.ownerId, provider: 'vk' as const }),
    dropMergeOffer: vi.fn<OAuthService['dropMergeOffer']>().mockResolvedValue(undefined),
  };
  const service = new AccountMergeService(t.db, oauth as OAuthService, new AuditLogService(t.db), testConfig);
  await service.merge('a'.repeat(48), keep.key.ownerId);
  expect(await readReady(from.token, from.key.jobId)).toBeNull();
  expect(await readReady(keep.token, from.key.jobId)).toBeNull();
  expect(await readReady(keep.token, keep.key.jobId)).toEqual(payload);
});

it('без записи точного поколения READY не открывается', async () => {
  const { key, token } = await publishedSession();
  await t.db.update(jobs).set({ attempts: 2 }).where(eq(jobs.id, key.jobId));
  expect(await readReady(token, key.jobId)).toBeNull();
});

it.each(['copy', 'symlink', 'identity'])('отказ чтения при подмене %s', async kind => {
  const { key, path, token } = await publishedSession();
  const target = join(path, kind === 'identity' ? '.identity' : 'payload.json');
  await rename(target, path + '.saved');
  if (kind === 'symlink') await symlink(path + '.saved', target);
  else await writeFile(target, kind === 'copy' ? payload : '', { mode: 0o600 });
  await expect(readReady(token, key.jobId)).rejects.toThrow();
});

const exportJob = async (id: string) => (await t.db.select().from(jobs).where(eq(jobs.id, id)))[0]!;

it('отзыв требует живой сеанс владельца и точный READY', async () => {
  const { key, token, sessions } = await publishedSession();
  const other = await publishedSession();
  expect(await revokeReadyExport(handle, other.token, key.jobId)).toBe(false);
  expect(await revokeReadyExport(handle, other.token, 'unknown')).toBe(false);
  const current = (await sessions.validate(token))!;
  await sessions.revoke(current.id, key.ownerId);
  expect(await revokeReadyExport(handle, token, key.jobId)).toBe(false);
  const fresh = await sessions.create(key.ownerId);
  expect(await readReady(fresh, key.jobId)).toEqual(payload);
  const queued = (await enqueueAccountExport(t.db, key.ownerId, key.jobId)).job!;
  expect(await revokeReadyExport(handle, fresh, queued.id)).toBe(false);
  expect(await revokeReadyExport(handle, fresh, key.jobId)).toBe(true);
  expect((await exportJob(queued.id)).status).toBe('REVOKED');
  expect(await claimAccountExport(t.db, key.ownerId, queued.id)).toBeNull();
  const independent = (await enqueueAccountExport(t.db, key.ownerId, null)).job!;
  expect(await revokeReadyExport(handle, fresh, key.jobId)).toBe(false);
  expect(await exportJob(independent.id)).toEqual(independent);
  expect(await readReady(other.token, other.key.jobId)).toEqual(payload);
});

it('откат сохраняет READY и замену, успешное удаление закрывает обе до отдельной уборки', async () => {
  const { key, path, token } = await publishedSession();
  const ready = await exportJob(key.jobId);
  const next = await nextAttempt(key.ownerId, ready);
  await reserve(next.key);
  expect(await (await staging())(next.key, payload)).toBe(true);
  const running = await exportJob(next.key.jobId);
  await handle.pool.query(`
    CREATE FUNCTION reject_revoke() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'synthetic revoke failure'; END; $$;
    CREATE CONSTRAINT TRIGGER reject_revoke AFTER UPDATE ON account_export_jobs
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.status = 'REVOKED') EXECUTE FUNCTION reject_revoke();
  `);
  try {
    await expect(revokeReadyExport(handle, token, key.jobId)).rejects.toMatchObject({
      query: 'commit', cause: { message: 'synthetic revoke failure' },
    });
  } finally { await handle.pool.query('DROP TRIGGER reject_revoke ON account_export_jobs'); }
  expect(await exportJob(key.jobId)).toEqual(ready);
  expect(await exportJob(next.key.jobId)).toEqual(running);
  expect(await readReady(token, key.jobId)).toEqual(payload);
  expect(await revokeReadyExport(handle, token, key.jobId)).toBe(true);
  expect(await readReady(token, key.jobId)).toBeNull();
  expect(await (await publication())(next.key)).toBe('stale');
  expect([...await readFile(join(path, 'payload.json'))]).toEqual([...payload]);
  expect([...await readFile(join(next.path, '.sealed'))]).toEqual([...payload]);
  for (const item of [key, next.key]) {
    expect(await exportJob(item.jobId)).toMatchObject({
      status: 'REVOKED', attempts: item.generation, leaseUntil: null, expectedReadyId: null, prepareUntil: null,
    });
    expect(await clean(item)).toBe('removed');
    expect(await clean(item)).toBe('empty');
  }
});

it.each(['read', 'delete', 'logout'])('наблюдаемая очередь блокировок, первым завершается %s', async first => {
  const { token, key, sessions } = await publishedSession();
  const reader = createDb(t.url, { applicationName: 'explicit-reader', max: 1 });
  const read = await bindReadyExportRead(reader, root, await stat(join(root, '.slot-0'), { bigint: true }));
  let reading: ReturnType<typeof read> | undefined;
  let deleting: ReturnType<typeof revokeReadyExport> | undefined;
  const startRead = () => {
    reading = read(token, key.jobId);
    void reading.catch(() => undefined);
  };
  const startDelete = () => {
    deleting = revokeReadyExport(handle, token, key.jobId);
    void deleting.catch(() => undefined);
  };
  try {
    await t.db.transaction(async tx => {
      // Hold the first operation *after* it locks the owner. The other
      // operation must then wait on that owner, not on our test connection.
      if (first === 'read') {
        await tx.execute(sql`select job_id from account_export_attempts where job_id = ${key.jobId} for update`);
      } else {
        await tx.execute(sql`select id from account_export_jobs where id = ${key.jobId} for update`);
      }
      const waitForBlock = async (waiting: string, blocker?: string) => {
        await expect.poll(async () => {
          await tx.execute(sql`select pg_stat_clear_snapshot()`);
          const result = await tx.execute<{ blocked: boolean }>(sql`
            select exists(select from pg_stat_activity w join pg_stat_activity b on b.pid=any(pg_blocking_pids(w.pid))
              where w.datname=current_database() and w.application_name=${waiting}
              and ${blocker ? sql`b.application_name=${blocker}` : sql`b.pid=pg_backend_pid()`}) as blocked`);
          return result.rows[0]?.blocked;
        }, { timeout: 5000 }).toBe(true);
      };
      const r = 'explicit-reader';
      const d = 'reservation-test';
      if (first === 'read') {
        startRead();
        await waitForBlock(r);
        startDelete();
        await waitForBlock(d, r);
      } else {
        startDelete();
        await waitForBlock(d);
        if (first === 'logout') await sessions.revokeAll(key.ownerId);
        else {
          startRead();
          await waitForBlock(r, d);
        }
      }
    });
    expect(await deleting).toBe(first !== 'logout');
    if (first === 'logout') {
      expect(await readReady(await sessions.create(key.ownerId), key.jobId)).toEqual(payload);
    } else {
      expect(await reading).toEqual(first === 'read' ? payload : null);
      expect(await read(token, key.jobId)).toBeNull();
    }
  } finally {
    await Promise.allSettled([reading, deleting]);
    await reader.close();
  }
}, 20000);

async function manualJob() {
  const db = handle.db;
  const account = new AccountService(db, testConfig, null, new TotpService(db, testConfig), new AuditLogService(db));
  const run = await bindSingleExportJob(handle, account, root, await stat(join(root, '.slot-0'), { bigint: true }));
  return { account, run };
}

it('одно задание даёт ровно JSON синхронного контроллера, повтор не меняет файл', async () => {
  const { account, run } = await manualJob();
  const [owner, other] = await t.db.insert(schema.users).values([
    { displayName: 'Владелец' }, { displayName: 'Другой' },
  ]).returning();
  await t.db.insert(schema.supportQuestions).values([
    { userId: owner!.id, text: 'Личный вопрос' }, { userId: other!.id, text: 'Чужой вопрос' },
  ]);
  const sessions = new SessionService(handle.db);
  const token = await sessions.create(owner!.id);
  await sessions.create(other!.id);
  const user = (await sessions.validate(token))!.user;
  const job = (await enqueueAccountExport(t.db, user.id, null)).job!;
  expect(await run('unknown')).toBe('not-claimed');
  const controller = new AccountController(account, sessions, {} as never, {} as never, testConfig);
  const send = vi.fn<(json: string) => void>();
  // Freeze only the JSON timestamp. PostgreSQL still owns all lease clocks.
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    await controller.exportData(user, { headers: { cookie: 'session=' + token } } as never,
      { setHeader: vi.fn(), send } as never);
    expect(await run(job.id)).toBe('published');
  } finally { vi.useRealTimers(); }
  const json = send.mock.calls[0]![0];
  expect(json).toContain('Личный вопрос');
  expect(json).not.toContain('Чужой вопрос');
  expect(json).not.toContain(other!.id);
  expect(json).not.toContain(token);
  expect(await readReady(token, job.id)).toEqual(new TextEncoder().encode(json));
  const row = (await readFresh(job.id))!;
  const file = join(root, row.directoryId, 'payload.json');
  const inode = await stat(file, { bigint: true });
  expect(await run(job.id)).toBe('not-claimed');
  expect((await stat(file, { bigint: true })).ino).toBe(inode.ino);
  expect(await readFile(file, 'utf8')).toBe(json);
  expect((await exportJob(job.id)).attempts).toBe(1);
});

it.each(['error', 'large', 'large-handoff', 'expired', 'handoff', 'revoked'])('ручная замена: %s', async kind => {
  const { account, run } = await manualJob();
  const { key, token, path } = await publishedSession();
  const job = (await enqueueAccountExport(t.db, key.ownerId, key.jobId)).job!;
  if (kind === 'large' || kind === 'large-handoff') {
    // UTF-8 exceeds the budget while JS string length still fits.
    await t.db.insert(schema.supportQuestions).values({ userId: key.ownerId, text: 'я'.repeat(EXPORT_PAYLOAD_BYTES / 2) });
  }
  const select = account.exportData.bind(account);
  vi.spyOn(account, 'exportData').mockImplementationOnce(async (...args) => {
    // Real selection can use the single-connection pool. Neither the slot
    // nor the owner's row lock can be held across this seam.
    const data = await select(...args);
    expect(await readReady(token, key.jobId)).toEqual(payload);
    if (kind === 'error') throw new Error('synthetic selection failure');
    if (kind === 'revoked') expect(await revokeReadyExport(handle, token, key.jobId)).toBe(true);
    if (kind === 'expired' || kind === 'handoff' || kind === 'large-handoff') {
      await t.db.update(jobs).set({
        createdAt: sql`now() - interval '2 minutes'`, leaseUntil: sql`now() - interval '1 second'`,
      }).where(eq(jobs.id, job.id));
      if (kind === 'handoff' || kind === 'large-handoff') {
        expect((await claimAccountExport(t.db, key.ownerId, job.id))?.attempts).toBe(2);
      }
    }
    return data;
  });
  if (kind === 'error') await expect(run(job.id)).rejects.toThrow('synthetic selection failure');
  else expect(await run(job.id)).toBe(kind === 'large' ? 'too-large' : 'stale');
  if (kind === 'large-handoff') expect(await exportJob(job.id)).toMatchObject({ status: 'RUNNING', attempts: 2 });
  const row = (await readFresh(job.id))!;
  expect(row.generation).toBe(1);
  await expect(stat(join(root, row.directoryId))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readReady(token, job.id)).toBeNull();
  expect(await readReady(token, key.jobId)).toEqual(kind === 'revoked' ? null : payload);
  expect([...await readFile(join(path, 'payload.json'))]).toEqual([...payload]);
  if (kind === 'expired') {
    expect(await run(job.id)).toBe('published');
    expect((await exportJob(job.id)).attempts).toBe(2);
    await expect(stat(join(root, row.directoryId))).rejects.toMatchObject({ code: 'ENOENT' });
  }
});

it('полный UTF-8 ровно на границе, лишний байт не создаёт имён и не заменяет READY', async () => {
  const { account, run } = await manualJob();
  const [user] = await t.db.insert(schema.users).values({ displayName: 'Ёж' }).returning();
  const ownerId = user!.id;
  const token = await new SessionService(handle.db).create(ownerId);
  const [item] = await t.db.insert(schema.savedElements).values({ ownerId, name: 'Тест', fragment: { text: '' } }).returning();
  const json = async () => JSON.stringify(await account.exportData(ownerId, ''), null, 2);
  const padding = EXPORT_PAYLOAD_BYTES - new TextEncoder().encode(await json()).length;
  const text = 'я'.repeat(Math.floor(padding / 2)) + 'a'.repeat(padding % 2);
  const set = (value: string) => t.db.update(schema.savedElements).set({ fragment: { text: value } })
    .where(eq(schema.savedElements.id, item!.id));
  await set(text);
  const first = (await enqueueAccountExport(t.db, ownerId, null)).job!;
  let expected: string;
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    expected = await json();
    expect(await run(first.id)).toBe('published');
  } finally { vi.useRealTimers(); }
  const original = await readReady(token, first.id);
  expect(original?.byteLength).toBe(EXPORT_PAYLOAD_BYTES);
  expect(new TextDecoder('utf-8', { fatal: true }).decode(original ?? undefined)).toBe(expected);
  await set(text + 'x');
  expect(new TextEncoder().encode(await json()).length).toBe(EXPORT_PAYLOAD_BYTES + 1);
  const next = (await enqueueAccountExport(t.db, ownerId, first.id)).job!;
  const before = await readdir(root);
  expect(await run(next.id)).toBe('too-large');
  expect(await exportJob(next.id)).toMatchObject({ status: 'FAILED', attempts: 1, leaseUntil: null });
  expect(await run(next.id)).toBe('not-claimed');
  expect(await readdir(root)).toEqual(before);
  expect((await readFresh(next.id))?.directoryIno).toBeNull();
  expect(new TextDecoder().decode(await readReady(token, first.id) ?? undefined)).toBe(expected);
  const smaller = (await t.db.insert(schema.users).values({ displayName: 'Малый' }).returning())[0]!;
  expect(await run((await enqueueAccountExport(t.db, smaller.id, null)).job!.id)).toBe('published');
});
