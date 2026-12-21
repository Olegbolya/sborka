#!/usr/bin/env bash
# ADR-185 · Проверка второй копии без сети: infra/backup-offsite.sh отправляет копию через «ssh», который здесь сразу
# запускает infra/offsite-receive.sh так же, как это делает command="…" в authorized_keys запасного сервера.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
pass() { echo "✓ $*"; }
die() { echo "✗ $*" >&2; exit 1; }

export BACKUP_DIR="$WORK/backups" COPIES_DIR="$WORK/offsite" OFFSITE_HOST=test.invalid
mkdir -p "$BACKUP_DIR"
cat >"$WORK/fake-ssh" <<SH
#!/usr/bin/env bash
SSH_ORIGINAL_COMMAND="\$*" COPIES_DIR="$COPIES_DIR" KEEP="\${KEEP:-14}" MAX_BYTES="\${MAX_BYTES:-21474836480}" exec bash "$ROOT/infra/offsite-receive.sh"
SH
chmod +x "$WORK/fake-ssh"
export OFFSITE_SSH="$WORK/fake-ssh"
receive() { SSH_ORIGINAL_COMMAND="$1" bash "$ROOT/infra/offsite-receive.sh"; }

make_copy() { # make_copy <метка времени>
  local n="blokum-$1.dump.age"
  head -c 50000 /dev/urandom >"$BACKUP_DIR/$n"
  printf 'users=3\nprojects=2\nproject_versions=3\nparticipant_sessions=0\nanswers=0\nmedia=1\naudit_log=1\nmoderation_actions=0\n' >"$BACKUP_DIR/$n.counts"
  (cd "$BACKUP_DIR" && sha256sum "$n" >"$n.sha256")
  touch -d "@$(( $(date +%s) - 100 + ${2:-0} ))" "$BACKUP_DIR/$n"
}

# 1. Свежая копия уходит целиком и совпадает побайтно; отметка last-ok записана.
make_copy 20261101-032001 0
make_copy 20261102-032001 10
mkdir -p "$WORK/bin"
REAL_SHA256SUM="$(command -v sha256sum)"
export REAL_SHA256SUM CHECK_ORDER_SEEN="$WORK/check-order-seen"
cat >"$WORK/bin/sha256sum" <<'SH'
#!/usr/bin/env bash
if [ "${1:-}" = --quiet ] && [ "${2:-}" = -c ]; then
  test ! -e blokum-20261102-032001.dump.age.sha256 || exit 1
  test -s .blokum-20261102-032001.dump.age.sha256.partial || exit 1
  : >"$CHECK_ORDER_SEEN"
fi
exec "$REAL_SHA256SUM" "$@"
SH
chmod +x "$WORK/bin/sha256sum"
PATH="$WORK/bin:$PATH" bash "$ROOT/infra/backup-offsite.sh" >/dev/null
test -e "$CHECK_ORDER_SEEN" || die "порядок проверки перед публикацией не подтверждён"
cmp "$BACKUP_DIR/blokum-20261102-032001.dump.age" "$COPIES_DIR/blokum-20261102-032001.dump.age" || die "копия отличается"
test -f "$COPIES_DIR/blokum-20261102-032001.dump.age.counts" || die "нет .counts"
test ! -e "$COPIES_DIR/blokum-20261101-032001.dump.age" || die "ушла не самая свежая копия"
test "$(cat "$BACKUP_DIR/offsite/last-ok")" = blokum-20261102-032001.dump.age || die "нет отметки last-ok"
test "$(receive list)" = "blokum-20261102-032001.dump.age 50000" || die "list: $(receive list)"
pass "свежая копия принята, контрольная сумма совпала, list её показывает"

bash "$ROOT/infra/backup-offsite.sh" >/dev/null || die "не принят точный повтор"
pass "повторная отправка того же комплекта безопасна"

