#!/usr/bin/env bash
# Ежедневная копия медиа (P0.7, N-03 «копии БД и медиа», ревью P11.7-3, В-5): снимок папки медиа в BACKUP_DIR/media.
#
# Каждый снимок — полная папка `media-<время>/files`, но неизменённые файлы — жёсткие ссылки на прошлый снимок (rsync
# --link-dest): место занимают только новые и изменённые файлы. Первый снимок — настоящая копия, а не ссылки на рабочие
# файлы: порча или удаление файла в папке медиа снимок не трогает. Рядом — MANIFEST.sha256 (контрольная сумма каждого
# файла) и MANIFEST.sha256.sha256; по ним restore-check-media.sh проверяет, что копия цела и восстанавливается.
# Суммы файлов, которые не менялись со вчерашнего снимка (та же жёсткая ссылка), берутся из прошлого MANIFEST — весь
# архив каждую ночь не перечитывается.
#
# Файлы медиа и так отдаются nginx по адресу, поэтому копия на том же сервере не шифруется (копия базы — шифруется: в ней
# всё сразу). Копия вне сервера — решение владельца (ADR-151, P0.7).
#
#   MEDIA_DIR     папка медиа (по умолчанию MEDIA_ROOT из .env.prod, иначе /srv/blokum/media)
#   BACKUP_DIR    папка копий (по умолчанию /srv/blokum/backups); снимки — в BACKUP_DIR/media
#   KEEP_MEDIA    сколько снимков хранить (по умолчанию 14)
set -euo pipefail

MEDIA_DIR="${MEDIA_DIR:-${MEDIA_ROOT:-/srv/blokum/media}}"
BACKUP_DIR="${BACKUP_DIR:-/srv/blokum/backups}"
KEEP_MEDIA="${KEEP_MEDIA:-14}"
case "$KEEP_MEDIA" in '' | *[!0-9]* | 0) echo "KEEP_MEDIA — целое число больше нуля" >&2; exit 2 ;; esac
[ -d "$MEDIA_DIR" ] || { echo "Нет папки медиа $MEDIA_DIR" >&2; exit 2; }
for tool in rsync sha256sum find; do command -v "$tool" >/dev/null || { echo "Нет программы $tool" >&2; exit 2; }; done

ROOT="$BACKUP_DIR/media"
mkdir -p "$ROOT"
chmod 700 "$BACKUP_DIR" "$ROOT"
STAMP="$(date +%Y%m%d-%H%M%S)"
NAME="media-$STAMP"
TMP="$ROOT/.$NAME.partial"
trap 'rm -rf -- "$TMP"' EXIT

# Последний законченный снимок: у него есть MANIFEST.sha256.
PREV=""
# shellcheck disable=SC2012
for d in $(ls -1d "$ROOT"/media-* 2>/dev/null | sort -r); do
  if [ -f "$d/MANIFEST.sha256" ]; then PREV="$d"; break; fi
done

# Задание копии может быть вызвано дважды за ночь (из backup.sh и из своей строки cron): свежий снимок — повод пропустить.
if [ -n "$PREV" ] && [ "${FORCE_MEDIA:-0}" != 1 ] && [ -n "$(find "$PREV/MANIFEST.sha256" -mmin -360 2>/dev/null)" ]; then
  echo "Копия медиа свежая ($PREV), повторно не делается"
  exit 0
fi

mkdir -p "$TMP"
if [ -n "$PREV" ]; then
  rsync -a --link-dest="$PREV/files" -- "$MEDIA_DIR/" "$TMP/files/"
else
  rsync -a -- "$MEDIA_DIR/" "$TMP/files/"
fi

# Суммы: для файла, который остался той же жёсткой ссылкой, что в прошлом снимке, сумма берётся из прошлого MANIFEST.
declare -A prev_inode=() prev_sum=()
if [ -n "$PREV" ]; then
  while IFS=' ' read -r inode path; do prev_inode["$path"]="$inode"; done < <(cd "$PREV/files" && find . -type f -printf '%i %P\n')
  while IFS= read -r line; do prev_sum["${line:66}"]="${line:0:64}"; done <"$PREV/MANIFEST.sha256"
fi
hashed=0
reused=0
(
  cd "$TMP/files"
  find . -type f -printf '%i %P\n' | LC_ALL=C sort -k2 | while IFS=' ' read -r inode path; do
    if [ -n "${prev_inode[$path]:-}" ] && [ "${prev_inode[$path]}" = "$inode" ] && [ -n "${prev_sum[$path]:-}" ]; then
      printf '%s  %s\n' "${prev_sum[$path]}" "$path"
    else
      sha256sum -- "$path"
    fi
  done
) >"$TMP/MANIFEST.sha256"
files="$(wc -l <"$TMP/MANIFEST.sha256")"
if [ -n "$PREV" ]; then
  reused="$(cd "$TMP/files" && find . -type f -links +1 -printf '.' | wc -c)"
  hashed=$((files - reused))
else
  hashed="$files"
fi
( cd "$TMP" && sha256sum MANIFEST.sha256 >MANIFEST.sha256.sha256 )
chmod 600 "$TMP/MANIFEST.sha256" "$TMP/MANIFEST.sha256.sha256"
mv -- "$TMP" "$ROOT/$NAME"
trap - EXIT
echo "Копия медиа: $ROOT/$NAME — файлов: $files (новых или изменённых: $hashed), занято: $(du -sh "$ROOT/$NAME" | cut -f1)"

# Хранение: остаются последние KEEP_MEDIA законченных снимков; брошенные недоделанные — удаляются.
find "$ROOT" -maxdepth 1 -name '.media-*.partial' -mmin +360 -exec rm -rf -- {} +
# shellcheck disable=SC2012
ls -1d "$ROOT"/media-* 2>/dev/null | sort -r | tail -n +"$((KEEP_MEDIA + 1))" | while IFS= read -r old; do
  rm -rf -- "$old"
  echo "Удалён старый снимок медиа: $old"
done
