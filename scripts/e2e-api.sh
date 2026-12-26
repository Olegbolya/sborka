#!/usr/bin/env bash
# Starts the API for the e2e run (A-01, ADR-036): makes sure PostgreSQL is reachable, applies migrations, runs the API.
# Locally the database comes from `scripts/dev-services.sh`; on a CI runner without a database service
# (the E2E job has none) a throw-away `postgres:16` container is started, like the «Проверки» job does. Redis, which the
# media queue needs (uploading a file puts a job in it), is handled the same way.
set -euo pipefail

DATABASE_URL="${DATABASE_URL:-postgresql://blokum:blokum@127.0.0.1:5432/blokum_test}"
export DATABASE_URL
# The opt-in browser acceptance uses only the disposable local PostgreSQL fixture.
if [[ "${E2E_ACCOUNT_EXPORT:-0}" == 1 && "$DATABASE_URL" != 'postgresql://blokum:blokum@127.0.0.1:5432/blokum_test' ]]; then
  echo "E2E_ACCOUNT_EXPORT requires the local blokum_test fixture" >&2
  exit 1
fi

db_up() { (exec 3<>/dev/tcp/127.0.0.1/5432) 2>/dev/null; }
redis_up() { (exec 3<>/dev/tcp/127.0.0.1/6379) 2>/dev/null; }

if ! db_up; then
  if command -v pg_ctlcluster >/dev/null 2>&1; then
    bash scripts/dev-services.sh || true
  fi
fi
if ! db_up && command -v docker >/dev/null 2>&1; then
  docker rm -f blokum-e2e-pg >/dev/null 2>&1 || true
  docker run -d --name blokum-e2e-pg -p 5432:5432 \
    -e POSTGRES_USER=blokum -e POSTGRES_PASSWORD=blokum -e POSTGRES_DB=blokum_test postgres:16 >/dev/null
  for _ in $(seq 1 60); do
    docker exec blokum-e2e-pg pg_isready -U blokum >/dev/null 2>&1 && break
    sleep 1
  done
fi
if ! db_up; then
  echo "PostgreSQL недоступен на 127.0.0.1:5432 — e2e входа не может запустить API" >&2
  exit 1
fi

if ! redis_up; then
  if command -v redis-server >/dev/null 2>&1; then
    redis-server --daemonize yes --port 6379 >/dev/null || true
    for _ in $(seq 1 10); do
      redis_up && break
      sleep 0.5
    done
  fi
  if ! redis_up && command -v docker >/dev/null 2>&1; then
    docker rm -f blokum-e2e-redis >/dev/null 2>&1 || true
    docker run -d --name blokum-e2e-redis -p 6379:6379 redis:7 >/dev/null
    for _ in $(seq 1 30); do
      redis_up && break
      sleep 1
    done
  fi
fi
if ! redis_up; then
  echo "Redis недоступен на 127.0.0.1:6379 — очередь медиа не заработает" >&2
  exit 1
fi