# 2. Испорченная по дороге копия удаляется, ошибка доходит до отправителя, отметка не обновляется.
make_copy 20261103-032001 20
cat >"$WORK/bad-ssh" <<SH
#!/usr/bin/env bash
if [ "\$1 \$2" = "put blokum-20261103-032001.dump.age" ]; then { cat; printf x; } | SSH_ORIGINAL_COMMAND="\$*" COPIES_DIR="$COPIES_DIR" bash "$ROOT/infra/offsite-receive.sh"; exit; fi
SSH_ORIGINAL_COMMAND="\$*" COPIES_DIR="$COPIES_DIR" exec bash "$ROOT/infra/offsite-receive.sh"
SH
chmod +x "$WORK/bad-ssh"
if OFFSITE_SSH="$WORK/bad-ssh" bash "$ROOT/infra/backup-offsite.sh" 2>/dev/null; then die "испорченная копия принята"; fi
test ! -e "$COPIES_DIR/blokum-20261103-032001.dump.age" || die "испорченная копия осталась"
for suffix in .sha256 .counts; do
  test ! -e "$COPIES_DIR/blokum-20261103-032001.dump.age$suffix" || die "остался файл испорченной копии"
done
test ! -e "$COPIES_DIR/.blokum-20261103-032001.dump.age.sha256.partial" || die "остался временный маркер"
test "$(cat "$BACKUP_DIR/offsite/last-ok")" = blokum-20261102-032001.dump.age || die "отметка обновилась после ошибки"
pass "испорченная копия удалена, отправка завершилась ошибкой"

# 3. Ключ может только положить копию с правильным именем или узнать список.
for cmd in "put ../.ssh/authorized_keys" "put /home/deploy/bst/x" "put blokum-1.dump.age" "cat /etc/passwd" "rm -rf ~" "list x" "put a b c" ""; do
  if echo data | receive "$cmd" 2>/dev/null; then die "команда принята: «$cmd»"; fi
done
test -z "$(find "$WORK" -name authorized_keys)" || die "файл вне папки копий"
pass "чужие команды и имена файлов отклонены"

# 4. .sha256 от другой копии или без самой копии не принимается.
head -c 1000 /dev/urandom | receive "put blokum-20261108-032001.dump.age" >/dev/null
echo 'users=1' | receive "put blokum-20261108-032001.dump.age.counts" >/dev/null
(cd "$BACKUP_DIR" && sha256sum blokum-20261101-032001.dump.age) | sed 's/20261101/20261108/' | receive "put blokum-20261108-032001.dump.age.sha256" 2>/dev/null && die "чужая сумма принята"
test ! -e "$COPIES_DIR/blokum-20261108-032001.dump.age" || die "копия с чужой суммой осталась"
echo "0000000000000000000000000000000000000000000000000000000000000000  blokum-20261109-032001.dump.age" | receive "put blokum-20261109-032001.dump.age.sha256" 2>/dev/null && die "сумма без копии принята"
test ! -e "$COPIES_DIR/blokum-20261109-032001.dump.age.sha256" || die "сумма без копии осталась"
pass "контрольная сумма без копии или от другой копии отклонена"

# 4б. Проверенную копию нельзя заменить или удалить подставной суммой (защита от взломанного VPS).
GOOD="$COPIES_DIR/blokum-20261102-032001.dump.age"
SUM_BEFORE="$(sha256sum <"$GOOD")"
if echo poison | receive "put blokum-20261102-032001.dump.age" 2>/dev/null; then die "проверенная копия заменена"; fi
if echo "0000000000000000000000000000000000000000000000000000000000000000  blokum-20261102-032001.dump.age" | receive "put blokum-20261102-032001.dump.age.sha256" 2>/dev/null; then die "сумма проверенной копии заменена"; fi
if echo x | receive "put blokum-20261102-032001.dump.age.counts" 2>/dev/null; then die ".counts проверенной копии заменён"; fi
test "$(sha256sum <"$GOOD")" = "$SUM_BEFORE" || die "проверенная копия изменилась"
pass "проверенную копию нельзя заменить или удалить"

# 4в. «Будущие» имена не принимаются — они вытеснили бы настоящие копии при хранении.
if echo x | receive "put blokum-99991231-235959.dump.age" 2>/dev/null; then die "копия из будущего принята"; fi
FAR="$(date -d '+3 days' +%Y%m%d)"
if echo x | receive "put blokum-$FAR-000000.dump.age" 2>/dev/null; then die "копия на 3 дня вперёд принята"; fi
pass "имена с датой позже завтрашней отклонены"

