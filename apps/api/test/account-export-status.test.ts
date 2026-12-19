import { enqueueAccountExport, schema } from '@blokum/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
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
