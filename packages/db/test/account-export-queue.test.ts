import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { claimAccountExport, enqueueAccountExport, registerAccountExportAttempt } from '../src/account-export-queue.js';
import { accountExportAttempts as registry, accountExportJobs as jobs, users } from '../src/schema/index.js';
import { createTestDb, TEST_BASE_URL, type TestDb } from './helpers.js';

describe('очередь выгрузки аккаунта', () => {
  let t: TestDb;
  beforeAll(async () => {
    const url = new URL(TEST_BASE_URL);
    if (url.hostname !== '127.0.0.1' || url.pathname !== '/blokum_test' || url.search) {
      throw new Error('Требуется локальная тестовая PostgreSQL');
    }
    t = await createTestDb(); // connection and migration failures must fail CI
  }, 30_000);
  afterAll(async () => { await t?.drop(); });

  async function owner() {
    const [row] = await t.db.insert(users).values({ displayName: 'Тест' }).returning();
    return row!.id;
  }
  const read = async (id: string) => (await t.db.select().from(jobs).where(eq(jobs.id, id)))[0];
  const ago = sql`now() - interval '2 minutes'`;

  it('подтверждает конкретный READY, сериализует дубли и ограничивает перехваты', async () => {
    const a = await owner();
    const b = await owner();
    const [file, foreign] = await t.db.insert(jobs).values([a, b].map((ownerId) => ({
      ownerId, status: 'READY' as const, attempts: 1,
    }))).returning();
    const enqueue = (id: string | null) => enqueueAccountExport(t.db, a, id);
    expect((await enqueue(null)).kind).toBe('conflict');
    expect((await enqueue(foreign!.id)).kind).toBe('conflict');
    const pair = await Promise.all([enqueue(file!.id), enqueue(file!.id)]);
    expect(pair.map((r) => r.kind).sort()).toEqual(['created', 'existing']);
    const job = pair[0].job!;
    expect(pair[1].job?.id).toBe(job.id);
    expect(job.expectedReadyId).toBe(file!.id);
    expect(job.prepareUntil!.getTime() - job.createdAt.getTime()).toBe(600_000);
    expect(await claimAccountExport(t.db, b, job.id)).toBeNull();
    const claim = () => claimAccountExport(t.db, a, job.id);
    const race = await Promise.all([claim(), claim()]);
    expect(race.filter(Boolean)).toHaveLength(1);
    expect(race.find(Boolean)?.attempts).toBe(1);
    const expire = () => t.db.update(jobs).set({
      createdAt: ago, leaseUntil: sql`now() - interval '1 second'`, prepareUntil: sql`now() + interval '30 seconds'`,
    }).where(eq(jobs.id, job.id));
    for (const attempts of [2, 3]) {
      await expire();
      const next = await claim();
      expect(next?.attempts).toBe(attempts);
      expect(next?.leaseUntil).toEqual(next?.prepareUntil);
      expect(await claim()).toBeNull();
      expect((await enqueue(file!.id)).job?.id).toBe(job.id);
    }
    await expire();
    expect(await claim()).toBeNull();
    expect(await read(job.id)).toMatchObject({ status: 'FAILED', attempts: 3 });
    expect((await enqueue(file!.id)).kind).toBe('created');
    expect(await claim()).toBeNull();
    expect(await read(file!.id)).toEqual(file);
    expect(await read(foreign!.id)).toEqual(foreign);
  });

  it('соблюдает срок подготовки и не выдаёт lease после удаления владельца', async () => {
    const a = await owner();
    const enqueue = () => enqueueAccountExport(t.db, a, null);
    const first = (await enqueue()).job!;
    await t.db.update(jobs).set({
      createdAt: ago, prepareUntil: sql`now() - interval '1 second'`,
    }).where(eq(jobs.id, first.id));
    expect(await claimAccountExport(t.db, a, first.id)).toBeNull();
    expect(await read(first.id)).toMatchObject({ status: 'FAILED', attempts: 0 });
    const next = (await enqueue()).job!;
    await t.db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, a));
    expect((await enqueue()).kind).toBe('inactive');
    expect(await claimAccountExport(t.db, a, next.id)).toBeNull();
    await t.db.delete(users).where(eq(users.id, a));
    expect(await claimAccountExport(t.db, a, next.id)).toBeNull();
    expect(await read(next.id)).toMatchObject({ status: 'REVOKED', ownerId: null, attempts: 0 });
  });

  it('регистрирует один каталог на поколение и сохраняет оба после удаления владельца при merge', async () => {
    const { db } = t;
    const a = await owner();
    const b = await owner();
    const id = (await enqueueAccountExport(db, a, null)).job!.id;
    const register = (generation = 1) => registerAccountExportAttempt(db, a, id, generation);
    const rows = () => db.select().from(registry).where(eq(registry.jobId, id)).orderBy(registry.generation);
    expect(await register()).toBeNull();
    await claimAccountExport(db, a, id);
    expect(await registerAccountExportAttempt(db, b, id, 1)).toBeNull();
    expect(await registerAccountExportAttempt(db, a, 'missing', 1)).toBeNull();
    expect(await register(2)).toBeNull();
    await db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, a));
    expect(await register()).toBeNull();
    await db.update(users).set({ deletedAt: null }).where(eq(users.id, a));
    expect(await rows()).toEqual([]);
    const [first, duplicate] = await Promise.all([register(), register()]);
    expect(first).toMatchObject({ jobId: id, generation: 1 });
    expect(first!.directoryId).toMatch(/^[a-f0-9-]{36}$/);
    expect(duplicate).toEqual(first);
    expect(await register()).toEqual(first);
    expect(await rows()).toEqual([first]);
    await expect(db.insert(registry).values({ jobId: id, generation: 1 })).rejects.toMatchObject({ cause: { code: '23505' } });
    await expect(db.insert(registry).values({ jobId: id, generation: 0 })).rejects.toMatchObject({ cause: { code: '23514' } });
    await expect(db.insert(registry).values({ jobId: id, generation: 2, directoryId: first!.directoryId }))
      .rejects.toMatchObject({ cause: { code: '23505' } });

    await db.update(jobs).set({ createdAt: ago, leaseUntil: sql`now() - interval '1 second'` }).where(eq(jobs.id, id));
    expect(await register()).toBeNull();
    await claimAccountExport(db, a, id);
    expect(await register()).toBeNull();
    const second = await register(2);
    expect(second).toMatchObject({ jobId: id, generation: 2 });
    expect(second!.directoryId).not.toBe(first!.directoryId);
    await db.delete(users).where(eq(users.id, a));
    expect(await read(id)).toMatchObject({ ownerId: null, status: 'REVOKED' });
    expect(await register(2)).toBeNull();
    expect(await registerAccountExportAttempt(db, b, id, 2)).toBeNull();
    await expect(db.update(jobs).set({ ownerId: b }).where(eq(jobs.id, id))).rejects.toMatchObject({ cause: { code: '23514' } });
    await expect(db.delete(jobs).where(eq(jobs.id, id))).rejects.toMatchObject({ cause: { code: '23503' } });
    expect(await rows()).toEqual([first, second]);
  });

  it('истёкший lease без регистрации не создаёт каталог', async () => {
    const a = await owner();
    const id = (await enqueueAccountExport(t.db, a, null)).job!.id;
    await claimAccountExport(t.db, a, id);
    await t.db.update(jobs).set({ createdAt: ago, leaseUntil: sql`now() - interval '1 second'` }).where(eq(jobs.id, id));
    expect(await registerAccountExportAttempt(t.db, a, id, 1)).toBeNull();
    expect(await t.db.select().from(registry).where(eq(registry.jobId, id))).toEqual([]);
  });
});
