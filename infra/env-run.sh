#!/usr/bin/env bash
# Запуск команды с настройками из .env.prod без исполнения файла как кода оболочки (ревью P11.7-3, М-8).
# Раньше cron делал `. .env.prod`: значения в файле не в кавычках, и пароль с пробелом, `$`, `;` или кавычкой ломал строку
# или исполнял её часть. Здесь каждая строка KEY=VALUE читается буквально — так же, как её читают процессы PM2
# (infra/pm2/ecosystem.config.cjs): имя из заглавных латинских букв, цифр и «_», парные кавычки вокруг значения снимаются.
#
#   bash infra/env-run.sh /путь/.env.prod команда [аргументы…]
set -euo pipefail

[ "$#" -ge 2 ] || { echo "Использование: env-run.sh <файл настроек> <команда> [аргументы…]" >&2; exit 2; }
ENV_FILE="$1"
shift
[ -r "$ENV_FILE" ] || { echo "Нет файла настроек $ENV_FILE" >&2; exit 2; }

while IFS= read -r line || [ -n "$line" ]; do
  line="${line%$'\r'}"
  # Пробелы по краям строки не значимы (как .trim() в ecosystem.config.cjs).
  line="${line#"${line%%[![:space:]]*}"}"
  line="${line%"${line##*[![:space:]]}"}"
  [[ "$line" =~ ^([A-Z][A-Z0-9_]*)=(.*)$ ]] || continue
  key="${BASH_REMATCH[1]}"
  value="${BASH_REMATCH[2]}"
  if [[ "$value" =~ ^\"(.*)\"$ ]] || [[ "$value" =~ ^\'(.*)\'$ ]]; then value="${BASH_REMATCH[1]}"; fi
  export "$key=$value"
done <"$ENV_FILE"

exec "$@"
