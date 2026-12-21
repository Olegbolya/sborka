import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkDatabase } from '../src/client.js';
import { MIGRATIONS_FOLDER, runMigrations } from '../src/migrate.js';
import * as schema from '../src/schema/index.js';
import { getTableName, isTable } from 'drizzle-orm';
import { createTestDb, type TestDb } from './helpers.js';

describe('миграции', () => {
  let t: TestDb;
  let pgSkip = false;
  beforeAll(async () => {
    try {
      t = await createTestDb({ migrate: false });
    } catch (e) {
      if ((e as { code?: string }).code === 'ECONNREFUSED') { pgSkip = true; return; }
      throw e;
    }
  });
  afterAll(async () => {
    await t?.drop();
  });
  beforeEach(({ skip }) => { if (pgSkip) skip(); });

  it('применяются к пустой базе и создают все таблицы схемы', async () => {
    await runMigrations(t.db);
    const rows = await t.db.execute<{ table_name: string }>(
      sql`select table_name from information_schema.tables where table_schema = 'public'`,
    );
    const actual = new Set(rows.rows.map((r) => r.table_name));
    const expected = Object.values(schema)
      .filter((v) => isTable(v))
      .map((tbl) => getTableName(tbl));
    expect(expected).toHaveLength(73);
    for (const name of expected) expect(actual, `нет таблицы ${name}`).toContain(name);
  }, 15_000);

  it('обновляет непустую базу после 0053, сохраняя владельца, сборку и её файл', async () => {
    const baseline = '0053_room_plan_limits';
    const journal = JSON.parse(readFileSync(join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8')) as {
      entries: { tag: string }[];
    };
    const stop = journal.entries.findIndex(entry => entry.tag === baseline);
    expect(stop).toBe(53);
    const entries = journal.entries.slice(0, stop + 1);
    const directory = mkdtempSync(join(tmpdir(), 'blokum-upgrade-'));
    let previous: TestDb | undefined;
    try {
      mkdirSync(join(directory, 'meta'));
      writeFileSync(join(directory, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries }));
      for (const { tag } of entries) copyFileSync(join(MIGRATIONS_FOLDER, `${tag}.sql`), join(directory, `${tag}.sql`));
      previous = await createTestDb({ migrate: false });
      await migrate(previous.db, { migrationsFolder: directory });
      const { db } = previous;
      const owner = 'upgrade-owner';
      const project = 'upgrade-project';
      const media = 'upgrade-image';
      const version = 'upgrade-version';
      const frame = JSON.stringify({ schemaVersion: 1, image: { source: 'media', id: media } });
      await db.execute(sql`insert into users (id, display_name) values (${owner}, 'Действующий автор')`);
      await db.execute(sql`insert into projects (id, owner_id, title, slug) values (${project}, ${owner}, 'Старая сборка', 'upgrade-fixture')`);
      await db.execute(sql`insert into media (id, owner_id, kind, status, mime, bytes, sha256, variants)
        values (${media}, ${owner}, 'IMAGE', 'READY', 'image/png', 41, ${'a'.repeat(64)}, '{}'::jsonb)`);
      await db.execute(sql`insert into project_versions (id, project_id, number, document, schema_version, sha256, kind)
        values (${version}, ${project}, 1, ${frame}::jsonb, 1, ${'b'.repeat(64)}, 'DRAFT_SNAPSHOT')`);
      await db.execute(sql`update projects set draft_version_id = ${version} where id = ${project}`);
      expect((await db.execute(sql`select to_regclass('public.account_export_jobs') as jobs`)).rows).toEqual([{ jobs: null }]);

      await runMigrations(db);

      const retained = await db.execute(sql`
        select p.id, p.owner_id, u.display_name, v.document, m.bytes::text, m.storage_prefix
        from projects p join users u on u.id = p.owner_id
        join project_versions v on v.id = p.draft_version_id
        join media m on m.id = v.document->'image'->>'id' and m.owner_id = p.owner_id
        where p.id = ${project}
      `);
      expect(retained.rows).toEqual([{
        id: project, owner_id: owner, display_name: 'Действующий автор', document: JSON.parse(frame),
        bytes: '41', storage_prefix: null,
      }]);
      expect((await db.execute(sql`select count(*)::int as jobs from account_export_jobs`)).rows).toEqual([{ jobs: 0 }]);
      const applied = await db.execute(sql`select count(*)::int as applied from drizzle.__drizzle_migrations`);
      expect(applied.rows).toEqual([{ applied: journal.entries.length }]);
    } finally {
      try { await previous?.drop(); } finally { rmSync(directory, { recursive: true, force: true }); }
    }
  }, 25_000);

  it('повторный запуск ничего не ломает', async () => {
    const journal = JSON.parse(readFileSync(join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8')) as {
      entries: { tag: string }[];
    };
    const sqlFiles = readdirSync(MIGRATIONS_FOLDER).filter((name) => name.endsWith('.sql')).sort();
    expect(sqlFiles).toEqual(journal.entries.map(({ tag }) => `${tag}.sql`).sort());

    const expected = readMigrationFiles({ migrationsFolder: MIGRATIONS_FOLDER })
      .map(({ hash, folderMillis }) => ({ hash, created_at: String(folderMillis) }));
    const applied = async () => (await t.db.execute<{ hash: string; created_at: string }>(
      sql`select hash, created_at::text from drizzle.__drizzle_migrations order by id`,
    )).rows;
    await runMigrations(t.db);
    expect(await applied()).toEqual(expected);
    await runMigrations(t.db);
    expect(await applied()).toEqual(expected);
  });

  it('P7.4 · ADR-114: после миграций пробный период без карты есть только у «Автора» (3 дня), у «Плюса» его нет', async () => {
    const rows = await t.db.execute<{ code: string; trial: string | null }>(sql`select code, limits->>'trialDays' as trial from plans order by code`);
    const byCode = Object.fromEntries(rows.rows.map((r) => [r.code, r.trial]));
    expect(byCode).toMatchObject({ AUTHOR: '3', PLUS: null, PRO: null, FREE: null, PASS: null });
  });

  it('checkDatabase отвечает true для живой базы и false для недоступной', async () => {
    expect(await checkDatabase(t.db)).toBe(true);
    const { createDb } = await import('../src/client.js');
    const dead = createDb('postgresql://nobody:x@127.0.0.1:1/none', { max: 1 });
    expect(await checkDatabase(dead.db)).toBe(false);
    await dead.close();
  });
});
