#!/usr/bin/env bash
# Runs only with the disposable database/key supplied by backup-check.yml.
set -euo pipefail
WORK="$(mktemp -d)"
trap 'rm -rf -- "$WORK"' EXIT
NAME=blokum-20261218-010203.dump.age
export NAME BACKUP_SKIP_MEDIA=1 OFFSITE_HOST=
BACKUP_SCRIPT="$(dirname "$0")/../backup.sh"

# Simulate second rename failing, after sidecars have actually been published.
date() {
  if [ "${1:-}" = '+%Y%m%d-%H%M%S' ]; then
    printf '%s\n' 20261218-010203
  else
    command date "$@"
  fi
}

mv() {
  if [ "${3:-}" = "$BACKUP_DIR/$NAME" ]; then
    [ -s "$BACKUP_DIR/$NAME.counts" ] && [ -s "$BACKUP_DIR/$NAME.sha256" ] || return 74
    return 73
  fi
  command mv "$@"
}

rmdir() {
  if [ "${2:-}" = "$BACKUP_DIR/.$NAME.partial" ]; then
    if [ -e "$BACKUP_DIR/$NAME.counts" ] || [ -e "$BACKUP_DIR/$NAME.sha256" ]; then
      printf '%s\n' 'sidecars still present' >>"$ORDER_LOG"
    else
      printf '%s\n' 'sidecars gone' >>"$ORDER_LOG"
    fi
  fi
  command rmdir "$@"
}
export -f date mv rmdir

export BACKUP_DIR="$WORK/failing" ORDER_LOG="$WORK/order"
rc=0
bash "$BACKUP_SCRIPT" || rc=$?
[ "$rc" = 73 ]
[ "$(cat "$ORDER_LOG")" = 'sidecars gone' ]
[ -z "$(ls -A "$BACKUP_DIR")" ]

# A prior file (including a dangling symlink) must not be treated as ours.
export BACKUP_DIR="$WORK/occupied"
mkdir "$BACKUP_DIR"
printf '%s\n' 'pre-existing' >"$BACKUP_DIR/$NAME.counts"
rc=0
bash "$BACKUP_SCRIPT" || rc=$?
[ "$rc" = 1 ]
[ "$(cat "$BACKUP_DIR/$NAME.counts")" = 'pre-existing' ]
[ ! -e "$BACKUP_DIR/.$NAME.partial" ]
rm -- "$BACKUP_DIR/$NAME.counts"
ln -s nonexistent "$BACKUP_DIR/$NAME.sha256"
rc=0
bash "$BACKUP_SCRIPT" || rc=$?
[ "$rc" = 1 ]
[ "$(readlink "$BACKUP_DIR/$NAME.sha256")" = nonexistent ]
[ ! -e "$BACKUP_DIR/.$NAME.partial" ]
