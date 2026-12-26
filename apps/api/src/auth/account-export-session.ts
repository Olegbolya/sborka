import { schema, type Tx } from '@blokum/db';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { SESSION_MAX_MS, sessionTokenHash } from './session-policy.js';

// First statement in a dedicated transaction. Never lock the session behind
// owner/job locks. Recheck the same live session after all waits and I/O.
export async function lockExportOwner(tx: Tx, token: string, mode: 'share' | 'update') {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL READ COMMITTED`);
  const { sessions, users } = schema;
  const live = and(eq(sessions.tokenHash, sessionTokenHash(token)), isNull(sessions.revokedAt),
    sql`${sessions.expiresAt} > clock_timestamp()`,
    sql`${sessions.createdAt} + ${SESSION_MAX_MS} * interval '1 millisecond' > clock_timestamp()`);
  const [session] = await tx.select({ id: sessions.id, owner: sessions.userId }).from(sessions).where(live);
  if (!session) return null;
  const active = and(eq(users.id, session.owner), eq(users.status, 'ACTIVE'), isNull(users.deletedAt));
  const [owner] = await tx.select({ id: users.id }).from(users).where(active).for(mode);
  if (!owner) return null;
  return { id: owner.id, authorized: and(live, eq(sessions.id, session.id), active) };
}