# 5. Предел размера и пустой файл.
if head -c 2000 /dev/zero | MAX_BYTES=1000 COPIES_DIR="$COPIES_DIR" SSH_ORIGINAL_COMMAND="put blokum-20261110-032001.dump.age" bash "$ROOT/infra/offsite-receive.sh" 2>/dev/null; then die "файл больше предела принят"; fi
if receive "put blokum-20261111-032001.dump.age" </dev/null 2>/dev/null; then die "пустой файл принят"; fi
test -z "$(find "$COPIES_DIR" -name '*20261110*' -o -name '*20261111*' -o -name '.*partial')" || die "остались обрывки"
if head -c 70000 /dev/zero | receive "put blokum-20261112-032001.dump.age.counts" 2>/dev/null; then die "большой .counts принят"; fi
if head -c 2000 /dev/urandom | MAX_TOTAL=1000 COPIES_DIR="$COPIES_DIR" SSH_ORIGINAL_COMMAND="put blokum-20261113-032001.dump.age" bash "$ROOT/infra/offsite-receive.sh" 2>/dev/null; then die "папка сверх предела принята"; fi
if echo x | MIN_FREE=999999999999999 COPIES_DIR="$COPIES_DIR" SSH_ORIGINAL_COMMAND="put blokum-20261114-032001.dump.age" bash "$ROOT/infra/offsite-receive.sh" 2>/dev/null; then die "принято при нехватке места"; fi
test -z "$(find "$COPIES_DIR" -name '*2026111[0-4]*' -o -name '.*partial')" || die "остались обрывки"
pass "файл больше предела, пустой, большой .counts, переполнение папки и диска отклонены, обрывков нет"

# 6. Хранятся последние KEEP проверенных копий, незавершённая передача их не вытесняет.
echo partial | receive "put blokum-20261108-000001.dump.age" >/dev/null
for d in 04 05 06 07; do make_copy "202611$d-032001" "$((30 + 10#$d))"; KEEP=2 bash "$ROOT/infra/backup-offsite.sh" >/dev/null; done
test -f "$COPIES_DIR/blokum-20261106-032001.dump.age" || die "незавершённая передача вытеснила проверенную копию за 6 ноября"
test -f "$COPIES_DIR/blokum-20261107-032001.dump.age" || die "удалена свежая копия за 7 ноября"
test "$(find "$COPIES_DIR" -name '*.dump.age.sha256' | wc -l)" = 2 || die "лишние проверенные копии"
test "$(find "$COPIES_DIR" -name '*.counts' | wc -l)" = 2 || die "остались лишние .counts"
pass "хранятся только последние копии"

test "$(receive list | wc -l)" = 2 || die "list показывает незавершённую передачу"
make_copy 20261109-032001 80
MISSING="blokum-20261109-032001.dump.age"
printf 'users=3\n' >"$BACKUP_DIR/$MISSING.counts"
if bash "$ROOT/infra/backup-offsite.sh" >/dev/null 2>&1; then die "неполный список таблиц принят"; fi
rm "$BACKUP_DIR/$MISSING.counts"
if bash "$ROOT/infra/backup-offsite.sh" >/dev/null 2>&1; then die "отправлена копия без .counts"; fi
test ! -e "$COPIES_DIR/$MISSING" || die "отправлен неполный комплект"
receive "put $MISSING" <"$BACKUP_DIR/$MISSING" >/dev/null
if receive "put $MISSING.sha256" <"$BACKUP_DIR/$MISSING.sha256" 2>/dev/null; then die "принят комплект без .counts"; fi
test "$(receive list | wc -l)" = 2 || die "неполный комплект попал в list"
pass "без .counts комплект не отправляется и не засчитывается"

if BACKUP_DIR="$WORK/no-key" OFFSITE_KEY="$WORK/absent" OFFSITE_SSH="" bash "$ROOT/infra/backup-offsite.sh" 2>/dev/null; then die "отправка без ключа"; fi
test -d "$WORK/no-key/offsite" || die "мониторинг не увидит, что отправка настроена"
pass "при отсутствии ключа видна настройка резервного сервера"

# 7. Без копий отправлять нечего.
if BACKUP_DIR="$WORK/empty" bash "$ROOT/infra/backup-offsite.sh" 2>/dev/null; then die "пустая папка — успех"; fi
pass "без копий отправка завершается ошибкой"
# 8. Старая ночная отправка не должна перезаписать отметку новой ручной.
make_copy 20261115-032001 90
export SEND_PAUSED="$WORK/send-paused" SEND_RELEASE="$WORK/send-release" REAL_OFFSITE_SSH="$OFFSITE_SSH"
cat >"$WORK/slow-ssh" <<'SH'
#!/usr/bin/env bash
if [ "$2" = blokum-20261115-032001.dump.age.sha256 ]; then
  : >"$SEND_PAUSED"
  for ((i = 0; i < 200; i++)); do
    if [ -e "$SEND_RELEASE" ]; then exec "$REAL_OFFSITE_SSH" "$@"; fi
    sleep 0.05
  done
  exit 1
