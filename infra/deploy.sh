#!/usr/bin/env bash
# Деплой Блоккера на сервер (docs/02-ARCHITECTURE.md §3.3). Запускается workflow «Деплой» по SSH
# от пользователя deploy; переменные приходят через stdin перед текстом скрипта:
#   GH_TOKEN      — временный токен запуска GitHub Actions (только чтение репозитория)
#   REPO          — owner/repo, по умолчанию Olegbolya/sborka
#   DEPLOY_SHA    — полный SHA коммита из доступной истории main для выкладки (по умолчанию — свежий main)
#   DEPLOY_REQUIRE_MAIN_TIP=1 — отложенный запуск workflow не выкладывает устаревший SHA
#   SIMULATE_BROKEN_API=1 — проверка отката: новая сборка API намеренно не запускается
# Для локальной проверки: REPO_URL=file:///путь/к/репозиторию BLOKUM_ROOT=/tmp/... bash infra/deploy.sh
#
# Раскладка на сервере:
#   ~/blokum/repo.git          — голый git-репозиторий (без учётных данных)
#   ~/blokum/releases/<время>-<коммит> — собранные релизы (храним 3 последних)
#   ~/blokum/current -> releases/…     — то, что запущено в PM2
#   ~/blokum/shared/.env.prod  — секреты (создаёт server-setup.sh)
#   ~/blokum/setup/infra       — копия скриптов для владельца (sudo bash /home/deploy/blokum/setup/infra/server-setup.sh)
# Процессы BST (bst-api, bst-renderer) и его файлы скрипт не трогает: команды PM2 — только с --only blokum-*.
set -euo pipefail

APP_ROOT="${BLOKUM_ROOT:-$HOME/blokum}"
REPO="${REPO:-Olegbolya/sborka}"
REPO_DIR="$APP_ROOT/repo.git"
RELEASES="$APP_ROOT/releases"
CURRENT="$APP_ROOT/current"
ENV_FILE="$APP_ROOT/shared/.env.prod"
KEEP_RELEASES=3
API_URL="http://127.0.0.1:${API_PORT:-3100}/api/v1/health"
WEB_URL="http://127.0.0.1:${WEB_PORT:-3110}/healthz"
APPS=(blokum-api blokum-web blokum-worker)

ok() { printf '✓ %s\n' "$1"; }
info() { printf '→ %s\n' "$1"; }
fail() { printf '✗ %s\n' "$1" >&2; exit "${2:-1}"; }

echo "════════════════════════════════════════"
echo " Деплой Блоккера $(date '+%Y-%m-%d %H:%M:%S')"
echo "════════════════════════════════════════"

# ── Код ───────────────────────────────────────────────────────────────────────
mkdir -p "$RELEASES" "$APP_ROOT/shared"
[ -d "$REPO_DIR" ] || git init -q --bare "$REPO_DIR"
if [ -n "${REPO_URL:-}" ]; then
  SOURCE="$REPO_URL"
else
  [ -n "${GH_TOKEN:-}" ] || fail "Нет GH_TOKEN (запускайте через workflow «Деплой»)" 2
  SOURCE="https://x-access-token:${GH_TOKEN}@github.com/${REPO}.git"
fi
info "Получаю код…"
git --git-dir="$REPO_DIR" -c credential.helper= fetch -q --depth 50 "$SOURCE" "+refs/heads/main:refs/heads/main"
MAIN_SHA="$(git --git-dir="$REPO_DIR" rev-parse refs/heads/main)"
SHA="${DEPLOY_SHA:-$MAIN_SHA}"
[[ "$SHA" =~ ^[0-9a-f]{40}$ ]] || fail "Для выкладки нужен полный SHA коммита main"
git --git-dir="$REPO_DIR" cat-file -e "${SHA}^{commit}" 2>/dev/null || fail "Коммит $SHA не найден в доступной истории main"
git --git-dir="$REPO_DIR" merge-base --is-ancestor "$SHA" refs/heads/main \
  || fail "Принадлежность коммита $SHA к доступной истории main не подтверждена"
