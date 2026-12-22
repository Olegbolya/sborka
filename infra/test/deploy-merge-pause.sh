#!/usr/bin/env bash
# Run only the two actual deploy.sh settings blocks against a disposable environment.
set -euo pipefail
DEPLOY="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/deploy.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/setup/infra"
export APP_ROOT="$TMP" ENV_FILE="$TMP/fixture.env"
SERVER_ENV="$TMP/setup/infra/server.env"
{
  # Preserve the positional parameter for the generated script.
  # shellcheck disable=SC2016
  printf 'fail() { echo "$1" >&2; exit 1; }\n'
  for section in preflight sync; do
    awk -v section="$section" '
      $0 == "# BEGIN account-merge-pause " section { active=1; next }
      $0 == "# END account-merge-pause " section { active=0; next }
      active { print }
    ' "$DEPLOY"
    if [ "$section" = preflight ]; then printf 'SECRETS_CHANGED=0\n'; fi
  done
  # Evaluate the flag in the generated script, not in this harness.
  # shellcheck disable=SC2016
  printf 'echo "changed=$SECRETS_CHANGED"\n'
} > "$TMP/blocks.sh"
bash -n "$TMP/blocks.sh"
grep -q 'mapfile' "$TMP/blocks.sh"
grep -q 'SECRETS_CHANGED=1' "$TMP/blocks.sh"

run_case() {
  local name="$1" config="$2" prior="$3" expected="$4" changed="$5" status=0
  printf '%s\n' "$config" > "$SERVER_ENV"
  printf '%s\n' "$prior" > "$ENV_FILE"
  printf '%s\n' "$expected" > "$TMP/expected"
  bash -euo pipefail "$TMP/blocks.sh" > "$TMP/$name.log" 2>&1 || status=$?
  if [ "$changed" = invalid ]; then
    [ "$status" = 1 ]
  else
    [ "$status" = 0 ]
    grep -qx "changed=$changed" "$TMP/$name.log"
  fi
  cmp "$ENV_FILE" "$TMP/expected"
}
base='OTHER=fixture'
paused="$base"$'\nACCOUNT_MERGE_PAUSED=1'
enabled="$base"$'\nACCOUNT_MERGE_PAUSED=0'
run_case absent '# ACCOUNT_MERGE_PAUSED=1' "$base" "$base" 0
run_case preserve '# ACCOUNT_MERGE_PAUSED=1' "$paused" "$paused" 0
run_case pause 'ACCOUNT_MERGE_PAUSED=1' "$base" "$paused" 1
run_case same 'ACCOUNT_MERGE_PAUSED=1' "$paused" "$paused" 0
run_case enable 'ACCOUNT_MERGE_PAUSED=0' "$paused" "$enabled" 1
run_case repause 'ACCOUNT_MERGE_PAUSED=1' "$enabled" "$paused" 1
run_case duplicate-saved 'ACCOUNT_MERGE_PAUSED=1' "$enabled"$'\nACCOUNT_MERGE_PAUSED=1' "$paused" 1
run_case invalid 'ACCOUNT_MERGE_PAUSED=true' "$paused" "$paused" invalid
run_case empty 'ACCOUNT_MERGE_PAUSED=' "$paused" "$paused" invalid
run_case duplicate-config $'ACCOUNT_MERGE_PAUSED=1\nACCOUNT_MERGE_PAUSED=0' "$paused" "$paused" invalid
echo 'deploy-merge-pause: 10 isolated cases passed'
