import { and, eq, gt, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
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
  const ready = rows.find((row) => row.status === 'READY');
  const active = rows.find((row) => row.status !== 'READY');
  return { readyId: ready?.id ?? null, active, ready };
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

// Trusted internal callers supply an authorization check that must run after
// owner/job lock waits and before any queue mutation. Never use a nested transaction.
export async function enqueueAccountExportInTransaction(
  tx: Tx, ownerId: string, expectedReadyId: string | null, authorize: () => Promise<boolean>,
) {
  const queue = await lockQueue(tx, ownerId);
  if (!queue || !await authorize()) return { kind: 'inactive' } as const;
  const { active, readyId } = queue;
  if (expectedReadyId !== readyId) return { kind: 'conflict' } as const;
  if (active && !(await retire(tx, active, readyId))) return { kind: 'existing', job: active } as const;
  const [job] = await tx.insert(jobs).values({
    ownerId, expectedReadyId, createdAt: now, prepareUntil: sql`${now} + interval '10 minutes'`,
  }).returning();
  return { kind: 'created', job: job! } as const;
}

export function enqueueAccountExport(db: Db, ownerId: string, expectedReadyId: string | null) {
  return db.transaction((tx) => enqueueAccountExportInTransaction(tx, ownerId, expectedReadyId, () => Promise.resolve(true)));
}

/**
 * Read-only hints for a future dispatcher. Include expired jobs so the exact
 * claim path can retire them; never make a decision about entitlement here.
 */
export async function listAccountExportCandidates(db: Db, limit: number) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 32) {
    throw new RangeError('Account export candidate limit must be between 1 and 32');
  }
  return db.select({ id: jobs.id })
    .from(jobs)
    .innerJoin(users, eq(users.id, jobs.ownerId))
    .where(and(
      eq(users.status, 'ACTIVE'),
      isNull(users.deletedAt),
      sql`(${jobs.status} = 'QUEUED' OR (${jobs.status} = 'RUNNING' AND ${jobs.leaseUntil} <= ${now}))`,
    ))
    .orderBy(jobs.createdAt, jobs.id)
    .limit(limit);
}

type CleanupCursor = Readonly<{ jobId: string; generation: number }>;

// Hints only: the filesystem cleaner must independently re-read state and
// the immutable receipt under its slot and DB locks before touching any bytes.
export async function listAccountExportCleanupCandidates(db: Db, limit: number, after?: CleanupCursor) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 32) {
    throw new RangeError('Account export cleanup limit must be between 1 and 32');
  }
  if (after && (!/^[A-Za-z0-9_-]{16}$/.test(after.jobId)
    || !Number.isInteger(after.generation) || after.generation < 1 || after.generation > 2_147_483_647)) {
    throw new RangeError('Invalid account export cleanup cursor');
  }
  return db.select({ jobId: registry.jobId, generation: registry.generation })
    .from(registry)
    .innerJoin(jobs, eq(jobs.id, registry.jobId))
    .where(and(
      isNotNull(registry.directoryDev),
      isNotNull(registry.directoryIno),
      or(isNotNull(jobs.ownerId), eq(jobs.status, 'REVOKED')),
      or(
        lt(registry.generation, jobs.attempts),
        and(eq(registry.generation, jobs.attempts), inArray(jobs.status, ['REVOKED', 'FAILED'])),
      ),
      after ? or(
        gt(registry.jobId, after.jobId),
        and(eq(registry.jobId, after.jobId), gt(registry.generation, after.generation)),
      ) : undefined,
    ))
    .orderBy(registry.jobId, registry.generation)
    .limit(limit);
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

type Publication = Readonly<{ ownerId: string; jobId: string; generation: number; expectedReadyId: string | null }>;
// Only deterministic failures are retired here. Transient/ambiguous errors
// remain under the queue lease and are not arbitrarily marked failed.
export function failAccountExportAttempt(
  db: Db, { ownerId, jobId, generation, expectedReadyId }: Publication,
) {
  return db.transaction(async (tx) => {
    const queue = await lockQueue(tx, ownerId);
    if (!queue || queue.readyId !== expectedReadyId || queue.active?.id !== jobId
      || queue.active.expectedReadyId !== expectedReadyId || queue.active.attempts !== generation) return false;
    const [failed] = await tx.update(jobs).set({
      status: 'FAILED', expectedReadyId: null, prepareUntil: null, leaseUntil: null,
    }).where(and(
      eq(jobs.ownerId, ownerId), eq(jobs.id, jobId), eq(jobs.status, 'RUNNING'), eq(jobs.attempts, generation),
      sql`${jobs.leaseUntil} > clock_timestamp() AND ${jobs.prepareUntil} > clock_timestamp()`,
    )).returning({ id: jobs.id });
    return !!failed;
  });
}

type DurableArtifact = Readonly<{ jobId: string; generation: number; durable: true }>;

/**
 * Internal storage boundary. Prepare outside the transaction. The trusted finalizer
 * must only promote that closed attempt and attest after directory sync. No DB calls.
 * On ambiguous commit retry the same key, never unlink on error or stale response.
 */
export function publishAccountExport(
  db: Db,
  { ownerId, jobId, generation, expectedReadyId }: Publication,
  promote: (attempt: Readonly<{ jobId: string; generation: number }>) => Promise<DurableArtifact>,
) {
  return db.transaction(async (tx) => {
    const queue = await lockQueue(tx, ownerId);
    if (!queue) return 'stale' as const;
    if (queue.ready?.id === jobId && queue.ready.attempts === generation) return 'already-ready' as const;
    if (queue.readyId !== expectedReadyId || queue.active?.id !== jobId
      || queue.active.expectedReadyId !== expectedReadyId || queue.active.attempts !== generation) return 'stale' as const;

    const live = and(
      eq(jobs.ownerId, ownerId), eq(jobs.id, jobId), eq(jobs.status, 'RUNNING'), eq(jobs.attempts, generation),
      sql`${jobs.leaseUntil} > clock_timestamp() AND ${jobs.prepareUntil} > clock_timestamp()`,
    );
    const [current] = await tx.select({ id: jobs.id }).from(jobs).where(live);
    if (!current) return 'stale' as const;
    const receipt = await promote({ jobId, generation });
    if (receipt.durable !== true || receipt.jobId !== jobId || receipt.generation !== generation) {
      throw new Error('Unconfirmed account export artifact');
    }

    if (expectedReadyId !== null) {
      const [old] = await tx.update(jobs).set({ status: 'REVOKED' }).where(and(
        eq(jobs.ownerId, ownerId), eq(jobs.id, expectedReadyId), eq(jobs.status, 'READY'),
      )).returning({ id: jobs.id });
      if (!old) throw new Error('Account export replacement lost');
    }
    const [published] = await tx.update(jobs).set({
      status: 'READY', expectedReadyId: null, leaseUntil: null, prepareUntil: null,
    }).where(live).returning({ id: jobs.id });
    // Throw to roll back revocation even when the lease expired during filesystem I/O.
    if (!published) throw new Error('Account export lease expired');
    return 'published' as const;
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
      tx.select({ jobId: jobs.id, generation: jobs.attempts, directoryId: sql<string>`gen_random_uuid()`.as('directory_id'),
        directoryDev: sql`NULL::numeric`.as('directory_dev'), directoryIno: sql`NULL::numeric`.as('directory_ino') })
        .from(jobs).where(live),
    ).returning();
    return created ?? null;
  });
}
