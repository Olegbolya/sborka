import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Идемпотентная публикация всех сборок-магнитов рилсов в БД Блоккера:
 *  - системный автор reelsauthor00001 с подпиской тарифа ADMIN (без ограничений прохождений);
 *  - опубликованные проекты (slug из publish-payloads.json) с allowCopy: true;
 *  - точки доступа (qr-reelXX -> QR, ig-/yt-reelXX -> LINK);
 *  - системные шаблоны с публичными страницами /t/<slug> и кнопкой «Собрать такую же».
 *
 * Запуск на сервере: BLOKUM_CURRENT_DIR="$HOME/blokum/current" node --env-file="$HOME/blokum/shared/.env.prod" seed-reels-db.mjs
 * Локальная проверка без БД: node studio/cartoon/reels-pack/tools/seed-reels-db.mjs --dry-run
 */
const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = process.env.BLOKUM_CURRENT_DIR || join(__dirname, '..', '..', '..', '..');
const { createDb, seedPlans } = await import(pathToFileURL(join(REPO_ROOT, 'packages', 'db', 'dist', 'index.js')).href);
const { ProjectDocument, pdFieldsOf, validateDocument } = await import(pathToFileURL(join(REPO_ROOT, 'packages', 'schema', 'dist', 'index.js')).href);
const ASSEMBLIES_DIR = join(__dirname, '..', 'assemblies');
const DRY_RUN = process.argv.includes('--dry-run');

const AUTHOR_ID = 'reelsauthor00001';
const SUB_ID = 'reelssubadmin001';

const payloads = JSON.parse(readFileSync(join(ASSEMBLIES_DIR, 'publish-payloads.json'), 'utf8'));
const prepared = payloads.map((item, idx) => {
  const raw = JSON.parse(readFileSync(join(__dirname, '..', item.documentFile), 'utf8'));
  const doc = ProjectDocument.parse(raw);
  const errors = validateDocument(doc).filter((i) => i.severity === 'error');
  if (errors.length > 0) {
    throw new Error(`Сборка ${item.slug} содержит ошибки валидации: ${JSON.stringify(errors)}`);
  }
  const pd = pdFieldsOf(doc);
  if (pd.length > 0) {
    throw new Error(`Сборка ${item.slug} не должна собирать ПД: ${pd.join(', ')}`);
  }
  const docJson = JSON.stringify(doc);
  const sha256 = createHash('sha256').update(docJson).digest('hex');
  return { ...item, sort: idx + 1, doc, docJson, sha256 };
});

if (DRY_RUN) {
  console.log(`DRY-RUN OK: проверено сборок — ${prepared.length}`);
  for (const item of prepared) {
    console.log(
      `  [${item.reelId}] /s/${item.slug} · /t/${item.slug} · «${item.name}» · экранов: ${item.doc.screens.length} · точек: ${item.accessPoints.length} · ПД: 0 · sha256: ${item.sha256.slice(0, 12)}`,
    );
  }
  process.exit(0);
}

