// Opt-in Linux experiment. Build @blokum/db first, then from apps/api run
// node --experimental-transform-types test/experiments/account-export-flock.mjs PORT
// against a disposable loopback PostgreSQL with synthetic:synthetic and blokum_test.
// Requires util-linux flock, trusted stable private root and a shared local inode.
// One permanent slot for every key here. No runtime wiring or cleanup authority.
import assert from 'node:assert/strict';
import { fork, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { constants } from 'node:fs';
import { mkdir, mkdtemp, open, readFile, realpath, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createDb, runMigrations, schema } from '@blokum/db';
import { claimAccountExport, enqueueAccountExport, registerAccountExportAttempt } from '../../../../packages/db/dist/account-export-queue.js';
import { reserveExportDirectory } from '../../src/auth/account-export-directory.ts';

const [, , port, childMode] = process.argv;
assert.equal(process.platform, 'linux');
assert.match(port, /^[1-9][0-9]{0,4}$/);
const url = (name) => `postgresql://synthetic:synthetic@127.0.0.1:${port}/${name}`;

// flock(2) belongs to the open file description. The short-lived helper inherits
// fd 3, and the Node process keeps the same description until its own close/exit.
async function slot(base, busy = false) {
  const fd = await open(join(base, 'slot-0'), constants.O_RDWR | constants.O_NOFOLLOW);
  const lock = spawnSync('/usr/bin/flock', ['-n', '-E', '73', '3'], {
    stdio: ['ignore', 'ignore', 'inherit', fd.fd], timeout: 3000,
  });
  if (busy || lock.status !== 0) await fd.close();
  assert.equal(lock.status, busy ? 73 : 0);
  return fd;
}

async function inspect(client, key) {
  await client.query('begin');
  await client.query("set local lock_timeout = '3s'");
  const owner = await client.query("select id from users where id=$1 and status='ACTIVE' and deleted_at is null for update", [key.owner]);
  assert.equal(owner.rowCount, 1);
  await client.query('select id from account_export_jobs where owner_id=$1 order by id for update', [key.owner]);
  const values = [key.id, key.generation];
  const attempt = await client.query('select directory_id from account_export_attempts where job_id=$1 and generation=$2 for update', values);
  assert.equal(attempt.rowCount, 1);
  const job = await client.query(`select status, attempts,
    status='RUNNING' and attempts=$2 and lease_until>clock_timestamp() and prepare_until>clock_timestamp()
    and expected_ready_id is null and not exists (select from account_export_jobs where owner_id=$3 and status='READY') as live
    from account_export_jobs where id=$1 and owner_id=$3`, [...values, key.owner]);
  assert.equal(job.rowCount, 1);
  return { ...job.rows[0], directoryId: attempt.rows[0].directory_id };
}

async function writer() {
  const [{ name, base, key }] = await once(process, 'message');
  const fd = await slot(base);
  const h = createDb(url(name));
  const c = await h.pool.connect();
  const lost = new Promise((resolve) => c.on('error', resolve));
  try {
    const state = await inspect(c, key);
    if (!state.live) {
      await c.query('rollback');
      process.send('stale');
      return;
    }
    process.send(c.processID);
    assert.equal((await lost).code, '57P01');
    // Already admitted I/O can finish even though the database locks are gone.
    const resume = once(process, 'message');
    process.send('disconnected');
    await resume;
    await reserveExportDirectory(join(base, 'account-exports'), {
      jobId: key.id, generation: key.generation, directoryId: state.directoryId,
    });
    const finish = once(process, 'message');
    process.send('empty-directory');
    await finish;
  } finally {
    c.release(true);
    await h.close();
    await fd.close();
    process.disconnect();
  }
}

async function experiment() {
  const base = await mkdtemp(join(await realpath(tmpdir()), 'export-flock-'));
  const root = join(base, 'account-exports');
  const name = 'blokum_t_' + randomBytes(6).toString('hex');
  const admin = createDb(url('blokum_test'));
  let h;
  let created = false;
  try {
    await mkdir(root, { mode: 0o700 });
    const file = join(base, 'slot-0');
    await writeFile(file, '', { flag: 'wx', mode: 0o600 });
    const inode = (await stat(file, { bigint: true })).ino;
    await admin.pool.query('CREATE DATABASE "' + name + '"');
    created = true;
    h = createDb(url(name));
    await runMigrations(h.db);

    async function collect(key) {
      const c = await h.pool.connect();
      try {
        const state = await inspect(c, key);
        const safe = state.attempts > key.generation || (state.attempts === key.generation && state.status === 'REVOKED');
        if (safe) await rmdir(join(root, state.directoryId)); // empty synthetic fixture only
        await c.query('commit');
        return safe;
      } finally {
        c.release(true);
      }
    }

    async function runChild(key, mode) {
      const child = fork(new URL(import.meta.url), [port, 'writer'], { env: {}, timeout: 15000, killSignal: 'SIGKILL' });
      const exit = once(child, 'exit');
      const receive = async () => (await once(child, 'message', { signal: AbortSignal.timeout(7000) }))[0];
      try {
        child.send({ name, base, key });
        const pid = await receive();
        if (mode === 'stale') {
          assert.equal(pid, 'stale');
          assert.deepEqual(await exit, [0, null]);
          return;
        }
        assert.ok(Number.isInteger(pid));
        const lost = receive();
        // Only the child's own session in this freshly generated database.
        const killed = await h.pool.query('select pg_terminate_backend(pid) as ok from pg_stat_activity where datname=current_database() and pid=$1', [pid]);
        assert.equal(killed.rows[0]?.ok, true);
        assert.equal(await lost, 'disconnected');
        if (mode === 'kill') {
          await h.pool.query("update account_export_jobs set status='REVOKED', lease_until=null, prepare_until=null where id=$1", [key.id]);
        } else {
          await h.pool.query("update account_export_jobs set created_at=now()-interval '2 minutes', lease_until=now()-interval '1 second' where id=$1", [key.id]);
          assert.equal((await claimAccountExport(h.db, key.owner, key.id)).attempts, 2);
        }
        await slot(base, true);
        child.send('resume');
        assert.equal(await receive(), 'empty-directory');
        await slot(base, true);
        // GC has already observed contention. Queue a bounded wait on the
        // same inode, then let the holder finish or kill it without closing.
        const waiter = await open(file, constants.O_RDWR | constants.O_NOFOLLOW);
        try {
          const helper = spawn('/usr/bin/flock', ['-w', '5', '3'], {
            stdio: ['ignore', 'ignore', 'inherit', waiter.fd],
          });
          const acquired = once(helper, 'exit');
          await once(helper, 'spawn');
          if (mode === 'kill') child.kill('SIGKILL');
          else child.send('close');
          assert.deepEqual(await exit, mode === 'kill' ? [null, 'SIGKILL'] : [0, null]);
          assert.deepEqual(await acquired, [0, null]);
          await slot(base, true); // helper exited, GC still owns the lock
          assert.equal(await collect(key), true);
        } finally {
          await waiter.close();
        }
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        await exit;
      }
    }

    for (const mode of ['close', 'kill', 'ready']) {
      const [user] = await h.db.insert(schema.users).values({ displayName: 'synthetic' }).returning();
      const { job } = await enqueueAccountExport(h.db, user.id, null);
      const run = await claimAccountExport(h.db, user.id, job.id);
      const key = { owner: user.id, id: job.id, generation: run.attempts };
      const row = await registerAccountExportAttempt(h.db, key.owner, key.id, key.generation);
      const path = join(root, row.directoryId);
      if (mode === 'ready') {
        const fd = await slot(base);
        try {
          await reserveExportDirectory(root, row);
          await writeFile(join(path, 'result'), 'synthetic', { mode: 0o600, flag: 'wx' });
          // Simulate the observed DB state after a lost successful COMMIT response.
          await h.pool.query("update account_export_jobs set status='READY', lease_until=null, prepare_until=null where id=$1", [job.id]);
        } finally { await fd.close(); }
        const gc = await slot(base);
        try { assert.equal(await collect(key), false); } finally { await gc.close(); }
        assert.equal(await readFile(join(path, 'result'), 'utf8'), 'synthetic');
      } else {
        await runChild(key, mode);
        await runChild(key, 'stale');
        await assert.rejects(stat(path), { code: 'ENOENT' });
      }
      assert.equal((await stat(file, { bigint: true })).ino, inode);
      process.stdout.write('PASS ' + mode + '\n');
    }
  } finally {
    try {
      await h?.close();
      if (created) await admin.pool.query('DROP DATABASE "' + name + '" WITH (FORCE)');
    } finally {
      await admin.close();
      await rm(base, { recursive: true, force: true });
    }
  }
}

if (childMode === 'writer') await writer();
else await experiment();
