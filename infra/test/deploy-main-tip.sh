#!/usr/bin/env bash
# No network, server, credentials, or real shared environment.
set -euo pipefail
DEPLOY="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/deploy.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
REPO="$TMP/source"
git init -q -b main "$REPO"
git -C "$REPO" config user.name Fixture
git -C "$REPO" config user.email fixture@example.invalid
mkdir "$REPO/infra"
printf 'fixture\n' > "$REPO/infra/marker"
git -C "$REPO" add infra
git -C "$REPO" commit -qm base
OLD="$(git -C "$REPO" rev-parse HEAD)"
git -C "$REPO" commit -qm latest --allow-empty
TIP="$(git -C "$REPO" rev-parse HEAD)"
git -C "$REPO" checkout -qb other "$OLD"
git -C "$REPO" commit -qm unrelated --allow-empty
OTHER="$(git -C "$REPO" rev-parse HEAD)"
run_case() {
  local name="$1" sha="$2" require="$3" expected="$4" status=0
  local root="$TMP/$name" log="$TMP/$name.log"
  BLOKUM_ROOT="$root" REPO_URL="file://$REPO" DEPLOY_SHA="$sha" \
    DEPLOY_REQUIRE_MAIN_TIP="$require" bash "$DEPLOY" > "$log" 2>&1 || status=$?
  if [ "$status" != "$expected" ]; then
    cat "$log" >&2
    echo "$name: expected $expected, got $status" >&2
    exit 1
  fi
  if [ "$expected" = 3 ]; then
    # The script reached archive setup, then stopped because there is no .env.prod.
    [ -f "$root/setup/infra/marker" ]
    grep -q 'Сервер ещё не подготовлен' "$log"
  else
    [ ! -e "$root/setup" ]
    [ -z "$(find "$root/releases" -mindepth 1 -maxdepth 1 -print -quit)" ]
    [ ! -f "$root/shared/.env.prod" ]
  fi
}
run_case stale "$OLD" 1 1
grep -q 'больше не является вершиной main' "$TMP/stale.log"
run_case current "$TIP" 1 3
run_case local-ancestor "$OLD" 0 3
run_case foreign "$OTHER" 1 1
run_case malformed invalid 1 1
echo 'deploy-main-tip: 5 isolated cases passed'
