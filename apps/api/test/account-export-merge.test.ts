import { schema } from '@blokum/db';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { AccountMergeService } from '../src/auth/account-merge.service.js';
import { AuditLogService } from '../src/auth/audit-log.service.js';
import type { OAuthService } from '../src/auth/oauth.service.js';
import { createTestDb, TEST_BASE_URL, testConfig, type TestDb } from './helpers.js';

let t: TestDb;
beforeAll(async () => {
  const url = new URL(TEST_BASE_URL);
  if (url.protocol !== 'postgresql:' || url.hostname !== '127.0.0.1' || url.pathname !== '/blokum_test' || url.search) {
    throw new Error('Requires local test PostgreSQL');
  }
  t = await createTestDb();
}, 30_000);
afterAll(async () => { await t?.drop(); });

it('merge отзывает выгрузки поглощённого аккаунта только при успешном COMMIT', async () => {
  const { db } = t;
  const { users, authIdentities, accountExportJobs: jobs } = schema;
  const addUser = async (displayName: string) => (await db.insert(users).values({ displayName }).returning())[0]!.id;
  const keep = await addUser('Первый');
  const from = await addUser('Второй');
  const [identity] = await db.insert(authIdentities).values({
    userId: from, provider: 'VK', providerUserId: 'synthetic-merge',
  }).returning();
  const identityOwner = async () => (await db.select().from(authIdentities).where(eq(authIdentities.id, identity!.id)))[0]?.userId;
  const ready = async (ownerId: string) => (await db.insert(jobs).values({ ownerId, status: 'READY', attempts: 1 }).returning())[0]!;
  const own = await ready(keep);
  const file = await ready(from);
  const [active] = await db.insert(jobs).values({
    ownerId: from, status: 'RUNNING', attempts: 2, expectedReadyId: file.id,
    prepareUntil: sql`now() + interval '10 minutes'`, leaseUntil: sql`now() + interval '1 minute'`,
  }).returning();
  const read = (id: string) => db.select().from(jobs).where(eq(jobs.id, id));
  const source = () => db.select().from(users).where(eq(users.id, from));
  const token = 'a'.repeat(48);
  const oauth: Pick<OAuthService, 'mergeOffer' | 'dropMergeOffer'> = {
    mergeOffer: (key: string, id: string) => Promise.resolve(
      key === token && id === keep ? { fromUserId: from, provider: 'vk' as const } : null,
    ),
    dropMergeOffer: vi.fn<OAuthService['dropMergeOffer']>().mockResolvedValue(undefined),
  };
  const service = new AccountMergeService(db, oauth as OAuthService, new AuditLogService(db), testConfig);
  await db.execute(sql`CREATE FUNCTION reject_merge() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'synthetic merge rollback'; END; $$`);
  await db.execute(sql`CREATE CONSTRAINT TRIGGER reject_merge AFTER DELETE ON users
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION reject_merge()`);
  try {
    await expect(service.merge(token, keep)).rejects.toMatchObject({ cause: { message: 'synthetic merge rollback' } });
  } finally {
    await db.execute(sql`DROP TRIGGER reject_merge ON users`);
  }
  expect(oauth.dropMergeOffer).not.toHaveBeenCalled();
  expect(await source()).toHaveLength(1);
  expect(await identityOwner()).toBe(from);
  for (const row of [own, file, active!]) expect(await read(row.id)).toEqual([row]);

  expect(await service.merge(token, keep)).toEqual({ ok: true, provider: 'vk' });
  expect(await source()).toEqual([]);
  expect(await identityOwner()).toBe(keep);
  expect(await db.select().from(jobs).where(eq(jobs.ownerId, keep))).toEqual([own]);
  for (const row of [file, active!]) {
    expect(await read(row.id)).toEqual([{
      ...row, status: 'REVOKED', ownerId: null, expectedReadyId: null, prepareUntil: null, leaseUntil: null,
    }]);
  }
});
