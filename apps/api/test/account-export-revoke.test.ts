import { schema } from '@blokum/db';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { LegalLogsService } from '../src/admin/legal-logs.service.js';
import { AccountService } from '../src/auth/account.service.js';
import { AuditLogService } from '../src/auth/audit-log.service.js';
import { createTestDb, TEST_BASE_URL, testConfig, type TestDb } from './helpers.js';

let t: TestDb;
beforeAll(async () => {
  const url = new URL(TEST_BASE_URL);
  if (url.hostname !== '127.0.0.1' || url.pathname !== '/blokum_test' || url.search) throw new Error('Local test DB only');
  t = await createTestDb();
}, 30_000);
afterAll(async () => { await t?.drop(); });

const jobs = schema.accountExportJobs;
const rows = (id: string) => t.db.select().from(jobs).where(eq(jobs.ownerId, id)).orderBy(jobs.id);
async function fixture(email: string, running = true) {
  const [owner] = await t.db.insert(schema.users).values({ displayName: 'Тест', email }).returning();
  const ownerId = owner!.id;
  const [file] = await t.db.insert(jobs).values({ ownerId, status: 'READY', attempts: 1 }).returning();
  await t.db.insert(jobs).values({
    ownerId, expectedReadyId: file!.id, prepareUntil: sql`now() + interval '10 minutes'`,
    status: running ? 'RUNNING' : 'QUEUED', attempts: running ? 2 : 0,
    leaseUntil: running ? sql`now() + interval '1 minute'` : null,
  });
  return owner!;
}

it.each(['self', 'admin'])('мягкое удаление %s отзывает выгрузки без оживления при восстановлении', async (via) => {
  const { db } = t;
  const owner = await fixture(via + '@example.invalid', via === 'self');
  const other = await fixture('other-' + via + '@example.invalid');
  const before = await rows(owner.id);
  const untouched = await rows(other.id);
  const audit = new AuditLogService(db);
  const account = new AccountService(db, testConfig, null, {} as never, audit);
  if (via === 'self') {
    await account.deleteAccount(owner.id);
  } else {
    const [request] = await db.insert(schema.dataSubjectRequests).values({
      subjectContact: owner.email!, kind: 'DELETE', details: 'Тест', dueAt: new Date(),
      confirmUserId: owner.id, confirmedAt: new Date(),
    }).returning();
    const legal = new LegalLogsService(db, audit, {} as never, {} as never, testConfig);
    await legal.dataRequestDelete({ ...other, role: 'ADMIN' }, request!.id, owner.id);
  }
  const revoked = before.map((row) => ({
    ...row, status: 'REVOKED', expectedReadyId: null, leaseUntil: null, prepareUntil: null,
  }));
  expect(await rows(owner.id)).toEqual(revoked);
  await account.restoreAccount(owner.id);
  expect(await rows(owner.id)).toEqual(revoked);
  expect(await rows(other.id)).toEqual(untouched);
});

it('отказ фиксации удаления сохраняет владельца, READY и активную попытку', async () => {
  const { db } = t;
  const owner = await fixture('rollback@example.invalid');
  const before = await rows(owner.id);
  const account = new AccountService(db, testConfig, null, {} as never, new AuditLogService(db));
  await db.execute(sql`CREATE FUNCTION reject_delete() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'synthetic rollback'; END; $$`);
  await db.execute(sql`CREATE CONSTRAINT TRIGGER reject_delete AFTER UPDATE ON users
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.status = 'DELETED') EXECUTE FUNCTION reject_delete()`);
  try {
    await expect(account.deleteAccount(owner.id)).rejects.toMatchObject({ cause: { message: 'synthetic rollback' } });
  } finally {
    await db.execute(sql`DROP TRIGGER reject_delete ON users`);
  }
  expect(await db.select().from(schema.users).where(eq(schema.users.id, owner.id))).toEqual([owner]);
  expect(await rows(owner.id)).toEqual(before);
});
