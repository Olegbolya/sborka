import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Db, Tx } from './client.js';
import { accountExportAttempts as registry, accountExportJobs as jobs, users } from './schema/index.js';

const maxAttempts = 3;
const now = sql`statement_timestamp()`; // evaluated in statements after any lock waits

async function lockQueue(tx: Tx, ownerId: string) {
  const [owner] = await tx.select({ id: users.id }).from(users).where(and(
    eq(users.id, ownerId), eq(users.status, 'ACTIVE'), isNull(users.deletedAt),
  )).for('update');
  if (!owner) return null;

  const rows = await tx.select().from(jobs).where(and(
    eq(jobs.ownerId, ownerId), inArray(jobs.status, ['QUEUED', 'RUNNING', 'READY']),
  )).orderBy(jobs.id).for('update');
  const readyId = rows.find((row) => row.status === 'READY')?.id ?? null;
  const active = rows.find((row) => row.status !== 'READY');
  return { readyId, active };
}

type Active = typeof jobs.$inferSelect;

async function retire(tx: Tx, job: Active, readyId: string | null) {
  // A live final attempt keeps its lease. A stale replacement can never publish.
  const [failed] = await tx.update(jobs).set({
    status: 'FAILED', prepareUntil: null, leaseUntil: null, expectedReadyId: null,
  }).where(and(eq(jobs.id, job.id), sql`(
    ${jobs.prepareUntil} <= ${now}
    OR (${jobs.attempts} >= ${maxAttempts} AND (${jobs.leaseUntil} IS NULL OR ${jobs.leaseUntil} <= ${now}))
    OR ${jobs.expectedReadyId} IS DISTINCT FROM ${readyId}::text
  )`)).returning({ id: jobs.id });
  return !!failed;
}

export function enqueueAccountExport(db: Db, ownerId: string, expectedReadyId: string | null) {
  return db.transaction(async (tx) => {
    const queue = await lockQueue(tx, ownerId);
    if (!queue) return { kind: 'inactive' } as const;
    const { active, readyId } = queue;
    if (expectedReadyId !== readyId) return { kind: 'conflict' } as const;
    if (active && !(await retire(tx, active, readyId))) return { kind: 'existing', job: active } as const;
    const [job] = await tx.insert(jobs).values({
      ownerId, expectedReadyId, createdAt: now, prepareUntil: sql`${now} + interval '10 minutes'`,
    }).returning();
    return { kind: 'created', job: job! } as const;
  });
}

// Candidate discovery is separate. A stale candidate must never claim a newer job.
export function claimAccountExport(db: Db, ownerId: string, jobId: string) {
  return db.transaction(async (tx) => {
    const queue = await lockQueue(tx, ownerId);
    if (!queue?.active || queue.active.id !== jobId) return null;
    if (await retire(tx, queue.active, queue.readyId)) return null;

    const [claimed] = await tx.update(jobs).set({
      status: 'RUNNING', attempts: sql`${jobs.attempts} + 1`,
      leaseUntil: sql`least(${jobs.prepareUntil}, ${now} + interval '1 minute')`,
    }).where(and(
      eq(jobs.id, jobId), eq(jobs.ownerId, ownerId),
      sql`${jobs.attempts} < ${maxAttempts} AND ${jobs.prepareUntil} > ${now}`,
      sql`(${jobs.status} = 'QUEUED' OR (${jobs.status} = 'RUNNING' AND ${jobs.leaseUntil} <= ${now}))`,
    )).returning();
    return claimed ?? null;
  });
}

// Await this top-level transaction before creating any directory. Registration is
// neither a lease renewal nor authorization for a late writer or a cleanup.
export function registerAccountExportAttempt(db: Db, ownerId: string, jobId: string, generation: number) {
  return db.transaction(async (tx) => {
    const queue = await lockQueue(tx, ownerId);
    if (queue?.active?.id !== jobId || queue.active.status !== 'RUNNING'
      || queue.active.attempts !== generation || queue.active.expectedReadyId !== queue.readyId) return null;

    // Owner and job locks serialize retries. Check the DB clock in the final
    // statement for both paths, without updating an existing directory identity.
    const live = and(eq(jobs.id, jobId), eq(jobs.ownerId, ownerId), eq(jobs.status, 'RUNNING'),
      eq(jobs.attempts, generation), sql`${jobs.leaseUntil} > clock_timestamp() AND ${jobs.prepareUntil} > clock_timestamp()`);
    const [existing] = await tx.select({ attempt: registry }).from(registry)
      .innerJoin(jobs, eq(jobs.id, registry.jobId))
      .where(and(live, eq(registry.generation, generation)));
    if (existing) return existing.attempt;

    const [created] = await tx.insert(registry).select(
      tx.select({ jobId: jobs.id, generation: jobs.attempts, directoryId: sql<string>`gen_random_uuid()`.as('directory_id') })
        .from(jobs).where(live),
    ).returning();
    return created ?? null;
  });
}
