#!/usr/bin/env bash
# Exact checkout only; this fixture never connects to a deployed service or existing database.
set -euo pipefail

WORK=$(cd "$(dirname "$0")" && pwd)
[[ "$WORK" == /tmp/blokum-boards-ci.* ]] || { echo 'Disposable board workspace required' >&2; exit 2; }
if [ "$#" -ne 3 ] || [ "$1" != '--checkout' ] || ! [[ "$3" =~ ^[0-9a-f]{40}$ ]]; then
  echo 'Usage: boards-isolated.sh --checkout PATH EXACT_SHA' >&2
  exit 2
fi
APP=$(realpath -e -- "$2")
actual=$(git -c "safe.directory=$APP" -C "$APP" rev-parse --verify HEAD)
[ "$actual" = "$3" ] || { echo 'Expected checkout SHA does not match' >&2; exit 2; }
printf 'checkout_sha=%s\n' "$actual"
PG_BIN=${PG_BIN:-/usr/lib/postgresql/16/bin}
K6=$(realpath "$WORK/k6")
RESULT="$WORK/summary.json"

free_port() {
  node --input-type=module -e "import net from 'node:net';const s=net.createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()});"
}

if [ -s "$HOME/.nvm/nvm.sh" ]; then
  export NVM_DIR="$HOME/.nvm"
  # shellcheck source=/dev/null
  . "$NVM_DIR/nvm.sh" >/dev/null
  export PATH="$(dirname "$(nvm which 22)"):$PATH"
fi
for tool in node redis-server redis-cli curl jq; do command -v "$tool" >/dev/null; done
for tool in initdb pg_ctl psql; do test -x "$PG_BIN/$tool"; done
export PATH="$PG_BIN:$PATH"

PGPORT=$(free_port)
REDIS_PORT=$(free_port)
API_PORT=$(free_port)
password=$(openssl rand -hex 24)
printf '%s\n' "$password" > "$WORK/postgres-pass"
chmod 600 "$WORK/postgres-pass"
export DATABASE_URL="postgresql://loadtest:$password@127.0.0.1:$PGPORT/postgres"
export REDIS_URL="redis://127.0.0.1:$REDIS_PORT/0"
export API_PORT API_HOST=127.0.0.1 DATA_ROOT="$WORK"
export MEDIA_REQUIRE_SCANNERS=0
export WEB_URL="http://127.0.0.1:$API_PORT"
unset NODE_ENV

api_pid=
redis_pid=
cleanup() {
  for pid in "$api_pid" "$redis_pid"; do
    if [ -n "$pid" ]; then kill "$pid" 2>/dev/null || true; fi
  done
  pg_ctl -D "$WORK/postgres" -m immediate stop >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

initdb -D "$WORK/postgres" -U loadtest --pwfile="$WORK/postgres-pass" --auth-local=trust --auth-host=scram-sha-256 >/dev/null
pg_ctl -D "$WORK/postgres" -l "$WORK/postgres.log" -o "-p $PGPORT -h 127.0.0.1 -k $WORK" -w start >/dev/null
redis-server --bind 127.0.0.1 --port "$REDIS_PORT" --save "" --appendonly no --dir "$WORK" >"$WORK/redis.log" 2>&1 &
redis_pid=$!
for attempt in $(seq 1 20); do
  if redis-cli -p "$REDIS_PORT" ping 2>/dev/null | grep -qx PONG; then break; fi
  sleep 0.5
done

cd "$APP"
node packages/db/dist/cli/migrate.js
document=$(node --input-type=module <<'JS'
import { createDocument } from './packages/schema/dist/index.js';
console.log(JSON.stringify(createDocument({ title: 'Синтетическое табло' })));
JS
)
psql -q "$DATABASE_URL" -v ON_ERROR_STOP=1 -v fixture="$document" <<'SQL'
BEGIN;
INSERT INTO users (id, display_name) VALUES ('load-owner', 'Тестовый организатор');
INSERT INTO subscriptions (id, user_id, plan_code, period, status, current_period_start, current_period_end)
VALUES ('load-sub', 'load-owner', 'PRO', 'MONTH', 'ACTIVE', now() - interval '1 day', now() + interval '29 days');
INSERT INTO projects (id, owner_id, title, slug, status)
VALUES ('load-project', 'load-owner', 'Синтетическое табло', 'load-project', 'PUBLISHED');
INSERT INTO project_versions (id, project_id, number, document, schema_version, sha256, kind)
SELECT 'load-version', 'load-project', 1, doc, (doc->>'schemaVersion')::int, md5(doc::text), 'PUBLISHED'
FROM (SELECT :'fixture'::jsonb AS doc) source;
UPDATE projects SET published_version_id='load-version' WHERE id='load-project';
INSERT INTO boards (project_id, code, enabled) VALUES ('load-project', 'testboard1', true);
INSERT INTO participant_sessions (id, project_id, version_id, status, completed_at, score)
SELECT 'load-session-'||i, 'load-project', 'load-version', 'COMPLETED', now() - (5000-i)*interval '1 second', i
FROM generate_series(1,5000) i;
COMMIT;
SQL

node apps/api/dist/main.js >"$WORK/api.log" 2>&1 &
api_pid=$!
for attempt in $(seq 1 40); do
  if curl -fsS --max-time 2 "$WEB_URL/api/v1/health" >"$WORK/health-before.json" 2>/dev/null &&
    jq -e '.status == "ok"' "$WORK/health-before.json" >/dev/null; then break; fi
  sleep 0.5
done
if ! jq -e '.status == "ok"' "$WORK/health-before.json" >/dev/null; then
  tail -30 "$WORK/api.log" >&2
  exit 1
fi

verify_fixture() {
  curl -fsS --max-time 10 "$WEB_URL/api/v1/board/testboard1" |
    jq -e '.slug == "load-project" and .total == 5000 and (.rows|length) == 200 and .rows[0].rank == 1 and .rows[0].value == 5000' >/dev/null
}
verify_fixture
echo 'Synthetic fixture before load: 5000 sessions, 200 rows, top score 5000'
# The board cache lasts three seconds; start from an expired entry.
sleep 4
result=0
"$K6" run --quiet --summary-export="$RESULT" -e BASE_URL="$WEB_URL" -e CODES=testboard1 -e VUS=50 -e DURATION=2m "$WORK/board.js" || result=$?
verify_fixture
echo 'Synthetic fixture after load: 5000 sessions, 200 rows, top score 5000'
# At least all 50 VUs polled multiple times; a missing/empty metrics result is not success.
jq -e '.metrics.http_reqs.count >= 100 and .metrics.checks.passes >= 100 and ((.metrics.vus_max.max // .metrics.vus_max.value) == 50)' "$RESULT" >/dev/null || result=1
exit "$result"
