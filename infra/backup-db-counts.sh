#!/usr/bin/env bash
# N-03: one fixed schema for writing and verifying the row-count manifest.
BACKUP_DB_TABLES="users projects project_versions participant_sessions answers media audit_log moderation_actions"

# Reject missing, unknown, duplicate or malformed rows before any restore.
# On success output only the numeric counts in the trusted table order.
read_backup_db_counts() {
  awk -v tables="$BACKUP_DB_TABLES" '
    BEGIN {
      n = split(tables, ordered, " ")
      for (i = 1; i <= n; i++) required[ordered[i]] = 1
    }
    $0 !~ /^[a-z_]+=[0-9]+$/ { bad = 1; next }
    {
      split($0, fields, "=")
      if (!(fields[1] in required) || (fields[1] in seen)) { bad = 1; next }
      seen[fields[1]] = fields[2]
      found++
    }
    END {
      if (bad || found != n) exit 1
      for (i = 1; i <= n; i++) printf "%s\n", seen[ordered[i]]
    }
  ' "$1"
}
