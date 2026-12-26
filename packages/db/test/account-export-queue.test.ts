import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { claimAccountExport, enqueueAccountExport, listAccountExportCandidates, listAccountExportCleanupCandidates, publishAccountExport, registerAccountExportAttempt } from '../src/account-export-queue.js';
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

  it('отбирает ограниченные подсказки для захвата без изменения заданий', async () => {
    const db = t.db;
    const [queued, expired, live, inactive] = await Promise.all([owner(), owner(), owner(), owner()]);
    const created = new Date('2001-01-01T00:00:00Z');
    const due = new Date('2001-01-02T00:00:00Z');
    const future = sql`statement_timestamp() + interval '10 minutes'`;
    const [old, lost, held, removed] = await db.insert(jobs).values([
      { ownerId: queued, createdAt: created, prepareUntil: due },
      { ownerId: expired, status: 'RUNNING', attempts: 1, createdAt: due, leaseUntil: new Date('2001-01-03T00:00:00Z'), prepareUntil: future },
      { ownerId: live, status: 'RUNNING', attempts: 1, createdAt: created, leaseUntil: future, prepareUntil: future },
      { ownerId: inactive, createdAt: created, prepareUntil: future },
    ]).returning();
    await db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, inactive));

    for (const limit of [0, 33, 1.5, Number.NaN]) {
      await expect(listAccountExportCandidates(db, limit)).rejects.toThrow(RangeError);
    }
    expect(await listAccountExportCandidates(db, 1)).toEqual([{ id: old!.id }]);
    expect(await listAccountExportCandidates(db, 2)).toEqual([{ id: old!.id }, { id: lost!.id }]);
    for (const row of [old!, lost!, held!, removed!]) expect(await read(row.id)).toEqual(row);
    expect(await claimAccountExport(db, queued, old!.id)).toBeNull();
    expect((await read(old!.id))?.status).toBe('FAILED');
    expect((await claimAccountExport(db, expired, lost!.id))?.attempts).toBe(2);
  });

  it('находит кандидатов уборки по страницам, не затрагивая READY и текущую попытку', async () => {
    const db = t.db;
    const user = await owner();
    const [ready, revoked, failed, running] = [1, 2, 3, 4].map((n) => 'cleanup-job-000' + n);
    const until = sql`now() + interval '10 minutes'`;
    await db.insert(jobs).values([
      { id: ready!, ownerId: user, status: 'READY', attempts: 2 },
      { id: revoked!, ownerId: null, status: 'REVOKED', attempts: 2 },
      { id: failed!, ownerId: user, status: 'FAILED', attempts: 1 },
      { id: running!, ownerId: user, status: 'RUNNING', attempts: 2, leaseUntil: until, prepareUntil: until },
    ]);
    const pairs = [[ready!, 1], [ready!, 2], [revoked!, 1], [revoked!, 2], [failed!, 1], [running!, 1], [running!, 2]] as const;
    for (const [jobId, generation] of pairs) {
      await db.insert(registry).values({ jobId, generation });
      if (jobId !== failed) {
        await db.update(registry).set({ directoryDev: '1', directoryIno: '2' })
          .where(and(eq(registry.jobId, jobId), eq(registry.generation, generation)));
      }
    }
    const before = await Promise.all([ready!, revoked!, failed!, running!].map(read));
    const first = await listAccountExportCleanupCandidates(db, 2);
    expect(first).toEqual([{ jobId: ready, generation: 1 }, { jobId: revoked, generation: 1 }]);
    const second = await listAccountExportCleanupCandidates(db, 2, first[1]);
    expect(second).toEqual([{ jobId: revoked, generation: 2 }, { jobId: running, generation: 1 }]);
    expect(await listAccountExportCleanupCandidates(db, 2, second[1])).toEqual([]);
    await expect(listAccountExportCleanupCandidates(db, 33)).rejects.toThrow(RangeError);
    await expect(listAccountExportCleanupCandidates(db, 2, { jobId: ready!, generation: 0 })).rejects.toThrow(RangeError);
    expect(await Promise.all([ready!, revoked!, failed!, running!].map(read))).toEqual(before);
  });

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
    const save = vi.fn(async () => {
      // Observe the real claim deadline from a separate connection while publication holds the row.
      const expired = async () => {
        const [row] = await t.db.select({
          expired: sql<boolean>`clock_timestamp() >= ${jobs.leaseUntil}`,
        }).from(jobs).where(eq(jobs.id, next.jobId));
        return row?.expired;
      };
      expect(await expired()).toBe(false);
      await expect.poll(expired, { timeout: 75_000, interval: 250 }).toBe(true);
      return { ...next, durable: true as const };
    });
    await expect(publishAccountExport(t.db, next, save)).rejects.toThrow('lease expired');
    expect(save).toHaveBeenCalledTimes(1);
    expect((await read(first.jobId))?.status).toBe('READY');
    expect((await read(next.jobId))?.status).toBe('RUNNING');
    const forbidden = () => Promise.reject(new Error('late promotion'));
    expect(await publishAccountExport(t.db, next, forbidden)).toBe('stale');
    const retry = await claimAccountExport(t.db, a, next.jobId);
    expect(retry?.attempts).toBe(2);
    expect(await publishAccountExport(t.db, next, forbidden)).toBe('stale');
    await t.db.update(users).set({ status: 'DELETED' }).where(eq(users.id, a));
    expect(await publishAccountExport(t.db, { ...next, generation: 2 }, forbidden)).toBe('stale');
  }, 90_000);

  it('не вызывает сохранение, если lease истёк при ожидании блокировки владельца', async () => {
    const a = await owner();
    const next = await started(a, null);
    const save = vi.fn(() => Promise.resolve({ ...next, durable: true as const }));
    let pending: ReturnType<typeof publishAccountExport> | undefined;
    try {
      await t.db.transaction(async (tx) => {
        await tx.execute(sql`set local statement_timeout = '5s'`);
        await tx.select().from(users).where(eq(users.id, a)).for('update');
        pending = publishAccountExport(t.db, next, save);
        void pending.catch(() => undefined); // observed after releasing the owner lock
        // Only this test uses this database. Observe the blocked backend and live lease together.
        await expect.poll(async () => {
          await tx.execute(sql`select pg_stat_clear_snapshot()`);
          const result = await tx.execute<{ waiting: boolean }>(sql`
            select lease_until > clock_timestamp() and exists (
              select from pg_stat_activity where datname = current_database()
                and pg_backend_pid() = any(pg_blocking_pids(pid))
            ) as waiting from account_export_jobs where id = ${next.jobId}`);
          return result.rows[0]?.waiting;
        }, { timeout: 10_000 }).toBe(true);
        await tx.update(jobs).set({ leaseUntil: sql`clock_timestamp() + interval '100 milliseconds'` })
          .where(eq(jobs.id, next.jobId));
        await expect.poll(async () => {
          const [row] = await tx.select({ expired: sql<boolean>`clock_timestamp() >= ${jobs.leaseUntil}` })
            .from(jobs).where(eq(jobs.id, next.jobId));
          return row?.expired;
        }, { timeout: 5_000 }).toBe(true);
      });
    } finally {
      await pending;
    }
    expect(await pending).toBe('stale');
    expect(save).not.toHaveBeenCalled();
    expect((await read(next.jobId))?.status).toBe('RUNNING');
  }, 30_000);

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
