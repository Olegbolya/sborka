#!/usr/bin/env bash
# Диагностика Блоккера на сервере (workflow «Диагностика сервера»). Только чтение; секреты не печатаются.
set -uo pipefail
APP_ROOT="${BLOKUM_ROOT:-$HOME/blokum}"
LOGS="${BLOKUM_LOGS:-$HOME/logs}"
ENV_FILE="$APP_ROOT/shared/.env.prod"
export NVM_DIR="$HOME/.nvm"
# shellcheck disable=SC1091 # nvm lives only on the server
[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh" >/dev/null && nvm use 22 >/dev/null 2>&1

# Ревью P11.7-3, М-2: вывод уходит в журнал GitHub Actions — телефоны, ключи, шестизначные коды и IP-адреса скрываются.
# Код — только отдельное шестизначное число: даты и номера вида 20261120 не портятся.
mask() { sed -E 's/\+?7[0-9]{10}/+7••••••••••/g; s/(token|secret|password|key)=[^ &"]+/\1=•••/Ig; s/\b[0-9]{6}\b/••••••/g; s/\b([0-9]{1,3}\.){3}[0-9]{1,3}\b/•.•.•.•/g'; }

echo "── Релиз"
if [ -L "$APP_ROOT/current" ]; then
  echo "current: $(basename "$(readlink "$APP_ROOT/current")"), коммит $(head -c 12 "$APP_ROOT/current/REVISION" 2>/dev/null)"
  echo "релизы: $(find "$APP_ROOT/releases" -mindepth 1 -maxdepth 1 -type d | wc -l)"
else
  echo "Блоккер ещё не развёрнут"
fi
[ -f "$ENV_FILE" ] && echo ".env.prod: есть ($(stat -c %a "$ENV_FILE"))" || echo ".env.prod: НЕТ — нужен server-setup.sh"
# 09.12.2026 · тревога «Ночная копия медиа не сделана»: что мешает — нет rsync, нет задания в cron, нет скрипта в релизе, ошибка в журнале.
echo "== Копия медиа (infra/backup-media.sh, задание в 03:50) =="
echo "  rsync: $(command -v rsync >/dev/null && echo есть || echo 'НЕТ — владельцу: server-setup.sh')"
echo "  задание cron: $( [ -f /etc/cron.d/blokum-backup ] && grep -c backup-media /etc/cron.d/blokum-backup | sed 's/^0$/файл есть, строки про медиа нет/;s/^[1-9].*/есть/' || echo 'файла /etc/cron.d/blokum-backup НЕТ — server-setup.sh не запускался' )"
echo "  скрипт в релизе: $( [ -f "$APP_ROOT/current/infra/backup-media.sh" ] && echo есть || echo 'НЕТ' )"
media_dir="$(grep -E '^MEDIA_ROOT=' "$ENV_FILE" 2>/dev/null | cut -d= -f2-)"
echo "  папка медиа: ${media_dir:-/srv/blokum/media (по умолчанию)} · файлов: $(find "${media_dir:-/srv/blokum/media}" -type f 2>/dev/null | wc -l) · свободно на диске копий: $(df -h --output=avail /srv/blokum 2>/dev/null | tail -n 1 | tr -d ' ')"
echo "  снимки: $(find /srv/blokum/backups/media -maxdepth 1 -name 'media-*' 2>/dev/null | wc -l) · последний: $(find /srv/blokum/backups/media -maxdepth 1 -name 'media-*' -printf '%f\n' 2>/dev/null | sort | tail -n 1)"
echo "  права на папку копий: $(stat -c '%U %a' /srv/blokum/backups 2>/dev/null || echo 'нет папки')"
echo "  журнал копий (последние строки):"
tail -n 12 "$LOGS/backup.log" 2>/dev/null | cut -c1-220 | sed 's/^/    /' | mask || echo "    журнала нет"
# ADR-132 · the Policy says the error log of the web server (with full addresses) is kept 14 days at most: the rotation is shown here.
echo "== Ротация журналов nginx (политика ПД: журнал ошибок — не дольше 14 дней) =="
grep -hE '^\s*(daily|weekly|monthly|rotate|maxage)\b' /etc/logrotate.d/nginx 2>/dev/null | tr -s ' ' | sed 's/^/  /' || echo "  файл /etc/logrotate.d/nginx не найден"
# ADR-133 · in production a file is not served before the antivirus and (for GIF, video, sound) ffmpeg have processed it.
echo "== Инструменты обработки файлов (обязательны в рабочей среде) =="
echo "  ffmpeg: $(ffmpeg -version 2>/dev/null | head -n 1 | cut -c1-60 || echo 'НЕ НАЙДЕН — видео, GIF и звук будут ждать')"
echo "  clamdscan: $(clamdscan --version 2>/dev/null | cut -c1-60 || echo 'нет')"
echo "  clamscan: $(clamscan --version 2>/dev/null | cut -c1-60 || echo 'НЕ НАЙДЕН — файлы будут ждать антивирус')"
echo "  heif-convert (фото HEIC): $(command -v heif-convert >/dev/null && echo есть || echo 'НЕТ — фото HEIC будут ждать; владельцу: server-setup.sh')"
db_url="$(grep '^DATABASE_URL=' "$ENV_FILE" 2>/dev/null | cut -d= -f2-)"
echo "  файлы, ждущие обработки дольше часа: $( [ -n "$db_url" ] && psql "$db_url" -Atc "select count(*) from media where status in ('UPLOADED','PROCESSING') and created_at < now() - interval '1 hour'" 2>/dev/null || echo 'не удалось прочитать')"
# The notice to Roskomnadzor says backups are encrypted (infra/backup.sh refuses to make an unencrypted one): whether the key is set
# (never its value) and the newest copy are shown.
echo "== Резервные копии базы (шифрование age) =="
if grep -qE '^AGE_RECIPIENT(_FILE)?=.+' "$ENV_FILE" 2>/dev/null; then echo "  ключ шифрования: задан"; else echo "  ключ шифрования: НЕ ЗАДАН — копии не делаются (владельцу: age-keygen, публичную часть в .env.prod как AGE_RECIPIENT)"; fi
backups_dir="$(grep '^BACKUP_DIR=' "$ENV_FILE" 2>/dev/null | cut -d= -f2-)"
backups_dir="${backups_dir:-/srv/blokum/backups}"
newest="$(find "$backups_dir" -maxdepth 1 -name '*.dump.age' -printf '%TY-%Tm-%Td %TH:%TM %s\n' 2>/dev/null | sort | tail -n 1)"
echo "  последняя копия: ${newest:-нет ни одной} · всего: $(find "$backups_dir" -maxdepth 1 -name '*.dump.age' 2>/dev/null | wc -l)"
# P11.3 · 05-LEGAL §8 «канал тревог администратору работает»: только «задано / не задано», значения не печатаются.
echo "== Тревоги администратору (P0.6; во ВКонтакте — решение владельца 23.11.2026) =="
echo "  ключ сообщества VK_GROUP_TOKEN: $(grep -q '^VK_GROUP_TOKEN=.' "$ENV_FILE" 2>/dev/null && echo 'задан' || echo 'НЕ ЗАДАН — тревоги не уходят')"
echo "  получателей тревог (подключили в админке → «Состояние»): $( [ -n "$db_url" ] && psql "$db_url" -Atc "select count(*) from alert_recipients l join users u on u.id = l.user_id where u.role = 'ADMIN' and u.status = 'ACTIVE'" 2>/dev/null || echo 'база не читается')"
echo "── Ошибки API (5xx, последние; по коду запроса из сообщения «Внутренняя ошибка сервера»)"
# shellcheck disable=SC2016 # JavaScript for node, not shell
grep -ahE '"msg":"(необработанная ошибка|ошибка внешнего сервиса)"' "$LOGS/blokum-api-out.log" "$LOGS/blokum-api-error.log" 2>/dev/null | tail -n 6 | node -e '
  const lines = require("fs").readFileSync(0, "utf8").split("\n").filter(Boolean);
  for (const l of lines) {
    try {
      const j = JSON.parse(l.slice(l.indexOf("{")));
      const e = j.err ?? {};
      console.log(`${j.time ?? ""} ${j.requestId ?? ""} ${j.status ?? ""} ${j.code ?? ""} → ${j.cause ?? `${e.type ?? ""}: ${String(e.message ?? "").slice(0, 300)}`}`);
      if (e.stack) console.log("   " + String(e.stack).split("\n").slice(1, 4).map((x) => x.trim()).join(" | ").slice(0, 400));
    } catch { console.log(l.slice(0, 300)); }
  }' 2>&1 | mask
[ -f "$ENV_FILE" ] && echo "платежи: $(grep -oE '^(PAYMENT_PROVIDER|PAYMENT_PROVIDERS)=[a-z,]+' "$ENV_FILE" | tr '\n' ' ')· заданы: $(grep -oE '^(YOOKASSA|ROBOKASSA)_[A-Z0-9_]+=.' "$ENV_FILE" | cut -d= -f1 | tr '\n' ' ')"
# Only the kind of the YooKassa key (live_/test_), its length and stray spaces — never the key itself.
if [ -f "$ENV_FILE" ]; then
  yk="$(grep -E '^YOOKASSA_SECRET_KEY=' "$ENV_FILE" | tail -1 | cut -d= -f2-)"
  echo "ЮKassa: магазин $(grep -E '^YOOKASSA_SHOP_ID=' "$ENV_FILE" | tail -1 | cut -d= -f2- | tr -cd '0-9'), ключ вида ${yk:0:5}…, длина ${#yk}$(case "$yk" in *[[:space:]]*|\"*|\'*) echo ', ЕСТЬ пробелы или кавычки';; esac), строк с ключом: $(grep -cE '^YOOKASSA_SECRET_KEY=' "$ENV_FILE")"
fi
# The keys are checked by YooKassa itself (GET /v3/me — the shop the key belongs to); only the answer's status and shop are shown.
if [ -f "$ENV_FILE" ] && grep -qE '^YOOKASSA_SECRET_KEY=.' "$ENV_FILE"; then
  me="$(curl -sS -m 15 -o /tmp/bk-yoo-me.json -w '%{http_code}' -K - https://api.yookassa.ru/v3/me 2>&1 <<CURL
user = "$(grep -E '^YOOKASSA_SHOP_ID=' "$ENV_FILE" | tail -1 | cut -d= -f2-):$(grep -E '^YOOKASSA_SECRET_KEY=' "$ENV_FILE" | tail -1 | cut -d= -f2-)"
CURL
)"
  echo "ЮKassa /v3/me: ответ $me · $(node -e 'try{const j=JSON.parse(require("fs").readFileSync("/tmp/bk-yoo-me.json","utf8"));console.log([j.account_id&&"магазин "+j.account_id,j.test!==undefined&&(j.test?"ТЕСТОВЫЙ":"боевой"),j.status,j.code,j.description].filter(Boolean).join(" · "))}catch{console.log("нет ответа")}' 2>&1)"
  rm -f /tmp/bk-yoo-me.json