if [ "${DEPLOY_REQUIRE_MAIN_TIP:-0}" = 1 ] && [ "$SHA" != "$MAIN_SHA" ]; then
  fail "Проверенный коммит больше не является вершиной main; выкладка отменена"
fi
SHORT="${SHA:0:12}"
ok "Коммит $SHORT"

rm -rf "$APP_ROOT/setup"
mkdir -p "$APP_ROOT/setup"
git --git-dir="$REPO_DIR" archive "$SHA" infra | tar -x -C "$APP_ROOT/setup"
ok "Скрипты подготовки сервера: $APP_ROOT/setup/infra"

[ -f "$ENV_FILE" ] || fail "Сервер ещё не подготовлен (нет $ENV_FILE). Владельцу: ssh на сервер и sudo bash $APP_ROOT/setup/infra/server-setup.sh" 3
# BEGIN account-merge-pause preflight
# An absent setting is not permission to re-enable merging. Only literal 0 or 1 is accepted.
SERVER_ENV="$APP_ROOT/setup/infra/server.env"
merge_pause_value=
if [ -f "$SERVER_ENV" ]; then
  mapfile -t merge_pause_values < <(sed -n 's/^ACCOUNT_MERGE_PAUSED=//p' "$SERVER_ENV")
  if [ "${#merge_pause_values[@]}" -gt 1 ]; then fail "Повтор ACCOUNT_MERGE_PAUSED в server.env"; fi
  if [ "${#merge_pause_values[@]}" -eq 1 ]; then
    merge_pause_value="${merge_pause_values[0]}"
    case "$merge_pause_value" in
      0|1) ;;
      *) fail "ACCOUNT_MERGE_PAUSED в server.env должен быть 0 или 1" ;;
    esac
  fi
fi
# END account-merge-pause preflight
# Review P11.7-3, В-3 · the settings as they were before this deploy: if new secrets keep the API from starting, they are put back.
ENV_BEFORE="$APP_ROOT/shared/.env.prod.before-deploy"
[ -f "$ENV_FILE" ] && install -m 600 "$ENV_FILE" "$ENV_BEFORE"

# Secrets added after the server was prepared are generated once into the existing file (never printed).
ensure_secret() {
  grep -qE "^$1=[0-9a-fA-F]{64}$" "$ENV_FILE" && return 0
  sed -i "/^$1=/d" "$ENV_FILE"
  printf '%s=%s\n' "$1" "$(openssl rand -hex 32)" >> "$ENV_FILE"
  echo "→ в .env.prod добавлен новый секрет $1 (значение не выводится)"
}
ensure_secret TOTP_SECRET_KEY

# Inject externally-provided secrets from CI (GitHub Actions secrets); value is never printed.
SECRETS_CHANGED=0
# BEGIN account-merge-pause sync
if [ -n "$merge_pause_value" ]; then
  # The same release may be restarted with a different saved value; treat it as a settings change.
  if [ "$(grep -c '^ACCOUNT_MERGE_PAUSED=' "$ENV_FILE" || true)" != 1 ] ||
     ! grep -Fxq "ACCOUNT_MERGE_PAUSED=$merge_pause_value" "$ENV_FILE"; then
    sed -i '/^ACCOUNT_MERGE_PAUSED=/d' "$ENV_FILE"
    printf 'ACCOUNT_MERGE_PAUSED=%s\n' "$merge_pause_value" >> "$ENV_FILE"
    SECRETS_CHANGED=1
    echo "→ в .env.prod обновлена настройка ACCOUNT_MERGE_PAUSED=$merge_pause_value"
  fi
