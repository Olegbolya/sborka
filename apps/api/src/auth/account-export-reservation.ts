import { SESSION_MAX_MS, sessionTokenHash } from './session-policy.js';
import { constants } from 'node:fs';
import { link, lstat, open, readdir, statfs, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { publishAccountExport, schema, type DbHandle, type Tx } from '@blokum/db';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { reserveExportDirectory } from './account-export-directory.js';
import { bindExportSlot } from './account-export-local-slot.js';

type Request = Readonly<{ ownerId: string; jobId: string; generation: number; expectedReadyId: string | null }>;
// Local Linux ext, XFS, tmpfs or a verified local overlay. Type alone cannot prove shared storage.
const supported = new Set([0xef53, 0x58465342, 0x01021994, 0x794c7630]);

// pg can emit an error while no query is pending (during filesystem I/O).
// Keep awaiting the transaction and reject even if a disconnect races COMMIT.
async function transaction<T>(pool: DbHandle['pool'], work: (tx: Tx) => Promise<T>) {
  const client = await pool.connect();
  let disconnected: Error | undefined;
  const onError = (error: Error) => { disconnected = error; };
  client.on('error', onError);
  try {
    const result = await drizzle(client, { schema }).transaction(work);
    if (disconnected) throw disconnected;
    return result;
  } finally {
    client.off('error', onError);
    client.release(disconnected);
  }
}

type Pin = Readonly<{ dev: bigint; ino: bigint }>;
type Attempt = typeof schema.accountExportAttempts.$inferSelect;
const directoryFlags = constants.O_DIRECTORY | constants.O_RDONLY | constants.O_NOFOLLOW;

// The permanent root link pins the marker inode even if the directory inode
// is recycled. Never repair or adopt a missing marker. All writers must cooperate.
async function namespace(root: string, id: string, expected: Pin, phase: 'reserve' | 'stage' | 'publish' | 'cleanup') {
  const initialize = phase === 'reserve';
  const path = join(root, id);
  const dir = await lstat(path, { bigint: true });
  if (!dir.isDirectory() || dir.dev !== expected.dev || dir.ino !== expected.ino
    || dir.uid !== BigInt(process.geteuid!()) || (dir.mode & 0o7777n) !== 0o700n) {
    throw new Error('Export directory changed');
  }
  const anchor = join(root, `.${id}.reserved`);
  const inside = join(path, '.identity');
  const names = await readdir(path);
  const allowed = phase === 'publish' || phase === 'cleanup' ? ['.identity', '.origin', 'payload.part', '.sealed', 'payload.json'] : ['.identity'];
  if (phase === 'cleanup') allowed.push(...names.filter(name => name.startsWith('.discard-')));
  if (initialize ? names.length !== 0 : !names.includes('.identity') || names.some(name => !allowed.includes(name))) {
    throw new Error('Unexpected export directory contents');
  }
  const marker = await lstat(anchor, { bigint: true });
  if (!marker.isFile() || marker.uid !== dir.uid || marker.size !== 0n || marker.dev !== dir.dev
    || (marker.mode & 0o7777n) !== 0o600n || marker.nlink !== (initialize ? 1n : 2n)) {
    throw new Error('Unsafe export anchor');
  }
  if (initialize) {
    await link(anchor, inside);
    for (const name of [inside, path, root]) {
      const fd = await open(name, name === inside ? constants.O_RDONLY | constants.O_NOFOLLOW : directoryFlags);
      try { await fd.sync(); } finally { await fd.close(); }
    }
  }
  const identity = await lstat(inside, { bigint: true });
  if (!identity.isFile() || identity.nlink !== 2n || identity.dev !== marker.dev || identity.ino !== marker.ino) {
    throw new Error('Export identity mismatch');
  }
  return path;
}

async function stageOnce(root: string, row: Attempt, bytes: Uint8Array, live: () => Promise<boolean>) {
  if (row.directoryDev === null || row.directoryIno === null) return null;
  const pin = { dev: BigInt(row.directoryDev), ino: BigInt(row.directoryIno) };
  const path = await namespace(root, row.directoryId, pin, 'stage');
  if (!await live()) return null;
  const dir = await open(path, directoryFlags);
  try {
    // Only this exclusive writer may seal. A lone part is never recoverable.
    let written: Pin;
    const part = join(path, 'payload.part');
    const origin = join(path, '.origin');
    const file = await open(part,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {
      await file.chmod(0o600);
      // Persist both names of the empty inode before exposing even one byte.
      // Origin proves creation only. Completion requires a separate seal.
      const empty = await file.stat({ bigint: true });
      if (empty.dev !== pin.dev || empty.size !== 0n) throw new Error('Unexpected staging inode');
      await link(part, origin);
      await file.sync();
      await dir.sync();
      await checkPayload(part, empty, 2n, true);
      await checkPayload(origin, empty, 2n, true);
      if (!await live()) throw new Error('Expired before writing');
      await file.writeFile(bytes);
      await file.sync();
      const info = await file.stat({ bigint: true });
      if (info.size !== BigInt(bytes.length)) throw new Error('Incomplete export');
      written = info;
    } finally { await file.close(); }
    if (!await live()) throw new Error('Expired before sealing');
    await checkPayload(part, written, 2n);
    await checkPayload(origin, written, 2n);
    await link(part, join(path, '.sealed'));
    await checkPayload(join(path, '.sealed'), written, 3n);
    await dir.sync();
  } finally { await dir.close(); }
  return { jobId: row.jobId, generation: row.generation, directoryId: row.directoryId, ...pin };
}

export async function bindExportReservation(handle: DbHandle, root: string, pin: Pin) {
  const run = await bindAttempt(handle, root, pin);
  return (key: Request) => run(key);
}

// Synthetic staging only. Success confers no authority to publish, read or unlink.
export async function bindExportStaging(handle: DbHandle, root: string, pin: Pin) {
  const run = await bindAttempt(handle, root, pin);
  return async (key: Request, payload: Uint8Array) => {
    if (!(payload instanceof Uint8Array) || payload.byteLength < 1 || payload.byteLength > 65536) {
      throw new RangeError('Invalid staging payload size');
    }
    return (await run(key, new Uint8Array(payload))) !== null;
  };
}

/**
 * Trusted provisioning must establish one local inode across all participants.
 * Never derive root or slot identity from a request. Future writers and GC must
 * take this same slot first and independently revalidate DB authority. A receipt
 * only identifies a directory. Any failure burns an already created marker.
 */
async function verifiedSlot(root: string, { dev, ino }: Pin) {
  const withSlot = await bindExportSlot(root);
  async function verifySlot() {
    const path = join(root, '.slot-0');
    const slot = await lstat(path, { bigint: true });
    if (!slot.isFile() || slot.nlink !== 1n || slot.dev !== dev || slot.ino !== ino
      || (await lstat(root, { bigint: true })).dev !== dev || !supported.has((await statfs(path)).type)) {
      throw new Error('Unverified local export slot');
    }
  }
  await verifySlot();
  return { withSlot, verifySlot };
}

async function bindAttempt(
  { pool }: DbHandle, root: string, pin: Pin,
) {
  const { dev } = pin;
  const { withSlot, verifySlot } = await verifiedSlot(root, pin);
  return ({ ownerId, jobId, generation, expectedReadyId }: Request, bytes?: Uint8Array) => withSlot(async () => {
    const { users, accountExportJobs: jobs, accountExportAttempts: attempts } = schema;
    const receipt = await transaction(pool, async (tx) => {
      const [owner] = await tx.select({ id: users.id }).from(users).where(and(
        eq(users.id, ownerId), eq(users.status, 'ACTIVE'), isNull(users.deletedAt),
      )).for('update');
      if (!owner) return null;
      const rows = await tx.select().from(jobs).where(and(
        eq(jobs.ownerId, ownerId), inArray(jobs.status, ['READY', 'RUNNING']),
      )).orderBy(jobs.id).for('update');
      const active = rows.find((row) => row.status === 'RUNNING');
      if (!active || active.id !== jobId || active.attempts !== generation || active.expectedReadyId !== expectedReadyId
        || (rows.find((row) => row.status === 'READY')?.id ?? null) !== expectedReadyId) return null;
      const [registration] = await tx.select().from(attempts).where(and(
        eq(attempts.jobId, jobId), eq(attempts.generation, generation),
      )).for('update');
      if (!registration) return null;

      // The above rows stay locked. Only time can change on this connection.
      const live = async () => {
        const [row] = await tx.select({ id: jobs.id }).from(jobs).where(and(
          eq(jobs.id, jobId), eq(jobs.ownerId, ownerId), eq(jobs.attempts, generation), eq(jobs.status, 'RUNNING'),
          sql`${jobs.leaseUntil} > clock_timestamp() AND ${jobs.prepareUntil} > clock_timestamp()`,
        ));
        return !!row;
      };
      await verifySlot();
      if (!await live()) return null;
      if (bytes) {
        const staged = await stageOnce(root, registration, bytes, live);
        await verifySlot();
        if (!await live()) throw new Error('Export lease expired during staging');
        return staged;
      }
      if (registration.directoryDev !== null) throw new Error('Occupied export directory');
      const result = await reserveExportDirectory(root, registration);
      await verifySlot();
      // Evidence of this one creation only. Inodes can be recycled. Never infer
      // ownership or permission to write/delete from a later stat or this pair.
      if (result.dev !== dev) throw new Error('Export directory changed');
      await namespace(root, registration.directoryId, result, 'reserve');
      if (!await live()) throw new Error('Export lease expired during reservation');
      const [saved] = await tx.update(attempts).set({
        directoryDev: result.dev.toString(), directoryIno: result.ino.toString(),
      }).where(and(eq(attempts.jobId, jobId), eq(attempts.generation, generation),
        eq(attempts.directoryId, result.directoryId), isNull(attempts.directoryDev), isNull(attempts.directoryIno),
      )).returning({ id: attempts.directoryId });
      if (!saved || !await live()) throw new Error('Export receipt not confirmed');
      return result;
    });
    await verifySlot();
    return receipt;
  });
}

async function checkPayload(name: string, pin: Pin, links: bigint, allowEmpty = false) {
  const file = await lstat(name, { bigint: true });
  if (!file.isFile() || file.dev !== pin.dev || file.ino !== pin.ino || file.nlink !== links
    || file.uid !== BigInt(process.geteuid!()) || (file.mode & 0o7777n) !== 0o600n
    || (!allowEmpty && file.size === 0n) || file.size > 65536n) throw new Error('Unsafe export payload');
}

// Keep the seal and part as witnesses across an uncertain COMMIT. Never
// reconstruct a seal from bytes. Only cooperating writers may access this root.
async function promoteSealed(root: string, row: Attempt) {
  if (row.directoryDev === null || row.directoryIno === null) throw new Error('Missing export receipt');
  const pin = { dev: BigInt(row.directoryDev), ino: BigInt(row.directoryIno) };
  const path = await namespace(root, row.directoryId, pin, 'publish');
  const part = join(path, 'payload.part');
  const seal = join(path, '.sealed');
  const final = join(path, 'payload.json');
  const dir = await open(path, directoryFlags);
  try {
    const inode = await lstat(seal, { bigint: true });
    if (inode.dev !== pin.dev) throw new Error('Foreign export device');
    const retry = (await readdir(path)).includes('payload.json');
    const origin = join(path, '.origin');
    for (const name of [part, origin, seal]) await checkPayload(name, inode, retry ? 4n : 3n);
    if (!retry) await link(seal, final);
    // Also completes a retry after an interruption between link and fsync.
    await dir.sync();
    for (const name of [part, origin, seal, final]) await checkPayload(name, inode, 4n);
  } finally { await dir.close(); }
}

export async function bindDurablePublication({ pool }: DbHandle, root: string, pin: Pin) {
  const { withSlot, verifySlot } = await verifiedSlot(root, pin);
  return ({ ownerId, jobId, generation, expectedReadyId }: Request) => withSlot(async () => {
    await verifySlot();
    const key = { ownerId, jobId, generation, expectedReadyId };
    // Drizzle nests the queue transaction as a savepoint on this same client.
    // Queue locks owner and jobs first. Hold the slot through the outer COMMIT.
    return transaction(pool, tx => publishAccountExport(tx, key, async locked => {
      const { accountExportAttempts: attempts, accountExportJobs: jobs } = schema;
      const [row] = await tx.select().from(attempts).where(and(
        eq(attempts.jobId, locked.jobId), eq(attempts.generation, locked.generation),
      )).for('update');
      if (!row) throw new Error('Missing export registration');
      await verifySlot();
      const [live] = await tx.select({ id: jobs.id }).from(jobs).where(and(
        eq(jobs.id, locked.jobId), eq(jobs.attempts, locked.generation), eq(jobs.status, 'RUNNING'),
        sql`${jobs.leaseUntil} > clock_timestamp() AND ${jobs.prepareUntil} > clock_timestamp()`,
      ));
      if (!live) throw new Error('Expired before export promotion');
      await promoteSealed(root, row);
      await verifySlot();
      return { ...locked, durable: true };
    }));
  });
}

// Only the cleaner can create a discard link in this cooperative private root.
// Persist it before removing any witness. Remove names in reverse creation order,
// syncing every prefix so recovery never has to adopt a lone part or seal.
async function removeContent(root: string, row: Attempt, pin: Pin) {
  const path = await namespace(root, row.directoryId, pin, 'cleanup');
  const dir = await open(path, directoryFlags);
  try {
    const names = (await readdir(path)).filter(name => name !== '.identity');
    if (!names.length) {
      await dir.sync();
      return 'empty' as const;
    }
    const pending = names.find(name => name.startsWith('.discard-'));
    // New forms have 2 (partial), 3 (sealed) or 4 (promoted) links.
    // Preserve cleanup of legacy sealed pairs/triples and their old unlink order.
    // With a discard witness only an exact suffix plus that one link is valid.
    const hasOrigin = names.includes('.origin');
    const source = join(path, hasOrigin ? '.origin' : '.sealed');
    const inode = await lstat(pending ? join(path, pending) : source, { bigint: true });
    const discard = `.discard-${row.directoryId}-${inode.dev}-${inode.ino}`;
    const order = hasOrigin
      ? ['payload.json', '.sealed', 'payload.part', '.origin']
      : ['payload.json', 'payload.part', '.sealed'];
    const allowEmpty = !names.includes('.sealed') && (hasOrigin || names.length === 1);
    const remaining = order.filter(name => names.includes(name));
    const suffix = order.slice(order.length - remaining.length);
    if (inode.dev !== pin.dev || (pending ? pending !== discard : remaining.length < 2)
      || names.length !== remaining.length + Number(!!pending)
      || remaining.some((name, i) => name !== suffix[i])) throw new Error('Ambiguous export contents');
    for (const name of names) await checkPayload(join(path, name), inode, BigInt(names.length), allowEmpty);
    const witness = join(path, discard);
    if (!pending) await link(source, witness);
    await dir.sync();
    let links = BigInt(remaining.length + 1);
    for (const name of [...remaining, discard]) {
      await checkPayload(witness, inode, links, allowEmpty);
      await checkPayload(join(path, name), inode, links, allowEmpty);
      await unlink(join(path, name));
      await dir.sync();
      links--;
    }
    return 'removed' as const;
  } finally { await dir.close(); }
}

// Only committed terminal states and monotonically superseded generations
// survive loss of this transaction as fences. Expiry alone is insufficient.
export async function bindExportContentCleanup({ pool }: DbHandle, root: string, pin: Pin) {
  const { withSlot, verifySlot } = await verifiedSlot(root, pin);
  return (jobId: string, generation: number) => withSlot(async () => {
    const { users, accountExportJobs: jobs, accountExportAttempts: attempts } = schema;
    return transaction(pool, async tx => {
      const [hint] = await tx.select({ owner: jobs.ownerId }).from(jobs).where(eq(jobs.id, jobId));
      if (!hint) return 'protected' as const;
      if (hint.owner !== null) {
        const [owner] = await tx.select({ id: users.id }).from(users).where(eq(users.id, hint.owner)).for('update');
        if (!owner) return 'protected' as const;
      }
      // 0057 prevents a detached job from acquiring another owner.
      const [job] = await tx.select().from(jobs).where(eq(jobs.id, jobId)).for('update');
      if (!job || job.ownerId !== hint.owner || (job.ownerId === null && job.status !== 'REVOKED')
        || generation > job.attempts || (generation === job.attempts
          && job.status !== 'REVOKED' && job.status !== 'FAILED')) return 'protected' as const;
      const [row] = await tx.select().from(attempts).where(and(
        eq(attempts.jobId, jobId), eq(attempts.generation, generation),
      )).for('update');
      if (!row || row.directoryDev === null || row.directoryIno === null) return 'protected' as const;
      await verifySlot();
      return removeContent(root, row, { dev: BigInt(row.directoryDev), ino: BigInt(row.directoryIno) });
    });
  });
}

async function readPublished(root: string, row: Attempt) {
  if (row.directoryDev === null || row.directoryIno === null) return null;
  const pin = { dev: BigInt(row.directoryDev), ino: BigInt(row.directoryIno) };
  const path = await namespace(root, row.directoryId, pin, 'publish');
  const inode = await lstat(join(path, '.sealed'), { bigint: true });
  if (inode.dev !== pin.dev) throw new Error('Foreign export device');
  const verify = async () => {
    for (const name of ['.origin', 'payload.part', '.sealed', 'payload.json']) {
      await checkPayload(join(path, name), inode, 4n);
    }
  };
  await verify();
  const fd = await open(join(path, 'payload.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await fd.stat({ bigint: true });
    if (!opened.isFile() || opened.dev !== inode.dev || opened.ino !== inode.ino || opened.nlink !== 4n
      || opened.size !== inode.size || opened.size < 1n || opened.size > 65536n
      || opened.uid !== BigInt(process.geteuid!()) || (opened.mode & 0o7777n) !== 0o600n) {
      throw new Error('Unexpected open export');
    }
    const bytes = new Uint8Array(Number(opened.size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await fd.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new Error('Short export read');
      offset += bytesRead;
    }
    const after = await fd.stat({ bigint: true });
    if (after.ctimeNs !== opened.ctimeNs || after.size !== opened.size) throw new Error('Changed export');
    await verify();
    return bytes;
  } finally { await fd.close(); }
}

// No sliding extension here. SessionService owns renewal. Session lookups are
// non-locking so logout can commit even during I/O. The final READ COMMITTED
// statement snapshot orders the read against logout. Owner, job and attempt
// stay locked through COMMIT against deletion, merge and replacement.
export async function bindReadyExportRead({ pool }: DbHandle, root: string, pin: Pin) {
  const { withSlot, verifySlot } = await verifiedSlot(root, pin);
  return async (token: string, jobId: string) => {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token) || typeof jobId !== 'string') return null;
    const hash = sessionTokenHash(token);
    return withSlot(() => transaction(pool, async tx => {
      await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL READ COMMITTED`);
      const { sessions, users, accountExportJobs: jobs, accountExportAttempts: attempts } = schema;
      const live = and(eq(sessions.tokenHash, hash), isNull(sessions.revokedAt),
        sql`${sessions.expiresAt} > clock_timestamp()`,
        sql`${sessions.createdAt} + ${SESSION_MAX_MS} * interval '1 millisecond' > clock_timestamp()`);
      const [session] = await tx.select({ id: sessions.id, owner: sessions.userId }).from(sessions).where(live);
      if (!session) return null;
      const active = and(eq(users.id, session.owner), eq(users.status, 'ACTIVE'), isNull(users.deletedAt));
      const [owner] = await tx.select({ id: users.id }).from(users).where(active).for('share');
      if (!owner) return null;
      const ready = and(eq(jobs.id, jobId), eq(jobs.ownerId, owner.id), eq(jobs.status, 'READY'));
      const [job] = await tx.select().from(jobs).where(ready).for('share');
      if (!job) return null;
      const [row] = await tx.select().from(attempts).where(and(
        eq(attempts.jobId, job.id), eq(attempts.generation, job.attempts),
      )).for('share');
      if (!row) return null;
      const authorized = async () => {
        const [match] = await tx.select({ id: sessions.id }).from(sessions)
          .innerJoin(users, eq(users.id, sessions.userId)).innerJoin(jobs, eq(jobs.ownerId, users.id))
          .where(and(live, eq(sessions.id, session.id), active, ready, eq(jobs.attempts, row.generation)));
        return !!match;
      };
      await verifySlot();
      if (!await authorized()) return null;
      const bytes = await readPublished(root, row);
      await verifySlot();
      return await authorized() ? bytes : null;
    }));
  };
}