fi
# Does the running API see the same key as the file? (node --env-file does not override a variable the process already has.) Only «same / differs».
api_pid="$(pm2 pid blokum-api 2>/dev/null | head -1)"
if [ -n "$api_pid" ] && [ "$api_pid" != 0 ] && [ -r "/proc/$api_pid/environ" ] && [ -f "$ENV_FILE" ]; then
  in_proc="$(tr '\0' '\n' <"/proc/$api_pid/environ" | grep -E '^YOOKASSA_SECRET_KEY=' | sha256sum | cut -c1-12)"
  in_file="$(grep -E '^YOOKASSA_SECRET_KEY=' "$ENV_FILE" | tail -1 | sha256sum | cut -c1-12)"
  none="$(printf '' | sha256sum | cut -c1-12)"
  if [ "$in_proc" = "$none" ]; then echo "ключ ЮKassa в процессе API: не задан окружением (берётся из .env.prod)"
  elif [ "$in_proc" = "$in_file" ]; then echo "ключ ЮKassa в процессе API: такой же, как в .env.prod"
  else echo "ключ ЮKassa в процессе API: ДРУГОЙ, чем в .env.prod (процесс держит старое значение)"; fi
fi
echo "── Уведомления платёжных сервисов (последние; только адрес, ответ и время)"
grep -aE '"[A-Z]+ /api/v1/payments/[a-z]+/(result|notify|notifications|webhook)[^"]*" [0-9]{3} ' /var/log/nginx/blokum-access.log 2>/dev/null | tail -n 6 | awk '{print $4, $6, $7, $9}' | sed -E 's/\?[^ ]*//' | cut -c1-160
echo "  в журнале nginx строк с robokassa: $(grep -ac 'robokassa' /var/log/nginx/blokum-access.log 2>/dev/null || echo 'журнал не читается')"
# shellcheck disable=SC2016 # JavaScript for node, not shell
grep -ahE 'payments/robokassa|отказ в платёжном' "$LOGS/blokum-api-out.log" 2>/dev/null | tail -n 4 | sed -E 's/^[^{]*//' | node -e 'for (const l of require("fs").readFileSync(0,"utf8").split("\n").filter(Boolean)) { try { const j = JSON.parse(l); console.log(`  ${j.time} ${j.method ?? ""} ${String(j.path ?? "").split("?")[0]} → ${j.status ?? ""} ${j.code ?? ""} ${j.msg ?? ""} ${j.cause ?? ""}`); } catch { console.log("  " + l.slice(0, 200)); } }' 2>&1 | mask
grep -ahE 'robokassa|Robokassa|уведомлени' "$LOGS/blokum-api-out.log" 2>/dev/null | grep -aE '"level":"(warn|error)"|"level":[45]0' | tail -n 4 | cut -c1-400 | mask
echo "== Ресурсы сервера (для выбора VPS) =="
echo "  процессор: $(nproc) ядер, $(grep -m1 'model name' /proc/cpuinfo | cut -d: -f2 | sed 's/^ *//')"
echo "  память: $(free -m | awk '/^Mem:/{print "всего "$2" МБ, занято "$3" МБ, доступно "$7" МБ"}')"
echo "  нагрузка (1/5/15 мин): $(cut -d' ' -f1-3 /proc/loadavg)"
echo "  память процессов (МБ): $(ps -eo rss,args --sort=-rss | awk 'NR>1 && /blokum|bst|postgres|redis|clamd|nginx/ {n=$2; for(i=2;i<=NF;i++) if ($i ~ /blokum-|bst-|main.js|next-server|clamd|postgres:|redis-server|nginx/) {n=$i; break}; m[n]+=$1} END {for (k in m) printf "%s=%d ", substr(k,1,30), m[k]/1024}')"
echo "  диск: $(df -h /srv /home 2>/dev/null | awk 'NR>1{print $6": занято "$3" из "$2}' | sort -u | tr '\n' ';')"
echo "  медиа Блоккера: $(du -sh /srv/blokum/media 2>/dev/null | cut -f1), база blokum_db: $(sudo -n -u postgres psql -At -c "select pg_size_pretty(pg_database_size('blokum_db'))" 2>/dev/null || psql "$(grep '^DATABASE_URL=' "$ENV_FILE" | cut -d= -f2-)" -At -c "select pg_size_pretty(pg_database_size(current_database()))" 2>/dev/null)"
echo "== Вход на сервер по SSH (для владельца) =="
echo "  адреса сервера в домашней сети: $(hostname -I 2>/dev/null | tr ' ' '\n' | grep -E '^(192\.168|10\.|172\.(1[6-9]|2[0-9]|3[01]))\.' | tr '\n' ' ')"
echo "  sshd: $(systemctl is-active ssh 2>/dev/null || systemctl is-active sshd 2>/dev/null), порт $(ss -ltnH 2>/dev/null | awk '{print $4}' | grep -oE ':(22|[0-9]+)$' | grep -m1 -E ':22$' || echo 'не 22')"
echo "  fail2ban: $(systemctl is-active fail2ban 2>/dev/null || echo 'нет')"
echo "== Неудачные ответы API за сутки (страница аккаунта и ВК; без IP) =="
grep -E '"[A-Z]+ /api/v1/(auth/account|account/vk|vk/callback)[^"]*" [45][0-9]{2} ' /var/log/nginx/blokum-access.log 2>/dev/null | tail -n 12 | sed -E 's/^[^ ]+ /•.•.•.• /; s/\?[^ "]*//' | cut -c1-220
echo "== ВКонтакте (уведомления D-07, ADR-110) =="
echo "  api.vk.com: $(curl -s -o /dev/null -m 15 -w 'код %{http_code}, всего %{time_total} с' 'https://api.vk.com/method/utils.getServerTime?v=5.199' 2>&1 || echo 'нет соединения')"
# Только «задано / не задано»: сами значения не печатаются.
for k in VK_GROUP_TOKEN VK_GROUP_ID VK_GROUP_SCREEN_NAME VK_CALLBACK_SECRET VK_CALLBACK_CONFIRMATION; do
  echo "  $k: $(grep -q "^$k=." "$ENV_FILE" 2>/dev/null && echo 'задано' || echo 'не задано')"