fi
# END account-merge-pause sync
inject_secret() {
  [ -z "${2:-}" ] && return 0
  # The same value — nothing to do; a new one means the running processes must be restarted to read it.
  [ "$(grep -E "^$1=" "$ENV_FILE" | tail -1 | cut -d= -f2-)" = "$2" ] && return 0
  SECRETS_CHANGED=1
  sed -i "/^$1=/d" "$ENV_FILE"
  printf '%s=%s\n' "$1" "$2" >> "$ENV_FILE"
  echo "→ в .env.prod обновлён секрет $1 (значение не выводится)"
}
inject_secret YOOKASSA_SECRET_KEY "${YOOKASSA_SECRET_KEY:-}"
# AD-01: первый администратор по логину и паролю — создаётся один раз при запуске API; пароль потом меняется в админке.
inject_secret ADMIN_LOGIN "${ADMIN_LOGIN:-}"
inject_secret ADMIN_PASSWORD "${ADMIN_PASSWORD:-}"
# D-07, ADR-110: сообщество ВКонтакте, которое пишет создателям о прохождениях.
for k in VK_GROUP_TOKEN VK_GROUP_ID VK_GROUP_SCREEN_NAME VK_CALLBACK_SECRET VK_CALLBACK_CONFIRMATION; do
  inject_secret "$k" "${!k:-}"
done
# ADR-113: пароли Robokassa — секреты GitHub; логин, алгоритм подписи и выбор провайдера — в infra/server.env (ниже).
for k in ROBOKASSA_PASSWORD1 ROBOKASSA_PASSWORD2 ROBOKASSA_PASSWORD3; do
  inject_secret "$k" "${!k:-}"
done
# TS-13 (ADR-167): ключи Yandex SmartCaptcha — капча перед стартом прохождения, когда с адреса слишком много запусков.
for k in SMARTCAPTCHA_CLIENT_KEY SMARTCAPTCHA_SERVER_KEY; do
  inject_secret "$k" "${!k:-}"
done
# P10.7: номер счётчика Яндекс Метрики — счётчик и cookie-баннер на лендинге и в кабинете (не в плеере и не в админке).
inject_secret YANDEX_METRIKA_ID "${YANDEX_METRIKA_ID:-}"

# Режим «до запуска» в .env.prod следует за infra/server.env: когда владелец снимает пароль с сайта, служебные галереи /dev
# закрываются тем же деплоем, а не остаются открытыми всем.
# shellcheck source=/dev/null
want_pre="$(set +u; unset PRELAUNCH; . "$APP_ROOT/setup/infra/server.env" >/dev/null 2>&1; echo "${PRELAUNCH:-1}")"
if [ "$want_pre" = 0 ] || [ "$want_pre" = 1 ]; then
  if ! grep -qx "PRELAUNCH=$want_pre" "$ENV_FILE"; then
    sed -i '/^PRELAUNCH=/d' "$ENV_FILE"; printf 'PRELAUNCH=%s\n' "$want_pre" >> "$ENV_FILE"
    echo "→ в .env.prod режим «до запуска»: PRELAUNCH=$want_pre"
  fi
fi

# До запуска (PRELAUNCH=1: весь сайт закрыт паролем) служебные галереи /dev открыты владельцу для проверки;
# после запуска флажок снимается сам.
sed -i '/^BLOKUM_DEV_PAGES=/d' "$ENV_FILE"
if grep -qE '^PRELAUNCH=1$' "$ENV_FILE"; then
  printf 'BLOKUM_DEV_PAGES=1\n' >> "$ENV_FILE"
  echo "→ режим «до запуска»: служебные галереи /dev включены"
fi

