import { createDb, enqueueAccountExport, schema } from '@blokum/db';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { requestAccountExport } from '../src/auth/account-export-request.js';
import { getAccountExportStatus } from '../src/auth/account-export-status.js';
import { SessionService } from '../src/auth/session.service.js';
import { createTestDb, TEST_BASE_URL, type TestDb } from './helpers.js';

let t: TestDb;
beforeAll(async () => {
  const local = new URL(TEST_BASE_URL);
  if (local.protocol !== 'postgresql:' || local.hostname !== '127.0.0.1' || local.pathname !== '/blokum_test' || local.search) {
    throw new Error('Local test PostgreSQL only');
  }
  t = await createTestDb();
}, 30_000);
afterAll(async () => { await t?.drop(); });

it('статус ограничен действующей сессией и не раскрывает чужое задание', async () => {
  const { db } = t;
  const { users, accountExportJobs: jobs } = schema;
  const [a, b] = await db.insert(users).values([{ displayName: 'Первый' }, { displayName: 'Второй' }]).returning();
  const api = new SessionService(db);
  const old = await api.create(a!.id);
  await api.revokeAll(a!.id);
  const own = await api.create(a!.id);
  const foreign = await api.create(b!.id);
  const [ready] = await db.insert(jobs).values({ ownerId: a!.id, status: 'READY', attempts: 1 }).returning();
  const prepared = (await enqueueAccountExport(db, a!.id, ready!.id)).job!;
  const hint = { id: prepared.id, status: 'QUEUED' };
  const lookup = (token: string, id?: string) => getAccountExportStatus({ db }, token, id);
  expect(await lookup(old, prepared.id)).toBeNull();
  expect(await lookup(own)).toEqual({ readyId: ready!.id, job: hint });
  expect(await lookup(own, prepared.id)).toEqual({ readyId: ready!.id, job: hint });
  expect(await lookup(own, ready!.id)).toEqual({ readyId: ready!.id, job: { id: ready!.id, status: 'READY' } });
  expect(await lookup(foreign, prepared.id)).toEqual(await lookup(foreign, 'unknown-export01'));
  expect(await lookup(foreign, prepared.id)).toEqual({ readyId: null, job: null });
  await db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, a!.id));
  expect(await lookup(own)).toBeNull();
});

it('запрос требует точного READY и не ставит повторное задание', async () => {
  const { db } = t;
  const { users, accountExportJobs: jobs } = schema;
  const [a, b] = await db.insert(users).values([{ displayName: 'Владелец' }, { displayName: 'Другой' }]).returning();
  const api = new SessionService(db);
  const own = await api.create(a!.id);
  const foreign = await api.create(b!.id);
  const [ready] = await db.insert(jobs).values({ ownerId: a!.id, status: 'READY', attempts: 1 }).returning();
  expect(await requestAccountExport({ db }, foreign, ready!.id)).toEqual({ kind: 'conflict' });
  expect(await requestAccountExport({ db }, own, null)).toEqual({ kind: 'conflict' });
  const result = await Promise.all([requestAccountExport({ db }, own, ready!.id), requestAccountExport({ db }, own, ready!.id)]);
  expect(result.map((row) => row.kind).sort()).toEqual(['created', 'existing']);
  expect(result[0]?.job).toEqual(result[1]?.job);
  expect(await getAccountExportStatus({ db }, own)).toEqual({ readyId: ready!.id, job: result[0]?.job });
});

it('не создаёт задание после отзыва сессии, пока запрос ждёт блокировку владельца', async () => {
  const { db } = t;
  const { users, sessions, accountExportJobs: jobs } = schema;
  const [owner] = await db.insert(users).values({ displayName: 'Владелец' }).returning();
  const token = await new SessionService(db).create(owner!.id);
  const request = createDb(t.url, { max: 1, applicationName: 'export-request-test' });
  let pending: ReturnType<typeof requestAccountExport> | undefined;
  try {
    await db.transaction(async (tx) => {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, owner!.id)).for('update');
      pending = requestAccountExport(request, token, null);
      void pending.catch(() => undefined);
      await expect.poll(async () => {
        await tx.execute(sql`select pg_stat_clear_snapshot()`);
        const result = await tx.execute<{ blocked: boolean }>(sql`
          select exists (select from pg_stat_activity where datname = current_database()
            and application_name = 'export-request-test'
            and pg_backend_pid() = any(pg_blocking_pids(pid))) as blocked`);
        return result.rows[0]?.blocked;
      }, { timeout: 5000 }).toBe(true);
      await tx.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.userId, owner!.id));
    });
    expect(await pending).toEqual({ kind: 'inactive' });
    expect(await db.select().from(jobs).where(eq(jobs.ownerId, owner!.id))).toEqual([]);
  } finally { await request.close(); }
}, 15_000);
