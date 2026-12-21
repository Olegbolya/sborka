#!/usr/bin/env bash
# ADR-185 · Вторая копия базы вне VPS (P0.7, N-03): самая свежая зашифрованная копия из BACKUP_DIR уходит по SSH на
# запасной сервер владельца, где её принимает infra/offsite-receive.sh. Отдельный ключ ~/.ssh/blokum_offsite там может
# только класть копии. Отправляется уже зашифрованный файл (age), ключа расшифровки нет ни на VPS, ни на запасном сервере.
# Запускается из infra/backup.sh сразу после копии, если задан OFFSITE_HOST (infra/server.env), и вручную.
# После успешной отправки — отметка BACKUP_DIR/offsite/last-ok: по ней воркер поднимает тревогу, если копия не ушла.
#
#   BACKUP_DIR        папка копий (по умолчанию /srv/blokum/backups)
#   OFFSITE_HOST      адрес запасного сервера
#   OFFSITE_USER      пользователь на нём (по умолчанию deploy)
#   OFFSITE_KEY       ключ (по умолчанию ~/.ssh/blokum_offsite), OFFSITE_KNOWN_HOSTS — ~/.ssh/known_hosts_offsite
#   OFFSITE_SSH       команда вместо ssh (для проверки скрипта без сети)
#   OFFSITE_LOCK_WAIT_SECONDS    сколько ждать другую отправку (по умолчанию 60)
#   OFFSITE_SEND_TIMEOUT_SECONDS общий срок трёх передач (по умолчанию 21600)
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-/srv/blokum/backups}"
: "${OFFSITE_HOST:?OFFSITE_HOST не задан — запасной сервер не настроен}"
OFFSITE_USER="${OFFSITE_USER:-deploy}"
OFFSITE_KEY="${OFFSITE_KEY:-$HOME/.ssh/blokum_offsite}"
OFFSITE_KNOWN_HOSTS="${OFFSITE_KNOWN_HOSTS:-$HOME/.ssh/known_hosts_offsite}"

mkdir -p "$BACKUP_DIR/offsite"
# Nightly and manual sends share one receipt. Select the dump only after obtaining the lock.
exec 9>"$BACKUP_DIR/offsite/.send.lock"
lock_wait="${OFFSITE_LOCK_WAIT_SECONDS:-60}"
send_timeout="${OFFSITE_SEND_TIMEOUT_SECONDS:-21600}"
for seconds in "$lock_wait" "$send_timeout"; do
  [[ "$seconds" =~ ^[1-9][0-9]{0,5}$ ]] || { echo "Некорректный таймаут внешней копии: нужно от 1 до 999999 секунд" >&2; exit 2; }
done
if flock -E 75 -x -w "$lock_wait" 9; then
  :
else
  rc=$?
  if [ "$rc" -eq 75 ]; then echo "Другая отправка внешней копии ещё выполняется" >&2; fi
  exit "$rc"
fi
if [ -n "${OFFSITE_SSH:-}" ]; then
  read -r -a SSH <<<"$OFFSITE_SSH"
else
  [ -f "$OFFSITE_KEY" ] || { echo "Нет ключа $OFFSITE_KEY — запустите в Actions «Запасной сервер для копий» (offsite-setup.yml)" >&2; exit 2; }
  SSH=(ssh -i "$OFFSITE_KEY" -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=20 -o ServerAliveInterval=15
    -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$OFFSITE_KNOWN_HOSTS" "$OFFSITE_USER@$OFFSITE_HOST")
fi

# shellcheck disable=SC2012
NEWEST="$(ls -1t "$BACKUP_DIR"/blokum-*.dump.age 2>/dev/null | head -n 1)"
[ -n "$NEWEST" ] || { echo "В $BACKUP_DIR нет ни одной копии — отправлять нечего" >&2; exit 1; }
NAME="$(basename "$NEWEST")"
if [ ! -s "$NEWEST.sha256" ] || [ ! -s "$NEWEST.counts" ]; then echo "Нет $NAME.sha256 или $NAME.counts — копия не закончена, не отправляю" >&2; exit 1; fi

# shellcheck source=infra/backup-db-counts.sh
source "$(dirname "$0")/backup-db-counts.sh"
read_backup_db_counts "$NEWEST.counts" >/dev/null || { echo "Не удалось сверить состав $NAME.counts" >&2; exit 1; }

# Порядок важен: сначала копия и сверка строк, последним .sha256 — на нём запасной сервер проверяет копию целиком.
deadline=$((SECONDS + send_timeout))
send_part() {
  local remaining=$((deadline - SECONDS)) rc
  if [ "$remaining" -le 0 ]; then
    rc=124
  elif timeout -k 5s "${remaining}s" "${SSH[@]}" put "$1" <"$2"; then
    return 0
  else
    rc=$?
  fi
  if [ "$rc" -eq 124 ] || [ "$rc" -eq 137 ]; then
    echo "Передача $NAME превысила лимит времени или была принудительно остановлена" >&2
  fi
  return "$rc"
}
send_part "$NAME" "$NEWEST"
send_part "$NAME.counts" "$NEWEST.counts"
send_part "$NAME.sha256" "$NEWEST.sha256"

printf '%s\n' "$NAME" >"$BACKUP_DIR/offsite/.last-ok.partial"
mv "$BACKUP_DIR/offsite/.last-ok.partial" "$BACKUP_DIR/offsite/last-ok"
echo "Копия $NAME отправлена на запасной сервер $OFFSITE_HOST"