# Адреса сайта и медиа всегда берутся из infra/server.env: после смены домена старый адрес в .env.prod
# (его server-setup.sh не перезаписывает) не должен остаться (ADR-038).
SERVER_ENV="$APP_ROOT/setup/infra/server.env"
if [ -f "$SERVER_ENV" ]; then
  want_domain="$(sed -n 's/^DOMAIN=//p' "$SERVER_ENV" | head -1)"
  want_media="$(sed -n 's/^MEDIA_DOMAIN=//p' "$SERVER_ENV" | head -1)"
  if [ -n "$want_domain" ] && ! grep -qx "PUBLIC_URL=https://$want_domain" "$ENV_FILE"; then
    sed -i '/^PUBLIC_URL=/d' "$ENV_FILE"; printf 'PUBLIC_URL=https://%s\n' "$want_domain" >> "$ENV_FILE"
    echo "→ в .env.prod адрес сайта приведён к $want_domain"
  fi
  if [ -n "$want_media" ] && ! grep -qx "MEDIA_URL=https://$want_media" "$ENV_FILE"; then
    sed -i '/^MEDIA_URL=/d' "$ENV_FILE"; printf 'MEDIA_URL=https://%s\n' "$want_media" >> "$ENV_FILE"
    echo "→ в .env.prod адрес медиа приведён к $want_media"
  fi
  want_shop="$(sed -n 's/^YOOKASSA_SHOP_ID=//p' "$SERVER_ENV" | head -1)"
  if [ -n "$want_shop" ] && ! grep -qx "YOOKASSA_SHOP_ID=$want_shop" "$ENV_FILE"; then
    sed -i '/^YOOKASSA_SHOP_ID=/d' "$ENV_FILE"; printf 'YOOKASSA_SHOP_ID=%s\n' "$want_shop" >> "$ENV_FILE"
    echo "→ в .env.prod номер магазина ЮKassa приведён к $want_shop"
  fi
  # ADR-113: через кого идут новые оплаты и несекретные настройки Robokassa; ADR-134: лимиты запусков плеера на время
  # нагрузочного теста. Строка есть в server.env — значение переносится (пустое удаляет его из .env.prod, и действует
  # значение по умолчанию); строки нет — .env.prod не трогается. Изменение перезапускает процессы.
  # ADR-174: SITE_INDEXABLE — открыт ли сайт для поисковых систем (1 — открыт; пусто — закрыт, noindex).
  for k in PAYMENT_PROVIDER ROBOKASSA_LOGIN ROBOKASSA_HASH ROBOKASSA_TEST PLAY_STARTS_PER_HOUR_PER_IP PLAY_ANSWERS_PER_MINUTE SITE_INDEXABLE; do
    grep -q "^$k=" "$SERVER_ENV" || continue
    want="$(sed -n "s/^$k=//p" "$SERVER_ENV" | head -1)"
    [ "$(grep -E "^$k=" "$ENV_FILE" | tail -1 | cut -d= -f2-)" = "$want" ] && grep -q "^$k=" "$ENV_FILE" && continue
    [ -z "$want" ] && ! grep -q "^$k=" "$ENV_FILE" && continue
    sed -i "/^$k=/d" "$ENV_FILE"
    [ -n "$want" ] && printf '%s=%s\n' "$k" "$want" >> "$ENV_FILE"
    SECRETS_CHANGED=1
    echo "→ в .env.prod обновлена настройка $k${want:+=$want}"
  done
  want_ya="$(sed -n 's/^YANDEX_CLIENT_ID=//p' "$SERVER_ENV" | head -1)"
  if [ -n "$want_ya" ] && ! grep -qx "YANDEX_CLIENT_ID=$want_ya" "$ENV_FILE"; then
    sed -i '/^YANDEX_CLIENT_ID=/d' "$ENV_FILE"; printf 'YANDEX_CLIENT_ID=%s\n' "$want_ya" >> "$ENV_FILE"
    echo "→ в .env.prod записан ID приложения Яндекс ID"
  fi
  want_vk="$(sed -n 's/^VK_CLIENT_ID=//p' "$SERVER_ENV" | head -1)"
  if [ -n "$want_vk" ] && ! grep -qx "VK_CLIENT_ID=$want_vk" "$ENV_FILE"; then
    sed -i '/^VK_CLIENT_ID=/d' "$ENV_FILE"; printf 'VK_CLIENT_ID=%s\n' "$want_vk" >> "$ENV_FILE"
    echo "→ в .env.prod записан ID приложения VK ID"
  fi
