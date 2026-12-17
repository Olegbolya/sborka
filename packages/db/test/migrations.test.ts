import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkDatabase } from '../src/client.js';
import { runMigrations } from '../src/migrate.js';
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
    expect(expected).toHaveLength(71);
    for (const name of expected) expect(actual, `нет таблицы ${name}`).toContain(name);
  }, 15_000);

  it('повторный запуск ничего не ломает', async () => {
    await runMigrations(t.db);
    await runMigrations(t.db);
    const applied = await t.db.execute<{ n: string }>(sql`select count(*)::text as n from drizzle.__drizzle_migrations`);
    expect(Number(applied.rows[0]?.n)).toBe(56);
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