pnpm db:migrate
# Все участники e2e приходят с одного адреса: лимит стартов по адресу (TS-13) для них отодвинут; его проверяет тест API.
export PLAY_STARTS_PER_HOUR_PER_IP="${PLAY_STARTS_PER_HOUR_PER_IP:-1000000}"
export ROOM_JOINS_PER_HOUR_PER_IP="${ROOM_JOINS_PER_HOUR_PER_IP:-1000000}"
# То же для жалоб (TS-11): их ограничение по адресу проверяет тест API.
export REPORTS_PER_HOUR_PER_IP="${REPORTS_PER_HOUR_PER_IP:-1000000}"
# Один тестовый аккаунт публикует много сборок: ограничения новичков (TS-06) в e2e выключены; ограничения проверяет тест API.
export NEW_ACCOUNT_HOURS="${NEW_ACCOUNT_HOURS:-0}"
# Возрастная категория (P8.7) в e2e не обязательна: сотни тестов публикуют сборки без неё; правило проверяет тест API.
export REQUIRE_AGE_RATING="${REQUIRE_AGE_RATING:-0}"
# A-02 · ADR-154: the server requires accepted documents; e2e accounts of many tests are made without the onboarding page.
export REQUIRE_CONSENTS="${REQUIRE_CONSENTS:-0}"
# Администраторы e2e (AD-01): эти номера в эмуляторе VK ID и Яндекс ID получают роль при входе; обычные тесты их не используют.
# 01–04 — вход администратора (A6); 11–13 и 21–23 — админка (P9.3): по три администратора на проект Playwright, они идут рядом; 31 и 32 — промокоды (P7.5), по одному.
export ADMIN_ACCOUNTS="${ADMIN_ACCOUNTS:-vk:700000000001,vk:700000000003,yandex:700000000002,yandex:700000000004,vk:700000000011,vk:700000000012,vk:700000000013,vk:700000000021,vk:700000000022,vk:700000000023,vk:700000000031,vk:700000000032,vk:700000000033,vk:700000000034,vk:700000000035,vk:700000000036,vk:700000000037,vk:700000000038,vk:700000000039,vk:700000000040,vk:700000000041,vk:700000000042,vk:700000000043,vk:700000000044,vk:700000000045,vk:700000000046,vk:700000000047,vk:700000000048,vk:700000000049,vk:700000000050,vk:700000000051,vk:700000000052}"
# Настройку второго фактора тест проходит с нуля: администраторы прошлого запуска стираются (сборки и данные уходят вместе с ними).
# Вход администратора по логину и паролю (AD-01): тестовый администратор создаётся при запуске API; его прошлый запуск стирается тем же способом.
# D-07: проверочное сообщество ВКонтакте (ненастоящий ключ): e2e проходит привязку диалога целиком; отправка в настоящий ВК
# с этим ключом отклоняется, и это не мешает — уведомления во ВКонтакте необязательные (ADR-110).
export VK_GROUP_TOKEN="${VK_GROUP_TOKEN:-e2e-ненастоящий-ключ}"
export VK_GROUP_ID="${VK_GROUP_ID:-230000001}"
export VK_GROUP_SCREEN_NAME="${VK_GROUP_SCREEN_NAME:-blokker_e2e}"
export VK_CALLBACK_SECRET="${VK_CALLBACK_SECRET:-e2e-callback-secret}"
export VK_CALLBACK_CONFIRMATION="${VK_CALLBACK_CONFIRMATION:-e2e00001}"
export ADMIN_LOGIN="${ADMIN_LOGIN:-e2e-admin}"
export ADMIN_PASSWORD="${ADMIN_PASSWORD:-Проверочный-пароль-2026}"
if command -v psql >/dev/null 2>&1; then
  psql "$DATABASE_URL" -q -c "DELETE FROM users WHERE id IN (SELECT user_id FROM admin_credentials)" >/dev/null 2>&1 || true
  # AD-10: items of the library keep the administrator who confirmed the rights — they go first, or the administrator stays.
  psql "$DATABASE_URL" -q -c "DELETE FROM library_items WHERE rights_confirmed_by_id IN (SELECT user_id FROM auth_identities WHERE provider_user_id LIKE '7000000000__')" >/dev/null 2>&1 || true
  psql "$DATABASE_URL" -q -c "DELETE FROM users WHERE id IN (SELECT user_id FROM auth_identities WHERE provider_user_id LIKE '7000000000__')" >/dev/null 2>&1 || true
fi
# ADR-133: плеер отдаёт только обработанные файлы (READY), поэтому вместе с API работает воркер — e2e проходит настоящий путь
# «загрузка → обработка → показ». Антивируса в CI нет: обязательность сканеров выключена только здесь (в рабочей среде они обязательны).
export MEDIA_REQUIRE_SCANNERS="${MEDIA_REQUIRE_SCANNERS:-0}"
EXPORT_TMP=''
WORKER_PID=''
cleanup() {
  if [[ -n "$WORKER_PID" ]]; then kill "$WORKER_PID" 2>/dev/null || true; fi
  if [[ -n "$EXPORT_TMP" ]]; then rm -rf -- "$EXPORT_TMP"; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
if [[ "${E2E_ACCOUNT_EXPORT:-0}" == 1 ]]; then
  EXPORT_TMP="$(mktemp -d /tmp/blokum-export-e2e.XXXXXXXX)"
  ACCOUNT_EXPORT_ROOT="$EXPORT_TMP/account-exports"
  mkdir -m 700 -- "$ACCOUNT_EXPORT_ROOT"
  slot="$ACCOUNT_EXPORT_ROOT/.slot-0"
  (umask 077; : > "$slot")
  ACCOUNT_EXPORT_SLOT_DEV="$(stat -c '%d' -- "$slot")"
  ACCOUNT_EXPORT_SLOT_INO="$(stat -c '%i' -- "$slot")"
  export ACCOUNT_EXPORT_ENABLED=1 ACCOUNT_EXPORT_ROOT ACCOUNT_EXPORT_SLOT_DEV ACCOUNT_EXPORT_SLOT_INO
fi
pnpm --filter @blokum/worker start &
WORKER_PID=$!
if [[ "${E2E_ACCOUNT_EXPORT:-0}" == 1 ]]; then
  NODE_ENV='test' pnpm --filter @blokum/api start
else
  pnpm --filter @blokum/api start
fi