fi

# ── Node 22 (у BST по умолчанию Node 20 — его не меняем) ──────────────────────
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
if [ -s "$NVM_DIR/nvm.sh" ]; then
  # shellcheck disable=SC1091 # nvm lives only on the server
  . "$NVM_DIR/nvm.sh" >/dev/null
  NODE_BIN="$(nvm which 22 2>/dev/null || true)"
  [ -n "$NODE_BIN" ] || fail "На сервере нет Node 22. Владельцу: sudo bash $APP_ROOT/setup/infra/server-setup.sh" 3
else
  NODE_BIN="$(command -v node || true)"
fi
[ -n "$NODE_BIN" ] || fail "Node.js не найден" 3
NODE_MAJOR="$("$NODE_BIN" -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 22 ] || fail "Нужен Node 22+, найден $("$NODE_BIN" --version)" 3
NODE_DIR="$(dirname "$NODE_BIN")"
export PATH="$NODE_DIR:$PATH"
export BLOKUM_NODE="$NODE_BIN" BLOKUM_ROOT="$APP_ROOT"
PNPM=(pnpm)
command -v pnpm >/dev/null 2>&1 || PNPM=(corepack pnpm)
command -v pm2 >/dev/null 2>&1 || fail "PM2 не найден (на сервере он общий с BST)" 3
ok "Node $("$NODE_BIN" --version), pnpm $("${PNPM[@]}" --version)"

PREV="$(readlink "$CURRENT" 2>/dev/null || true)"
if [ -n "$PREV" ] && [ -f "$PREV/REVISION" ] && [ "$(cat "$PREV/REVISION")" = "$SHA" ] && [ "${SIMULATE_BROKEN_API:-0}" != 1 ]; then
  ok "Коммит $SHORT уже запущен — пересборка не нужна"
  REDEPLOY_ONLY=1
else
  REDEPLOY_ONLY=0
fi

health() { curl -fsS --max-time 3 "$1" >/dev/null 2>&1; }
wait_for() {
  local what="$1" check="$2" tries="${3:-30}"
  for _ in $(seq 1 "$tries"); do
    if "$check"; then return 0; fi
    sleep 2
  done
  echo "  ${what}: не ответил за $((tries * 2)) с" >&2
  return 1
}
api_ok() { health "$API_URL"; }
web_ok() { health "$WEB_URL"; }
worker_ok() {
  local url value ts
  url="$(grep -E '^REDIS_URL=' "$ENV_FILE" | cut -d= -f2-)"
  value="$(redis-cli -u "$url" --raw get bk:worker:heartbeat 2>/dev/null || true)"
  [ -n "$value" ] || return 1
  ts="$(date -d "$value" +%s%3N 2>/dev/null || echo 0)"
  [ "$ts" -ge "$RELOAD_STARTED" ]
}
check_app() {
  case "$1" in
    blokum-api) wait_for "API" api_ok ;;
    blokum-web) wait_for "сайт" web_ok ;;
    blokum-worker) wait_for "воркер" worker_ok ;;
  esac
}
reload_app() {
  RELOAD_STARTED="$(($(date +%s) * 1000 - 1000))"
  APP_VERSION="$(head -c 12 "$CURRENT/REVISION")" pm2 startOrReload "$CURRENT/infra/pm2/ecosystem.config.cjs" --only "$1" --update-env >/dev/null
}

