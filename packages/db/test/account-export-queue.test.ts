import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { claimAccountExport, enqueueAccountExport, publishAccountExport } from '../src/account-export-queue.js';
import { accountExportJobs as jobs, users } from '../src/schema/index.js';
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

  async function started(ownerId: string, expectedReadyId: string | null) {
    const { job } = await enqueueAccountExport(t.db, ownerId, expectedReadyId);
    const run = await claimAccountExport(t.db, ownerId, job!.id);
    return { ownerId, expectedReadyId, jobId: job!.id, generation: run!.attempts };
  }

  it('подтверждает конкретный файл один раз и распознаёт повтор после потери ответа', async () => {
    const a = await owner();
    const first = await started(a, null);
    let calls = 0;
    const save = (key: { jobId: string; generation: number }) => {
      calls++;
      return Promise.resolve({ ...key, durable: true } as const);
    };
    const publish = () => publishAccountExport(t.db, first, save);
    expect((await Promise.all([publish(), publish()])).sort()).toEqual(['already-ready', 'published']);
    expect(await publish()).toBe('already-ready');
    const next = await started(a, first.jobId);
    for (const change of [{ ownerId: await owner() }, { generation: 2 }, { expectedReadyId: null }, { jobId: 'missing' }]) {
      expect(await publishAccountExport(t.db, { ...next, ...change }, save)).toBe('stale');
    }
    expect(calls).toBe(1);
    await expect(publishAccountExport(t.db, next, () => Promise.reject(new Error('sync')))).rejects.toThrow('sync');
    await expect(publishAccountExport(t.db, next, () => save(first))).rejects.toThrow('Unconfirmed');
    expect((await read(first.jobId))?.status).toBe('READY');
    expect(await publishAccountExport(t.db, next, save)).toBe('published');
    expect(await publish()).toBe('stale');
    expect((await read(first.jobId))?.status).toBe('REVOKED');
    expect(await read(next.jobId)).toMatchObject({
      status: 'READY', prepareUntil: null, leaseUntil: null, expectedReadyId: null,
    });
  });

  it('откатывает отзыв READY при истечении lease во время сохранения', async () => {
    const a = await owner();
    const first = await started(a, null);
    await publishAccountExport(t.db, first, () => Promise.resolve({ ...first, durable: true as const }));
    const next = await started(a, first.jobId);
    await t.db.update(jobs).set({ leaseUntil: sql`clock_timestamp() + interval '1 second'` }).where(eq(jobs.id, next.jobId));
    await expect(publishAccountExport(t.db, next, async () => {
      await new Promise((resolve) => setTimeout(resolve, 1100));
      return { ...next, durable: true };
    })).rejects.toThrow('lease expired');
    expect((await read(first.jobId))?.status).toBe('READY');
    expect((await read(next.jobId))?.status).toBe('RUNNING');
    const forbidden = () => Promise.reject(new Error('late promotion'));
    expect(await publishAccountExport(t.db, next, forbidden)).toBe('stale');
    const retry = await claimAccountExport(t.db, a, next.jobId);
    expect(retry?.attempts).toBe(2);
    expect(await publishAccountExport(t.db, next, forbidden)).toBe('stale');
    await t.db.update(users).set({ status: 'DELETED' }).where(eq(users.id, a));
    expect(await publishAccountExport(t.db, { ...next, generation: 2 }, forbidden)).toBe('stale');
  });
});
