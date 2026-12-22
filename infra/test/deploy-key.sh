#!/usr/bin/env bash
# Execute the actual workflow step with a mock SSH command and inert fixture data.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/bin" "$TMP/home" "$TMP/runner"
awk '
  /^      - name: Деплой$/ { active=1; next }
  active && /^        run: \|$/ { body=1; next }
  body && /^      - name:/ { exit }
  body { sub(/^          /, ""); print }
' "$ROOT/.github/workflows/deploy.yml" > "$TMP/step.sh"
[ -s "$TMP/step.sh" ]
bash -n "$TMP/step.sh"
cat > "$TMP/bin/ssh" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
cat >/dev/null
[ "$1" = -i ]
key="$2"
[[ "$key" == "$RUNNER_TEMP"/blokum-deploy.* ]]
[ "$(stat -c %a "$key")" = 600 ]
[ "$(cat "$key")" = "$KEY" ]
printf '%s\n' "$key" > "$SSH_RECORD"
if [ -n "${PEER_RECORD:-}" ]; then
  for ((i=0; i<100; i++)); do
    [ -s "$PEER_RECORD" ] && break
    sleep 0.02
  done
  [ -s "$PEER_RECORD" ]
  [ "$(cat "$PEER_RECORD")" != "$key" ]
  [ "$(cat "$key")" = "$KEY" ]
fi
exit "$SSH_STATUS"
MOCK
chmod +x "$TMP/bin/ssh"
export HOME="$TMP/home" RUNNER_TEMP="$TMP/runner" PATH="$TMP/bin:$PATH"
[ "$(command -v ssh)" = "$TMP/bin/ssh" ]
run_case() {
  local name="$1" key="$2" ssh_status="$3" expected="$4" peer="${5:-}"
  local dir="$TMP/$name" status=0
  mkdir -p "$dir/infra"
  printf ':\n' > "$dir/infra/deploy.sh"
  (
    cd "$dir"
    KEY="$key" SSH_RECORD="$TMP/$name.record" PEER_RECORD="$peer" SSH_STATUS="$ssh_status" \
      GITHUB_STEP_SUMMARY="$dir/summary" DEPLOY_SHA=fixture SERVER=not-a-server \
      bash -e "$TMP/step.sh" > "$dir/log" 2>&1
  ) || status=$?
  if [ "$status" != "$expected" ]; then
    cat "$dir/log" >&2
    echo "$name: expected $expected, got $status" >&2
    exit 1
  fi
  if [ -n "$key" ]; then
    [ -s "$TMP/$name.record" ]
    [ ! -e "$(cat "$TMP/$name.record")" ]
  else
    [ ! -e "$TMP/$name.record" ]
  fi
}
run_case success fixture-a 0 0
run_case failure fixture-b 19 19
run_case missing '' 0 1
run_case parallel-a fixture-c 0 0 "$TMP/parallel-b.record" &
p1=$!
run_case parallel-b fixture-d 0 0 "$TMP/parallel-a.record" &
p2=$!
wait "$p1"
wait "$p2"
[ "$(cat "$TMP/parallel-a.record")" != "$(cat "$TMP/parallel-b.record")" ]
[ -z "$(find "$TMP/runner" -mindepth 1 -maxdepth 1 -print -quit)" ]
[ ! -e "$HOME/.ssh/deploy_key" ]
echo 'deploy-key: 5 isolated cases passed'
