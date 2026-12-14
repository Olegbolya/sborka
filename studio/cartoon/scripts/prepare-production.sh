#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -ne 1 ]; then
  echo 'Укажите локальный клон blokker-cartoon: npm run production:prepare -- /путь/к/клону' >&2
  exit 2
fi

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source_root="$(cd "$1" && pwd)"
commit="$(cat "$root/production-source.txt")"
if [ -e "$root/.production" ] || [ -L "$root/.production" ]; then
  echo 'Каталог .production уже существует. Сохраните его под другим именем перед обновлением.' >&2
  exit 2
fi

if [ "$(git -C "$source_root" rev-parse HEAD)" != "$commit" ]; then
  echo "Переключите исходный клон на ревизию $commit перед импортом." >&2
  exit 2
fi

paths=(video/src video/public)
if ! git -C "$source_root" diff --quiet HEAD -- "${paths[@]}"; then
  echo 'Сохраните изменения исходного проекта отдельно и подготовьте чистую копию нужной ревизии.' >&2
  exit 2
fi

temporary="$(mktemp -d "$root/.production-import.XXXXXX")"
trap 'rm -rf "$temporary"' EXIT
git -C "$source_root" ls-tree --name-only -rz "$commit" -- "${paths[@]}" |
  while IFS= read -r -d '' path; do
    if [ ! -f "$source_root/$path" ] || [ -L "$source_root/$path" ]; then
      printf 'В исходном клоне отсутствует обычный файл %s.\n' "$path" >&2
      exit 1
    fi
    install -Dm644 "$source_root/$path" "$temporary/$path"
  done
cp -R "$root/src/shared/." "$temporary/video/src/"
if ! mv -Tn "$temporary/video" "$root/.production" || [ -d "$temporary/video" ]; then
  echo 'Не удалось создать .production. Существующие материалы сохранены.' >&2
  exit 1
fi

printf 'Материалы %s подготовлены в .production.\n' "${commit:0:12}"