if [ "$REDEPLOY_ONLY" = 0 ]; then
  REL="$RELEASES/$(date +%Y%m%d%H%M%S)-$SHORT"
  mkdir -p "$REL"
  git --git-dir="$REPO_DIR" archive "$SHA" | tar -x -C "$REL"
  echo "$SHA" > "$REL/REVISION"
  cd "$REL"
  info "Зависимости…"
  # The output is kept in a file and shown only on failure: a silent failure on a new server (ADR-115) told nothing.
  if ! env -u NODE_ENV "${PNPM[@]}" install --frozen-lockfile --prefer-offline --reporter=append-only >"$APP_ROOT/install.log" 2>&1; then
    tail -n 40 "$APP_ROOT/install.log" >&2
    fail "Зависимости не установились (полный журнал: $APP_ROOT/install.log) — запущенная версия не тронута"
  fi
  info "Сборка…"
  env -u NODE_ENV NEXT_TELEMETRY_DISABLED=1 TURBO_TELEMETRY_DISABLED=1 APP_VERSION="$SHORT" "${PNPM[@]}" -s build --output-logs=errors-only
  for f in apps/api/dist/main.js apps/worker/dist/main.js packages/db/dist/cli/migrate.js apps/web/.next/BUILD_ID; do
    [ -f "$f" ] || fail "Сборка неполная: нет $f (запущенная версия не тронута)"
  done
  ok "Собрано: $REL"
  if [ "${SIMULATE_BROKEN_API:-0}" = 1 ]; then
    echo 'console.error("Проверка отката: API намеренно не запускается"); process.exit(1);' > apps/api/dist/main.js
    info "SIMULATE_BROKEN_API=1: новая сборка API намеренно сломана — ожидается откат"
  fi

  info "Миграции базы данных…"
  "$NODE_BIN" --env-file="$ENV_FILE" packages/db/dist/cli/migrate.js || fail "Миграции не применились — запущенная версия не тронута"
  ok "Миграции применены"

  ln -sfn "$REL" "$APP_ROOT/current.next"
  mv -T "$APP_ROOT/current.next" "$CURRENT"
  ok "current → $(basename "$REL")"
fi

rollback() {
  local reason="$1"
  echo "✗ $reason" >&2
  # The settings changed in this deploy are put back first: a wrong new secret must not keep the site down (review P11.7-3, В-3).
  local env_restored=0
  if [ -f "$ENV_BEFORE" ] && ! cmp -s "$ENV_BEFORE" "$ENV_FILE"; then
    install -m 600 "$ENV_BEFORE" "$ENV_FILE"
    env_restored=1
    echo "  → .env.prod возвращён к виду до этого деплоя (новые секреты не подошли)" >&2
  fi
  if [ -n "$PREV" ] && [ -d "$PREV" ] && [ "$PREV" != "$(readlink "$CURRENT")" ]; then
    ln -sfn "$PREV" "$APP_ROOT/current.next"
    mv -T "$APP_ROOT/current.next" "$CURRENT"
    for app in "${APPS[@]}"; do reload_app "$app"; check_app "$app" || echo "  ! после отката $app не ответил" >&2; done
    pm2 save >/dev/null 2>&1 || true
    fail "Откат выполнен: снова запущена $(basename "$PREV")"
  fi
  # The same release was only restarted (REDEPLOY_ONLY): there is nothing older to go back to, but the processes are never stopped —
  # with the old settings they start again; without a change of settings PM2 keeps restarting them.
  if [ -n "$PREV" ] && [ -d "$PREV" ]; then
    if [ "$env_restored" = 1 ]; then
      for app in "${APPS[@]}"; do reload_app "$app"; check_app "$app" || echo "  ! с прежними настройками $app не ответил" >&2; done
      pm2 save >/dev/null 2>&1 || true
      fail "Новые настройки не запустили Блоккер — возвращены прежние, процессы перезапущены на них. Проверьте новые секреты в GitHub."
    fi
    fail "Перезапуск $(basename "$PREV") не прошёл проверку здоровья; процессы не остановлены — смотрите «Диагностику сервера»"
  fi
  for app in "${APPS[@]}"; do pm2 delete "$app" >/dev/null 2>&1 || true; done
  fail "Первый деплой не запустился, процессы Блоккера остановлены (BST не затронут)"
}