fi
exec "$REAL_OFFSITE_SSH" "$@"
SH
chmod +x "$WORK/slow-ssh"
OFFSITE_SSH="$WORK/slow-ssh" bash "$ROOT/infra/backup-offsite.sh" >/dev/null &
old_send=$!
for ((i = 0; i < 200; i++)); do
  [ ! -e "$SEND_PAUSED" ] || break
  sleep 0.05
done
test -e "$SEND_PAUSED" || die "первая отправка не дошла до контрольной суммы"
make_copy 20261116-032001 95
if flock -n "$BACKUP_DIR/offsite/.send.lock" true; then
  # Без блокировки сначала заведомо заканчивает новая отправка.
  bash "$ROOT/infra/backup-offsite.sh" >/dev/null
  : >"$SEND_RELEASE"
else
  bash "$ROOT/infra/backup-offsite.sh" >/dev/null &
  new_send=$!
  : >"$SEND_RELEASE"
  wait "$new_send" || die "новая отправка завершилась ошибкой"
fi
wait "$old_send" || die "старая отправка завершилась ошибкой"
test "$(cat "$BACKUP_DIR/offsite/last-ok")" = blokum-20261116-032001.dump.age || die "старая отправка перезаписала новую отметку"
pass "параллельные отправки оставляют отметку о свежей копии"
# 9. У ожидания другой отправки и зависшей передачи разные причины и коды.
make_copy 20261117-032001 96
receipt_before="$(cat "$BACKUP_DIR/offsite/last-ok")"
busy_rc=0
(
  flock -x 8
  OFFSITE_LOCK_WAIT_SECONDS=1 timeout 5s bash "$ROOT/infra/backup-offsite.sh"
) 8>"$BACKUP_DIR/offsite/.send.lock" >"$WORK/busy.log" 2>&1 || busy_rc=$?
test "$busy_rc" -eq 75 || die "занятая блокировка: код $busy_rc, ожидался 75"
grep -q 'Другая отправка' "$WORK/busy.log" || die "нет причины ожидания блокировки"
test "$(cat "$BACKUP_DIR/offsite/last-ok")" = "$receipt_before" || die "ожидание изменило отметку"

cat >"$WORK/stuck-ssh" <<'SH'
#!/usr/bin/env bash
if [ "$2" = blokum-20261117-032001.dump.age.sha256 ]; then
  : >"$TRANSFER_STUCK"
  exec sleep 30
fi
exec "$REAL_OFFSITE_SSH" "$@"
SH
chmod +x "$WORK/stuck-ssh"
timeout_rc=0
TRANSFER_STUCK="$WORK/stuck" OFFSITE_SEND_TIMEOUT_SECONDS=3 OFFSITE_SSH="$WORK/stuck-ssh" \
  timeout 12s bash "$ROOT/infra/backup-offsite.sh" >"$WORK/stuck.log" 2>&1 || timeout_rc=$?
test -e "$WORK/stuck" || die "передача не дошла до контрольной суммы"
test "$timeout_rc" -eq 124 || die "зависшая передача не завершилась по своему лимиту: $timeout_rc"
grep -q 'превысила лимит времени' "$WORK/stuck.log" || die "нет причины остановки передачи"
test "$(cat "$BACKUP_DIR/offsite/last-ok")" = "$receipt_before" || die "зависшая передача изменила отметку"
make_copy 20261118-032001 97
OFFSITE_LOCK_WAIT_SECONDS=1 bash "$ROOT/infra/backup-offsite.sh" >/dev/null || die "не удалось повторить после таймаута"
test "$(cat "$BACKUP_DIR/offsite/last-ok")" = blokum-20261118-032001.dump.age || die "повтор не выбрал новый полный дамп"
pass "ожидание и зависшая отправка ограничены, повтор выбирает свежий дамп"
echo "Вторая копия: все проверки пройдены"
