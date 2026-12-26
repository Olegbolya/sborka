#!/usr/bin/env bash
# Runs on the VPS with the deployed API build and disposable data.
set -euo pipefail

WORK=$(cd "$(dirname "$0")" && pwd)
if [ "$#" -eq 0 ]; then
  APP=$(readlink -f "$HOME/blokum/current")
elif [ "$#" -eq 3 ] && [ "$1" = '--checkout' ] && [[ "$3" =~ ^[0-9a-f]{40}$ ]]; then
  APP=$(realpath -e -- "$2")
  actual=$(git -c "safe.directory=$APP" -C "$APP" rev-parse --verify HEAD)
  if [ "$actual" != "$3" ]; then
    echo "Expected checkout SHA does not match" >&2
    exit 2
  fi
  printf 'checkout_sha=%s\n' "$actual"
else
  echo 'Usage: rooms-vps.sh [--checkout PATH EXACT_SHA]' >&2
  exit 2
fi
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
for tool in node redis-server redis-cli curl; do command -v "$tool" >/dev/null; done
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
export ROOM_JOINS_PER_HOUR_PER_IP=1000 MEDIA_REQUIRE_SCANNERS=0
export WEB_URL="http://127.0.0.1:$API_PORT"
unset NODE_ENV

api_pid=
redis_pid=
vote_pid=
cleanup() {
  for pid in "$vote_pid" "$api_pid" "$redis_pid"; do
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
import { createBlock, createDocument } from './packages/schema/dist/index.js';
const doc = createDocument({ title: 'Нагрузочный тест: совместная игра' });
doc.settings.room = { enabled: true, maxMembers: 10, journal: 'organizer' };
doc.screens[0].blocks.push(createBlock('feed', { props: { allowSend: true } }), createBlock('vote', { id: 'loadvote' }));
console.log(JSON.stringify(doc));
JS
)
psql -q "$DATABASE_URL" -v ON_ERROR_STOP=1 -v fixture="$document" <<'SQL'
BEGIN;
INSERT INTO users (id, display_name) VALUES ('load-owner', 'Тестовый организатор');
INSERT INTO projects (id, owner_id, title, slug, status)
VALUES ('load-project', 'load-owner', 'Нагрузочный тест', 'load-project', 'PUBLISHED');
INSERT INTO project_versions (id, project_id, number, document, schema_version, sha256, kind)
SELECT 'load-version', 'load-project', 1, doc, (doc->>'schemaVersion')::int, md5(doc::text), 'PUBLISHED'
FROM (SELECT :'fixture'::jsonb AS doc) source;
UPDATE projects SET published_version_id='load-version' WHERE id='load-project';
INSERT INTO rooms (id, code, project_id, version_id, organizer_id, max_members)
SELECT code, code, 'load-project', 'load-version', 'load-owner', 10
FROM (SELECT 'testload'||lpad(i::text,2,'0') AS code FROM generate_series(1,20) i) rooms;
COMMIT;
SQL

node apps/api/dist/main.js >"$WORK/api.log" 2>&1 &
api_pid=$!
for attempt in $(seq 1 40); do
  if curl -fsS "$WEB_URL/api/v1/health" >"$WORK/health-before.json" 2>/dev/null; then break; fi
  sleep 0.5
done
if [ ! -s "$WORK/health-before.json" ]; then tail -30 "$WORK/api.log" >&2; exit 1; fi

codes=$(psql -qAt "$DATABASE_URL" -c "SELECT string_agg(code, ',' ORDER BY code) FROM rooms")
(
  for attempt in $(seq 1 60); do
    joined=$(psql -qAt "$DATABASE_URL" -c 'SELECT count(*) FROM room_members')
    if [ "$joined" = 200 ]; then
      psql -q "$DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
INSERT INTO room_votes (id, room_id, block_id, title, candidates)
SELECT r.id, r.id, 'loadvote', 'Тестовое голосование', jsonb_agg(m.id ORDER BY m.joined_at)
FROM rooms r JOIN room_members m ON m.room_id=r.id
GROUP BY r.id HAVING count(*)=10;
SQL
      break
    fi
    sleep 1
  done
  for attempt in $(seq 1 5); do
    printf '\nCPU %% и RSS KiB (API и Redis), память узла и нагрузка:\n'
    ps -p "$api_pid,$redis_pid" -o comm,pcpu,rss
    free -m | head -2
    uptime
    sleep 20
  done
) &
vote_pid=$!

result=0
"$K6" run --quiet --summary-export="$RESULT" -e BASE_URL="$WEB_URL" -e CODES="$codes" "$WORK/rooms.js" || result=$?
psql -qAt "$DATABASE_URL" -c "SELECT 'rooms='||count(*) FROM rooms UNION ALL SELECT 'members='||count(*) FROM room_members UNION ALL SELECT 'ballots='||count(*) FROM room_vote_ballots"
test "$(psql -qAt "$DATABASE_URL" -c 'SELECT count(*) FROM room_vote_ballots')" = 200 || result=1
curl -fsS "$WEB_URL/api/v1/health"
echo
exit "$result"
