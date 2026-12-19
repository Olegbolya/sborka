import { sql } from 'drizzle-orm';
import { check, index, integer, numeric, pgTable, primaryKey, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, id, ts } from './columns.js';
import { users } from './users.js';

// 0057 also forbids ownership transfer and revokes jobs on FK SET NULL.
// Soft deletion and merge need explicit transactional revocation by the caller.
export const accountExportJobs = pgTable(
  'account_export_jobs',
  {
    id: id(),
    ownerId: text('owner_id').references(() => users.id, { onDelete: 'set null' }),
    status: text('status', { enum: ['QUEUED', 'RUNNING', 'READY', 'FAILED', 'REVOKED'] }).notNull().default('QUEUED'),
    // Compare under owner lock at publication. Never retarget if the old row disappears.
    expectedReadyId: text('expected_ready_id'),
    createdAt: createdAt(),
    prepareUntil: ts('prepare_until'),
    attempts: integer('attempts').notNull().default(0),
    // Private paths derive from job id and attempt number, including after revocation.
    leaseUntil: ts('lease_until'),
  },
  (t) => [
    uniqueIndex('account_export_jobs_active_uq').on(t.ownerId).where(sql`${t.status} IN ('QUEUED', 'RUNNING')`),
    uniqueIndex('account_export_jobs_ready_uq').on(t.ownerId).where(sql`${t.status} = 'READY'`),
    index('account_export_jobs_queue_idx').on(t.status, t.createdAt),
    check('account_export_jobs_owner_ck', sql`${t.ownerId} IS NOT NULL OR ${t.status} = 'REVOKED'`),
    check('account_export_jobs_attempts_ck', sql`${t.attempts} >= 0 AND (${t.status} NOT IN ('RUNNING', 'READY') OR ${t.attempts} > 0)`),
    check('account_export_jobs_state_ck', sql`
      CASE
        WHEN ${t.status} IN ('QUEUED', 'RUNNING') THEN
          ${t.prepareUntil} IS NOT NULL AND ${t.prepareUntil} > ${t.createdAt}
          AND (${t.expectedReadyId} IS NULL OR ${t.expectedReadyId} <> ${t.id})
          AND CASE WHEN ${t.status} = 'RUNNING' THEN
            ${t.leaseUntil} IS NOT NULL AND ${t.leaseUntil} > ${t.createdAt} AND ${t.leaseUntil} <= ${t.prepareUntil}
          ELSE ${t.leaseUntil} IS NULL END
        WHEN ${t.status} IN ('READY', 'FAILED', 'REVOKED') THEN
          ${t.prepareUntil} IS NULL AND ${t.leaseUntil} IS NULL AND ${t.expectedReadyId} IS NULL
        ELSE false
      END`),
  ],
);

// Cleanup identity only. Revocation and owner deletion must never cascade into this registry.
export const accountExportAttempts = pgTable('account_export_attempts', {
  jobId: text('job_id').notNull().references(() => accountExportJobs.id, { onDelete: 'restrict' }),
  generation: integer('generation').notNull(),
  directoryId: uuid('directory_id').defaultRandom().notNull().unique(),
  directoryDev: numeric('directory_dev', { precision: 20, scale: 0 }),
  directoryIno: numeric('directory_ino', { precision: 20, scale: 0 }),
}, (t) => [
  primaryKey({ columns: [t.jobId, t.generation] }),
  check('account_export_attempts_directory_ck', sql`
    (${t.directoryDev} IS NULL AND ${t.directoryIno} IS NULL) OR
    (${t.directoryDev} IS NOT NULL AND ${t.directoryIno} IS NOT NULL
      AND ${t.directoryDev} BETWEEN 0 AND 18446744073709551615
      AND ${t.directoryIno} BETWEEN 0 AND 18446744073709551615)`),
  check('account_export_attempts_generation_ck', sql`${t.generation} > 0`),
]);