done
# Отвечает ли API на подтверждение адреса так, как ждёт ВКонтакте (строка не печатается — только совпадение).
vk_gid="$(grep '^VK_GROUP_ID=' "$ENV_FILE" 2>/dev/null | cut -d= -f2-)"
vk_conf="$(grep '^VK_CALLBACK_CONFIRMATION=' "$ENV_FILE" 2>/dev/null | cut -d= -f2-)"
# Вид значений без самих значений: номер — только цифры, короткий адрес — латиница/цифры/«_»/«.», длины.
echo "  VK_GROUP_ID только цифры: $(printf '%s' "$vk_gid" | grep -qE '^[0-9]+$' && echo да || echo "нет (длина ${#vk_gid}, первый знак «$(printf '%s' "$vk_gid" | cut -c1 | tr -d '0-9')»)")"
vk_sn="$(grep '^VK_GROUP_SCREEN_NAME=' "$ENV_FILE" 2>/dev/null | cut -d= -f2-)"
echo "  VK_GROUP_SCREEN_NAME вид: $(printf '%s' "$vk_sn" | grep -qE '^[A-Za-z0-9_.]+$' && echo 'адрес' || echo "другое (длина ${#vk_sn})")"
echo "  длины: строка подтверждения ${#vk_conf}, секрет $(grep '^VK_CALLBACK_SECRET=' "$ENV_FILE" | cut -d= -f2- | tr -d '\n' | wc -c), ключ $(grep '^VK_GROUP_TOKEN=' "$ENV_FILE" | cut -d= -f2- | tr -d '\n' | wc -c)"
echo "  API перезапущен после записи .env.prod: $([ "$(stat -c %Y "$ENV_FILE")" -lt "$(date -d "$(ps -o lstart= -p "$(pm2 pid blokum-api 2>/dev/null | head -1)" 2>/dev/null)" +%s 2>/dev/null || echo 0)" ] && echo да || echo нет)"
if [ -n "$vk_gid" ] && [ -n "$vk_conf" ]; then
  vk_ans="$(curl -s -m 10 -X POST -H 'content-type: application/json' -d "{\"type\":\"confirmation\",\"group_id\":$vk_gid}" http://127.0.0.1:3100/api/v1/vk/callback 2>&1)"
  [ "$vk_ans" = "$vk_conf" ] && echo "  подтверждение адреса: API отвечает верной строкой" || echo "  подтверждение адреса: НЕ совпадает (ответ ${#vk_ans} знаков)"
fi

echo "── Процессы PM2 (только blokum-*)"
# shellcheck disable=SC2016 # JavaScript template literals, not shell expansions
pm2 jlist 2>/dev/null | node -e '
  let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
    const list = JSON.parse(s || "[]").filter((p) => p.name.startsWith("blokum-"));
    if (!list.length) console.log("нет процессов Блоккера");
    for (const p of list) console.log(`${p.name}: ${p.pm2_env.status}, перезапусков ${p.pm2_env.restart_time}, память ${Math.round(p.monit.memory / 1048576)} МБ`);
  });'

echo "── Здоровье"
echo "API:  $(curl -s --max-time 3 http://127.0.0.1:3100/api/v1/health || echo 'нет ответа')"
echo "Сайт: $(curl -s --max-time 3 http://127.0.0.1:3110/healthz || echo 'нет ответа')"
if [ -f "$ENV_FILE" ]; then
  url="$(grep -E '^REDIS_URL=' "$ENV_FILE" | cut -d= -f2-)"
  echo "Воркер (heartbeat): $(redis-cli -u "$url" --raw get bk:worker:heartbeat 2>/dev/null || echo 'нет')"
fi

echo "── Домен, nginx и сертификат Блоккера"
DOM="$(sed -n 's/^DOMAIN=//p' "$APP_ROOT/current/infra/server.env" 2>/dev/null | head -1)"; DOM="${DOM:-blokker.ru}"
echo "домен: $DOM · адрес по DNS (с сервера): $(getent ahostsv4 "$DOM" 2>/dev/null | awk '{print $1}' | sort -u | tr '\n' ' ')"
echo "www.$DOM: $(getent ahostsv4 "www.$DOM" 2>/dev/null | awk '{print $1}' | sort -u | tr '\n' ' ') · media.$DOM: $(getent ahostsv4 "media.$DOM" 2>/dev/null | awk '{print $1}' | sort -u | tr '\n' ' ')"
echo "nginx: $(systemctl is-active nginx 2>&1 | head -1) · конфиг Блоккера: $(find /etc/nginx/sites-enabled /etc/nginx/conf.d -maxdepth 1 -iname '*blokum*' -printf '%f ' 2>/dev/null)"
echo "https у себя ($DOM): $(curl -sk -o /dev/null -w '%{http_code}' --max-time 5 --resolve "$DOM:443:127.0.0.1" "https://$DOM/" 2>&1)"
echo "сертификат: $(echo | timeout 5 openssl s_client -connect 127.0.0.1:443 -servername "$DOM" 2>/dev/null | openssl x509 -noout -subject -enddate 2>/dev/null | tr '\n' ' ')"

echo "── Диск"
df -h "$HOME" /srv 2>/dev/null | awk 'NR==1 || !seen[$0]++'

echo "── Последние строки логов"
for f in "$LOGS"/blokum-api-error.log "$LOGS"/blokum-web-error.log "$LOGS"/blokum-worker-error.log; do
  [ -f "$f" ] || continue
  echo "· $(basename "$f")"
  tail -n 15 "$f" | mask
done

echo "── Медиафайлы (статусы и причины)"
if [ -f "$ENV_FILE" ]; then
  dburl="$(grep -E '^DATABASE_URL=' "$ENV_FILE" | cut -d= -f2-)"
  psql "$dburl" -Atc "select status || ': ' || count(*) from media where deleted_at is null group by status order by 1" 2>&1 | head -8 | mask
  psql "$dburl" -Atc "select to_char(created_at,'DD.MM HH24:MI') || ' ' || kind || ' ' || status || ' ' || mime || ' ' || bytes || ' ' || coalesce(left(moderation::text,120),'') from media where deleted_at is null order by created_at desc limit 5" 2>&1 | head -6 | mask
fi
for f in "$LOGS"/blokum-worker-out.log "$LOGS"/blokum-worker-error.log; do
  [ -f "$f" ] || continue
  echo "· $(basename "$f"): медиа"
  grep -aE 'media|медиа|TS-2|REJECTED|BLOCKED|sharp|ffmpeg|ClamAV' "$f" | tail -n 8 | cut -c1-230 | mask
done

echo "── ClamAV (антивирус для загруженных файлов)"
echo "freshclam: $(systemctl is-active clamav-freshclam 2>&1 | head -1) · clamd: $(systemctl is-active clamav-daemon 2>&1 | head -1)"
echo "базы: $(find /var/lib/clamav -maxdepth 1 -type f -printf '%f ' 2>&1 | head -c 200)"
tail -n 6 /var/log/clamav/freshclam.log 2>&1 | cut -c1-200 | mask
if [ -f /tmp/clam-probe.txt ] || printf 'probe' > /tmp/clam-probe.txt; then
  echo "clamscan: $(clamscan --no-summary /tmp/clam-probe.txt 2>&1 | head -3 | tr '\n' ' ' | cut -c1-300)"; rm -f /tmp/clam-probe.txt
fi

echo "── Картинки в опубликованных сборках (числа, без адресов сборок и id файлов — ревью P11.7-3, М-2)"
if [ -f "$ENV_FILE" ]; then
  dburl="$(grep -E '^DATABASE_URL=' "$ENV_FILE" | cut -d= -f2-)"
  checked=0; bad=0
  while IFS=' ' read -r pub mid; do
    [ -n "$mid" ] || continue
    checked=$((checked + 1))
    code="$(curl -s -o /dev/null -m 10 -w '%{http_code}' "http://127.0.0.1:3100/api/v1/play/$pub/media/$mid" 2>/dev/null)"
    [ "$code" = 200 ] || bad=$((bad + 1))
  done < <(psql "$dburl" -At -F' ' -c "select p.slug, m.id from projects p join project_versions v on v.id=p.published_version_id join media m on v.document::text like '%\"' || m.id || '\"%' where p.status='PUBLISHED' and p.deleted_at is null order by p.updated_at desc limit 20" 2>/dev/null)
  echo "  файлов в последних открытых сборках проверено: $checked, участнику не отдаются (в том числе в сборках с паролем — это нормально): $bad"
  echo "  сборки: $(psql "$dburl" -At -F': ' -c "select status, count(*) from projects where deleted_at is null group by 1 order by 1" 2>&1 | tr '\n' ' ')"
  echo "  медиа: $(psql "$dburl" -At -F': ' -c "select status, count(*) from media where deleted_at is null group by 1 order by 1" 2>&1 | tr '\n' ' ')"
fi
echo "── Журнал ошибок nginx за последний час (только число строк: в журнале — адреса участников)"
echo "  строк: $(awk -v since="$(date -d '-1 hour' '+%Y/%m/%d %H:%M:%S')" '$1" "$2 >= since' /var/log/nginx/blokum-error.log 2>/dev/null | wc -l)"