const handle = createDb(process.env.DATABASE_URL, { max: 1, applicationName: 'blokum-reels-seed' });
try {
  await seedPlans(handle.db);
  const client = await handle.pool.connect();
  try {
    await client.query('BEGIN');

    await client.query(
      `INSERT INTO users (id, display_name, role, status, age_confirmed_at)
       VALUES ($1, $2, 'USER', 'ACTIVE', NOW())
       ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name, status = 'ACTIVE', deleted_at = NULL`,
      [AUTHOR_ID, 'Блоккер · Рилсы'],
    );

    await client.query(
      `INSERT INTO subscriptions (id, user_id, plan_code, period, status, current_period_start, current_period_end, renew_mode, trial)
       VALUES ($1, $2, 'ADMIN', 'YEAR', 'ACTIVE', NOW(), NOW() + INTERVAL '100 years', 'LINK', false)
       ON CONFLICT (id) DO UPDATE SET plan_code = 'ADMIN', status = 'ACTIVE', current_period_end = NOW() + INTERVAL '100 years', canceled_at = NULL`,
      [SUB_ID, AUTHOR_ID],
    );

    for (const item of prepared) {
      const projectId = `reelproj_${item.slug}`;
      const versionId = `reelver_${item.slug}_1`;
      const tplId = `reeltpl_${item.slug}`;

      const existing = await client.query('SELECT id, owner_id FROM projects WHERE slug = $1', [item.slug]);
      if (existing.rows.length > 0 && existing.rows[0].owner_id !== AUTHOR_ID) {
        throw new Error(`Адрес /s/${item.slug} уже занят проектом другого владельца (${existing.rows[0].id}).`);
      }

      await client.query(
        `INSERT INTO projects (id, owner_id, title, slug, status, moderation_status, settings, published_at, deleted_at)
         VALUES ($1, $2, $3, $4, 'PUBLISHED', 'NONE', '{"allowCopy":true}'::jsonb, NOW(), NULL)
         ON CONFLICT (id) DO UPDATE SET
           title = EXCLUDED.title,
           slug = EXCLUDED.slug,
           status = 'PUBLISHED',
           moderation_status = 'NONE',
           settings = EXCLUDED.settings,
           published_at = COALESCE(projects.published_at, NOW()),
           deleted_at = NULL,
           updated_at = NOW()`,
        [projectId, AUTHOR_ID, item.name, item.slug],
      );

      await client.query(
        `INSERT INTO project_versions (id, project_id, number, document, schema_version, sha256, kind, created_by_id)
         VALUES ($1, $2, 1, $3::jsonb, 1, $4, 'PUBLISHED', $5)
         ON CONFLICT (id) DO UPDATE SET
           document = EXCLUDED.document,
           sha256 = EXCLUDED.sha256,
           kind = 'PUBLISHED'`,
        [versionId, projectId, item.docJson, item.sha256, AUTHOR_ID],
      );

      await client.query(
        `UPDATE projects SET draft_version_id = $1, published_version_id = $1, updated_at = NOW() WHERE id = $2`,
        [versionId, projectId],
      );

      for (const code of item.accessPoints) {
        const apId = `reelap_${code.replace(/-/g, '_')}`;
        const kind = code.startsWith('qr-') ? 'QR' : 'LINK';
        const label = code.startsWith('qr-')
          ? `QR из ролика ${item.reelId}`
          : code.startsWith('ig-')
            ? `Instagram Reels ${item.reelId}`
            : `YouTube Shorts ${item.reelId}`;
        await client.query(
          `INSERT INTO access_points (id, project_id, code, kind, label, active)
           VALUES ($1, $2, $3, $4, $5, true)
           ON CONFLICT (code) DO UPDATE SET
             project_id = EXCLUDED.project_id,
             kind = EXCLUDED.kind,
             label = EXCLUDED.label,
             active = true`,
          [apId, projectId, code, kind, label],
        );
      }

      const existingTpl = await client.query(
        'SELECT id FROM templates WHERE slug = $1 AND deleted_at IS NULL AND id <> $2',
        [item.slug, tplId],
      );
      if (existingTpl.rows.length > 0) {
        throw new Error(`Адрес шаблона /t/${item.slug} уже занят другим шаблоном (${existingTpl.rows[0].id}).`);
      }

      await client.query(
        `INSERT INTO templates (id, owner_id, name, category, document, source_project_id, slug, example_project_id, is_system, sort, published_at, deleted_at)
         VALUES ($1, NULL, $2, $3, $4::jsonb, $5, $6, $5, true, $7, NOW(), NULL)
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name,
           category = EXCLUDED.category,
           document = EXCLUDED.document,
           source_project_id = EXCLUDED.source_project_id,
           slug = EXCLUDED.slug,
           example_project_id = EXCLUDED.example_project_id,
           is_system = true,
           sort = EXCLUDED.sort,
           published_at = COALESCE(templates.published_at, NOW()),
           deleted_at = NULL`,
        [tplId, item.name, item.category, item.docJson, projectId, item.slug, item.sort],
      );

      console.log(`✓ Опубликована сборка /s/${item.slug} и шаблон /t/${item.slug} (точек доступа: ${item.accessPoints.length})`);
    }

    await client.query('COMMIT');
    console.log(`ГОТОВО: опубликовано сборок рилсов — ${prepared.length}`);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
} finally {
  await handle.close();
}
