#!/usr/bin/env bash
# ADR-188 · запускает команды проверки в контейнере на своём сервере (раннер GitHub под пользователем blokum-ci).
# Использование: bash infra/ci/run.sh '<команды bash>'
# Образ собирается при первом запуске и при изменении Dockerfile или версии Playwright. Контейнер:
#  — в своей сети (базы и порты сервера не видны), без доступа к папкам сервера, кроме рабочей папки задания;
#  — с пониженным приоритетом процессора и пределом памяти: остальные службы сервера важнее проверок;
#  — после работы возвращает файлы рабочей папки пользователю раннера (иначе checkout не сможет её очистить).
set -euo pipefail

command -v docker >/dev/null || { echo "docker не найден" >&2; exit 2; }
[ $# -eq 1 ] || { echo "Использование: $0 '<команды bash>'" >&2; exit 2; }

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"

PW="$(grep -m1 -oE 'playwright-core@[0-9]+\.[0-9]+\.[0-9]+' "$ROOT/pnpm-lock.yaml" | cut -d@ -f2)"
[ -n "$PW" ] || { echo "Не удалось определить версию Playwright из pnpm-lock.yaml" >&2; exit 2; }
TAG="blokum-ci:$(printf '%s\n%s\n' "$PW" "$(cat "$HERE/Dockerfile")" | sha256sum | cut -c1-12)"

if ! docker image inspect "$TAG" >/dev/null 2>&1; then
  echo "::group::Сборка образа $TAG"
  docker build --pull --build-arg "PLAYWRIGHT_VERSION=$PW" -t "$TAG" "$HERE"
  echo "::endgroup::"
fi

exec docker run --rm --init \
  --shm-size=2g --cpu-shares=512 --memory=10g --stop-timeout=30 --security-opt no-new-privileges \
  -v "$ROOT":/work -w /work \
  -v blokum-ci-pnpm:/root/.local/share/pnpm \
  -v blokum-ci-pw:/root/.cache/ms-playwright \
  -e CI=true \
  -e HOST_UID="$(id -u)" -e HOST_GID="$(id -g)" \
  -e DATABASE_URL -e REDIS_URL \
  -e NEXT_TELEMETRY_DISABLED -e TURBO_TELEMETRY_DISABLED \
  -e PLAYWRIGHT_HTML_OUTPUT_DIR -e PW_CHROMIUM_PATH \
  "$TAG" bash -euo pipefail -c 'trap '\''chown -R "$HOST_UID:$HOST_GID" /work'\'' EXIT; git config --global --add safe.directory /work; '"$1"