command -v redis-cli >/dev/null 2>&1 || fail "redis-cli не найден (нужен для проверки воркера)" 3
RELOAD_STARTED=0
for app in "${APPS[@]}"; do
  # The same commit and the same secrets: a running process is left alone. New secrets (GitHub → .env.prod) need a restart.
  if [ "$REDEPLOY_ONLY" = 1 ] && [ "$SECRETS_CHANGED" = 0 ] && pm2 describe "$app" >/dev/null 2>&1 && check_app "$app"; then
    ok "$app уже работает"
    continue
  fi
  info "Перезапуск $app…"
  reload_app "$app"
  check_app "$app" || rollback "$app не прошёл проверку здоровья"
  ok "$app работает"
done
pm2 save >/dev/null 2>&1 || true

# ── Ротация журналов (ревью P11.7-3, В-4) ────────────────────────────────────
# Once a day from the crontab of this user; only our own line is added or kept, other lines (BST) are left as they are.
ROTATE_LINE="17 4 * * * bash $CURRENT/infra/rotate-logs.sh >>\$HOME/logs/rotate.log 2>&1 # blokum-rotate-logs"
if command -v crontab >/dev/null 2>&1; then
  if ! crontab -l 2>/dev/null | grep -qF '# blokum-rotate-logs'; then
    { crontab -l 2>/dev/null || true; echo "$ROTATE_LINE"; } | crontab -
    ok "Ротация журналов Блоккера: каждый день в 04:17"
  fi
else
  echo "⚠ crontab не найден — ротация журналов не включена"
fi

# ── Уборка старых релизов ─────────────────────────────────────────────────────
ACTIVE="$(readlink "$CURRENT")"
mapfile -t OLD < <(find "$RELEASES" -mindepth 1 -maxdepth 1 -type d | sort -r | tail -n +$((KEEP_RELEASES + 1)))
for d in "${OLD[@]}"; do
  [ "$d" = "$ACTIVE" ] || [ "$d" = "$PREV" ] || rm -rf "$d"
done

# ── Проверка снаружи: nginx, сертификат, закрытый доступ до запуска ──────────
# Не влияет на исход деплоя (приложение уже проверено выше), но показывает владельцу, открывается ли сайт.
(
  set +eu
  # shellcheck source=/dev/null
  . "$CURRENT/infra/server.env"
  code() { curl -s -o /dev/null -w '%{http_code}' --max-time 5 --resolve "$DOMAIN:443:127.0.0.1" "https://$DOMAIN$1"; }
  want_root=200
  [ "${PRELAUNCH:-1}" = "1" ] && want_root=401
  for check in "/healthz:200" "/api/v1/health:200" "/:$want_root"; do
    path="${check%%:*}"; want="${check##*:}"; got="$(code "$path")"
    if [ "$got" = "$want" ]; then ok "https://$DOMAIN$path → $got"; else echo "⚠ https://$DOMAIN$path → ${got:-нет ответа} (ожидалось $want)"; fi
  done
  cert="$(echo | openssl s_client -connect 127.0.0.1:443 -servername "$DOMAIN" 2>/dev/null | openssl x509 -noout -enddate -ext subjectAltName 2>/dev/null)"
  until="$(printf '%s\n' "$cert" | sed -n 's/^notAfter=//p')"
  names="$(printf '%s\n' "$cert" | grep -o 'DNS:[^,]*' | sed 's/DNS://' | paste -sd' ' -)"
  if printf ' %s ' "$names" | grep -q " $DOMAIN "; then ok "Сертификат $DOMAIN действует до $until"
  else echo "⚠ На $DOMAIN отдаётся чужой сертификат (${names:-нет}), действует до ${until:-?}"; fi
  public_ip="$(getent ahostsv4 "$DOMAIN" | awk 'NR==1{print $1}')"
  if [ "$public_ip" = "$SERVER_IP" ]; then ok "DNS: $DOMAIN → $public_ip"; else echo "⚠ DNS: $DOMAIN → ${public_ip:-не найден} (нужно $SERVER_IP)"; fi
)

echo "════════════════════════════════════════"
ok "Деплой $SHORT завершён"
