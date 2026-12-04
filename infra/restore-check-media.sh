#!/usr/bin/env bash
# Проверка копии медиа (P0.7, N-03): снимок из backup-media.sh цел и восстанавливается.
#   1. MANIFEST.sha256 не повреждён (сверка с MANIFEST.sha256.sha256);
#   2. в снимке ровно те файлы, что в MANIFEST, и у каждого сходится сумма;
#   3. снимок копируется в папку восстановления, и там все суммы снова сходятся.
# Код выхода 0 — копия пригодна. Папка восстановления — временная и удаляется, если не задана RESTORE_TO; с RESTORE_TO
# это и есть восстановление: после проверки файлы остаются там (например, RESTORE_TO=/srv/blokum/media на новом сервере).
#
#   BACKUP_DIR    папка копий (по умолчанию /srv/blokum/backups); снимки — в BACKUP_DIR/media
#   RESTORE_TO    куда восстановить (по умолчанию временная папка, после проверки удаляется); должна быть пустой или новой
#   снимок первым аргументом (папка media-…); без аргумента — самый свежий законченный
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-/srv/blokum/backups}"
SNAP="${1:-}"
if [ -z "$SNAP" ]; then
  # shellcheck disable=SC2012
  for d in $(ls -1d "$BACKUP_DIR"/media/media-* 2>/dev/null | sort -r); do
    if [ -f "$d/MANIFEST.sha256" ]; then SNAP="$d"; break; fi
  done
fi
if [ -z "$SNAP" ] || [ ! -d "$SNAP/files" ]; then echo "Копий медиа нет в $BACKUP_DIR/media" >&2; exit 1; fi
if [ ! -f "$SNAP/MANIFEST.sha256" ] || [ ! -f "$SNAP/MANIFEST.sha256.sha256" ]; then echo "Нет списка файлов MANIFEST.sha256 в $SNAP" >&2; exit 1; fi
for tool in rsync sha256sum find; do command -v "$tool" >/dev/null || { echo "Нет программы $tool" >&2; exit 2; }; done

( cd "$SNAP" && sha256sum --check --status MANIFEST.sha256.sha256 ) || { echo "Список файлов MANIFEST.sha256 повреждён" >&2; exit 1; }

# Список файлов снимка должен совпасть со списком в MANIFEST: лишний или пропавший файл — копия неполная.
same_list() {
  diff <(cd "$1" && find . -type f -printf '%P\n' | LC_ALL=C sort) <(cut -c67- "$SNAP/MANIFEST.sha256" | LC_ALL=C sort) >/dev/null
}
same_list "$SNAP/files" || { echo "Файлы снимка не совпадают со списком MANIFEST.sha256: копия неполная" >&2; exit 1; }
( cd "$SNAP/files" && sha256sum --check --quiet --strict "$SNAP/MANIFEST.sha256" ) || { echo "Суммы файлов в снимке не сходятся: файлы повреждены" >&2; exit 1; }

TARGET="${RESTORE_TO:-}"
if [ -z "$TARGET" ]; then
  TARGET="$(mktemp -d "${TMPDIR:-/tmp}/blokum-media-restore.XXXXXX")"
  trap 'rm -rf -- "$TARGET"' EXIT
else
  mkdir -p "$TARGET"
  [ -z "$(find "$TARGET" -mindepth 1 -print -quit)" ] || { echo "Папка восстановления $TARGET не пустая — файлы не перезаписываются" >&2; exit 1; }
fi
rsync -a -- "$SNAP/files/" "$TARGET/"
same_list "$TARGET" || { echo "После восстановления файлы не совпадают со списком" >&2; exit 1; }
( cd "$TARGET" && sha256sum --check --quiet --strict "$SNAP/MANIFEST.sha256" ) || { echo "После восстановления суммы файлов не сходятся" >&2; exit 1; }

echo "Копия медиа $(basename "$SNAP") восстановлена и сверена: файлов $(wc -l <"$SNAP/MANIFEST.sha256")${RESTORE_TO:+, восстановлено в $RESTORE_TO}"
