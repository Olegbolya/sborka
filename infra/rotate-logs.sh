#!/usr/bin/env bash
# Review P11.7-3, В-4 · 02-ARCHITECTURE.md §9: the logs of Блоккер do not grow without end. Only ~/logs/blokum-*.log and
# ~/logs/backup.log are touched (never the logs of BST, never pm2 settings): a log is archived once a week or when it passes
# 100 MB, then emptied in place (PM2 writes with O_APPEND, so it goes on writing from the start); archives live a year —
# the term of the event logs in the privacy policy. Runs daily from the crontab of the deploy user (installed by deploy.sh).
set -euo pipefail

LOGS="${BLOKUM_LOGS:-$HOME/logs}"
ARCHIVE="$LOGS/archive"
MAX_BYTES="${ROTATE_MAX_BYTES:-104857600}"
WEEK_SECONDS=$((7 * 24 * 3600))
KEEP_DAYS="${ROTATE_KEEP_DAYS:-365}"
NOW="$(date +%s)"
STAMP="$(date +%Y%m%d-%H%M%S)"

mkdir -p "$ARCHIVE"
chmod 700 "$ARCHIVE"

shopt -s nullglob
for log in "$LOGS"/blokum-*.log "$LOGS"/backup.log; do
  [ -f "$log" ] || continue
  size="$(stat -c %s "$log")"
  [ "$size" -gt 0 ] || continue
  name="$(basename "$log" .log)"
  # The time of the last archive of this log (none yet — the log's own age decides).
  last="$(find "$ARCHIVE" -maxdepth 1 -name "$name.*.log.gz" -printf '%T@\n' 2>/dev/null | sort -n | tail -n 1 | cut -d. -f1)"
  [ -n "$last" ] || last="$(stat -c %Y "$log")"
  if [ "$size" -ge "$MAX_BYTES" ] || [ $((NOW - last)) -ge "$WEEK_SECONDS" ]; then
    gzip -c "$log" > "$ARCHIVE/$name.$STAMP.log.gz"
    chmod 600 "$ARCHIVE/$name.$STAMP.log.gz"
    : > "$log"
    echo "журнал $name: $size байт → архив $name.$STAMP.log.gz"
  fi
done

find "$ARCHIVE" -maxdepth 1 -name '*.log.gz' -mtime +"$KEEP_DAYS" -delete
