#!/usr/bin/env bash
# Резервная копия базы Блоккера (P9.5, N-03, docs/02-ARCHITECTURE.md §8 п. 9): pg_dump → шифрование age → файл в BACKUP_DIR.
# Рядом с копией кладутся .sha256 и .counts (число строк ключевых таблиц на тот же снимок базы) — по ним restore-check.sh
# проверяет восстановление. Ключ шифрования у владельца: здесь только публичная часть (AGE_RECIPIENT), расшифровать копию
# сервер не может. Старые копии удаляются, остаются последние KEEP штук.
#
#   DATABASE_URL    строка подключения (из .env.prod)
#   AGE_RECIPIENT   публичный ключ age (age1…) или AGE_RECIPIENT_FILE — файл с ним
#   BACKUP_DIR      куда класть копии (по умолчанию /srv/blokum/backups)
#   KEEP            сколько копий хранить (по умолчанию 14)
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL не задан}"
BACKUP_DIR="${BACKUP_DIR:-/srv/blokum/backups}"
KEEP="${KEEP:-14}"
RECIPIENT="${AGE_RECIPIENT:-}"
if [ -z "$RECIPIENT" ] && [ -n "${AGE_RECIPIENT_FILE:-}" ]; then RECIPIENT="$(grep -v '^#' "$AGE_RECIPIENT_FILE" | head -n 1)"; fi
[ -n "$RECIPIENT" ] || { echo "Не задан публичный ключ age (AGE_RECIPIENT): без него копия не шифруется, а нешифрованные копии не делаются" >&2; exit 2; }
case "$KEEP" in '' | *[!0-9]*) echo "KEEP — целое число" >&2; exit 2 ;; esac
command -v age >/dev/null || { echo "Нет программы age" >&2; exit 2; }
command -v pg_dump >/dev/null || { echo "Нет pg_dump" >&2; exit 2; }

# Ключевые таблицы, по которым сверяется восстановление.
# shellcheck source=infra/backup-db-counts.sh
source "$(dirname "$0")/backup-db-counts.sh"

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"
NAME="blokum-$STAMP.dump.age"
STAGE="$BACKUP_DIR/.$NAME.partial"
# A second job with the same timestamp must not replace an already published set.
mkdir -m 700 -- "$STAGE"
for suffix in '' .counts .sha256; do
  if [ -e "$BACKUP_DIR/$NAME$suffix" ] || [ -L "$BACKUP_DIR/$NAME$suffix" ]; then rmdir -- "$STAGE"; echo "Имя копии уже занято: $NAME" >&2; exit 1; fi
done
TMP="$STAGE/$NAME"
cleanup_stage() {
  rm -f -- "$TMP" "$TMP.counts" "$TMP.sha256" || return
  if [ ! -f "$BACKUP_DIR/$NAME" ]; then
    rm -f -- "$BACKUP_DIR/$NAME.counts" "$BACKUP_DIR/$NAME.sha256" || return
  fi
  # Release the timestamp lock only after all orphan sidecars are gone.
  rmdir -- "$STAGE"
}
cleanup_on_exit() {
  local status="$1"
  cleanup_stage || true
  exit "$status"
}
trap 'cleanup_on_exit "$?"' EXIT

# Один снимок базы для счётчиков и для дампа: сессия psql держит транзакцию открытой, пока идёт pg_dump.
coproc SNAP { psql -qAtX -v ON_ERROR_STOP=1 "$DATABASE_URL"; }
exec 3>&"${SNAP[1]}" 4<&"${SNAP[0]}"
printf '%s\n' 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;' 'SELECT pg_export_snapshot();' >&3
IFS= read -r SNAPSHOT <&4
SQL=""
for t in $BACKUP_DB_TABLES; do SQL="${SQL}${SQL:+ || ' ' || }'$t=' || (SELECT count(*) FROM public.$t)::text"; done
printf 'SELECT %s;\n' "$SQL" >&3
IFS= read -r COUNTS <&4

pg_dump --format=custom --no-owner --snapshot="$SNAPSHOT" "$DATABASE_URL" | age -r "$RECIPIENT" >"$TMP"
printf '%s\n' 'COMMIT;' '\q' >&3
exec 3>&- 4<&-
# Процесс psql к этому времени уже завершился: bash сам убрал SNAP_PID, поэтому без set -u-ошибки.
wait "${SNAP_PID:-}" 2>/dev/null || true

[ -s "$TMP" ] || { echo "Копия пустая — что-то пошло не так" >&2; exit 1; }
printf '%s\n' "$COUNTS" | tr ' ' '\n' >"$TMP.counts"
read_backup_db_counts "$TMP.counts" >/dev/null || { echo "Некорректный список контрольных таблиц" >&2; exit 1; }
( cd "$STAGE" && sha256sum "$NAME" >"$NAME.sha256" )
chmod 600 "$TMP" "$TMP.counts" "$TMP.sha256"
# The final .dump.age filename is the commit marker, not a new file format.
mv -- "$TMP.counts" "$TMP.sha256" "$BACKUP_DIR/"
mv -- "$TMP" "$BACKUP_DIR/$NAME"
trap - EXIT
cleanup_stage
echo "Копия: $BACKUP_DIR/$NAME ($(du -h "$BACKUP_DIR/$NAME" | cut -f1)); строк: $COUNTS"

# Хранение: остаются последние KEEP копий со своими файлами сверки.
# shellcheck disable=SC2012
ls -1t "$BACKUP_DIR"/blokum-*.dump.age 2>/dev/null | tail -n +"$((KEEP + 1))" | while IFS= read -r old; do
  rm -f -- "$old" "$old.sha256" "$old.counts"
  echo "Удалена старая копия: $old"
done

# 09.12.2026 · Копия медиа делается этим же ежедневным заданием: так она работает и там, где старый /etc/cron.d/blokum-backup
# (создан прежней server-setup.sh) строки про медиа не содержит, а root-доступа для правки cron у выкладки нет.
# Ошибка копии медиа не отменяет копию базы и вторую копию вне сервера, но скрипт завершится с ошибкой в самом конце.
MEDIA_FAILED=0
if [ "${BACKUP_SKIP_MEDIA:-0}" != 1 ]; then
  bash "$(dirname "$0")/backup-media.sh" || { echo "Копия медиа не сделана (код $?)" >&2; MEDIA_FAILED=1; }
fi

# ADR-185 · Вторая копия вне VPS: если в infra/server.env задан запасной сервер, свежая копия сразу уходит туда.
# Ошибка отправки не отменяет копию на этом сервере, но скрипт завершается с ошибкой (в журнале видно), а воркер
# поднимает тревогу по отметке BACKUP_DIR/offsite/last-ok.
SERVER_ENV="$(dirname "$0")/server.env"
# Заданная (даже пустой) OFFSITE_HOST важнее server.env: пустая — не отправлять (так проверяется скрипт в CI).
if [ -z "${OFFSITE_HOST+x}" ] && [ -f "$SERVER_ENV" ]; then OFFSITE_HOST="$(sed -n 's/^OFFSITE_HOST=//p' "$SERVER_ENV" | head -n 1)"; fi
if [ -n "${OFFSITE_HOST:-}" ]; then
  OFFSITE_HOST="$OFFSITE_HOST" BACKUP_DIR="$BACKUP_DIR" bash "$(dirname "$0")/backup-offsite.sh"
fi
[ "$MEDIA_FAILED" = 0 ] || exit 1
