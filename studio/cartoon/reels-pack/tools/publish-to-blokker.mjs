import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Утилита публикации 4 сборок-магнитов в Блоккер через API (админка или кабинет).
 * Требует BLOKKER_BASE_URL (по умолчанию https://blokker.ru) и BLOKKER_SESSION_COOKIE (в env, не в Git).
 * Без флага --apply работает в безопасном режиме сухой проверки.
 */
const __dirname = dirname(fileURLToPath(import.meta.url));
const ASSEMBLIES_DIR = join(__dirname, '..', 'assemblies');
const BASE_URL = (process.env.BLOKKER_BASE_URL || 'https://blokker.ru').replace(/\/$/, '');
const COOKIE = process.env.BLOKKER_SESSION_COOKIE || '';
const APPLY = process.argv.includes('--apply');

const payloads = JSON.parse(readFileSync(join(ASSEMBLIES_DIR, 'publish-payloads.json'), 'utf8'));

for (const item of payloads) {
  const docPath = join(__dirname, '..', item.documentFile);
  const doc = JSON.parse(readFileSync(docPath, 'utf8'));
  console.log(`\n[${item.reelId}] ${item.name} -> ${BASE_URL}/s/${item.slug}`);
  console.log(`  Точки доступа: ${item.accessPoints.join(', ')}`);
  console.log(`  QR URL: ${item.targetQrUrl}`);
  if (!APPLY) {
    console.log('  Режим: сухой просмотр (добавьте --apply и BLOKKER_SESSION_COOKIE для отправки)');
    continue;
  }
  if (!COOKIE) {
    throw new Error('Для --apply задайте BLOKKER_SESSION_COOKIE в окружении (не сохраняйте в Git).');
  }
  const createRes = await fetch(`${BASE_URL}/api/v1/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: COOKIE },
    body: JSON.stringify({ title: item.name, slug: item.slug, document: doc }),
  });
  if (!createRes.ok) {
    const errText = await createRes.text();
    throw new Error(`Ошибка создания ${item.slug}: HTTP ${createRes.status} ${errText.slice(0, 200)}`);
  }
  const created = await createRes.json();
  console.log(`  Создан проект id=${created.id ?? 'ok'}`);
}
