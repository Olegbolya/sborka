#!/usr/bin/env bash
# ADR-185 · Приём ночной копии базы на запасном сервере владельца (95.105.7.135). Скрипт стоит в authorized_keys как
# command="…" с restrict для отдельного ключа Блоккера: этот ключ может только положить файл копии сюда или узнать,
# какие копии уже лежат. Остального на сервере (в том числе ~/bst) ключ не видит. Копии приходят уже зашифрованными
# (age, публичный ключ владельца): расшифровать их здесь нельзя.
#
# Команды (SSH_ORIGINAL_COMMAND):
#   put <имя>   файл из stdin → COPIES_DIR/<имя> (сначала во временный файл, потом переименование)
#   list        имена и размеры лежащих копий
# Имя — только blokum-ГГГГММДД-ЧЧММСС.dump.age и его .sha256 / .counts. После .sha256 копия сверяется по контрольной сумме:
# не совпала — копия удаляется, ответ «ошибка». Остаются последние KEEP копий.
# Проверенная копия (у неё уже есть .sha256) неизменна: заменить или удалить её этим ключом нельзя, даже если VPS
# взломан. Имена с датой позже завтрашней отклоняются — иначе подставные «будущие» копии вытеснили бы настоящие при
# хранении. Общий объём папки ограничен MAX_TOTAL, а на диске должно оставаться MIN_FREE — сервер общий.
#
#   COPIES_DIR   папка копий (по умолчанию ~/blokum-offsite/copies)
#   KEEP         сколько копий хранить (по умолчанию 14)
#   MAX_BYTES    предел файла копии (по умолчанию 20 ГБ); .sha256 и .counts — не больше 64 КБ
#   MAX_TOTAL    предел всей папки копий (по умолчанию 100 ГБ)
#   MIN_FREE     сколько места должно остаться на диске (по умолчанию 5 ГБ)
set -euo pipefail

COPIES_DIR="${COPIES_DIR:-$HOME/blokum-offsite/copies}"
KEEP="${KEEP:-14}"
MAX_BYTES="${MAX_BYTES:-21474836480}"
MAX_TOTAL="${MAX_TOTAL:-107374182400}"
MIN_FREE="${MIN_FREE:-5368709120}"
for v in "$KEEP" "$MAX_BYTES" "$MAX_TOTAL" "$MIN_FREE"; do
  case "$v" in '' | *[!0-9]*) echo "ошибка: KEEP, MAX_BYTES, MAX_TOTAL и MIN_FREE — целые числа" >&2; exit 2 ;; esac
done
NAME_RE='^blokum-[0-9]{8}-[0-9]{6}\.dump\.age(\.sha256|\.counts)?$'

fail() { echo "ошибка: $*" >&2; exit "${2:-1}"; }

read -r -a ARGS <<<"${SSH_ORIGINAL_COMMAND:-}"
CMD="${ARGS[0]:-}"
[ "${#ARGS[@]}" -le 2 ] || fail "лишние слова в команде" 2

mkdir -p "$COPIES_DIR"
chmod 700 "$COPIES_DIR"

case "$CMD" in
  list)
    [ "${#ARGS[@]}" -eq 1 ] || fail "list без аргументов" 2
    exec 9>"$COPIES_DIR/.receive.lock"
    flock -s 9
    for dump in "$COPIES_DIR"/blokum-*.dump.age; do
      if [ -s "$dump" ] && [ -s "$dump.counts" ] && [ -s "$dump.sha256" ]; then
        printf '%s %s\n' "${dump##*/}" "$(stat -c %s "$dump")"
      fi
    done | sort
    ;;
  put)
    NAME="${ARGS[1]:-}"
    printf '%s' "$NAME" | grep -Eq "$NAME_RE" || fail "недопустимое имя файла: $NAME" 2
    exec 9>"$COPIES_DIR/.receive.lock"
    flock 9
    COPY="${NAME%.sha256}"; COPY="${COPY%.counts}"
    if [ -e "$COPIES_DIR/$COPY.sha256" ]; then
      # Повтор после разрыва связи безопасен лишь при точном совпадении всех байтов.
      if [ ! -s "$COPIES_DIR/$NAME" ] || ! cmp -s - "$COPIES_DIR/$NAME"; then fail "копия $COPY уже проверена — заменять её нельзя"; fi
      exit 0
    fi
    if [ "$NAME" = "$COPY.sha256" ]; then
      if [ ! -s "$COPIES_DIR/$COPY" ] || [ ! -s "$COPIES_DIR/$COPY.counts" ]; then fail "сначала нужны копия $COPY и сверка строк"; fi
    fi
    STAMP_DAY="${COPY:7:8}"
    [ "$STAMP_DAY" -le "$(date -d tomorrow +%Y%m%d)" ] || fail "дата в имени $COPY позже завтрашней" 2
    LIMIT="$MAX_BYTES"
    case "$NAME" in *.sha256 | *.counts) LIMIT=65536 ;; esac
    FREE="$(df -PB1 "$COPIES_DIR" | awk 'NR==2 {print $4}')"
    [ "$FREE" -gt "$MIN_FREE" ] || fail "на диске меньше $MIN_FREE байт свободно — копия не принята"
    BLOCK="$(stat -f -c %S "$COPIES_DIR")"
    DISK_LIMIT="$(((FREE - MIN_FREE) / BLOCK * BLOCK - 1))"
    [ "$DISK_LIMIT" -gt 0 ] || fail "на диске мало свободного места — копия не принята"
    if [ "$DISK_LIMIT" -lt "$LIMIT" ]; then LIMIT="$DISK_LIMIT"; fi
    TMP="$COPIES_DIR/.$NAME.partial"
    trap 'rm -f "$TMP"' EXIT
    rm -f "$TMP"
    # Учитываем временный файл до чтения stdin, включая байт для обнаружения превышения.
    REMAINING="$((MAX_TOTAL - $(du -sb "$COPIES_DIR" | cut -f1) - 1))"
    [ "$REMAINING" -gt 0 ] || fail "папка копий заполнена"
    if [ "$REMAINING" -lt "$LIMIT" ]; then LIMIT="$REMAINING"; fi
    # Файл больше предела обрывается: head читает на байт больше, по размеру видно, что предел превышен.
    head -c "$((LIMIT + 1))" >"$TMP"
    SIZE="$(stat -c %s "$TMP")"
    [ "$SIZE" -le "$LIMIT" ] || fail "файл больше $LIMIT байт"
    [ "$SIZE" -gt 0 ] || fail "пустой файл"
    TOTAL="$(du -sb "$COPIES_DIR" | cut -f1)"
    [ "$TOTAL" -le "$MAX_TOTAL" ] || fail "папка копий больше $MAX_TOTAL байт — копия не принята"
    FREE="$(df -PB1 "$COPIES_DIR" | awk 'NR==2 {print $4}')"
    [ "$FREE" -ge "$MIN_FREE" ] || fail "после приёма на диске осталось бы меньше $MIN_FREE байт — копия не принята"
    chmod 600 "$TMP"
    case "$NAME" in
      *.sha256)
        # Публикуем маркер готовности только после проверки под той же блокировкой.
        mapfile -t SUM_LINES <"$TMP"
        LINE="${SUM_LINES[0]:-}"
        HASH="${LINE:0:64}"
        if [ "${#SUM_LINES[@]}" -ne 1 ] || ! [[ "$HASH" =~ ^[0-9a-f]{64}$ ]] || [ "$LINE" != "$HASH  $COPY" ]; then
          rm -f -- "$COPIES_DIR/$COPY" "$COPIES_DIR/$COPY.counts"
          fail "неверный файл контрольной суммы для $COPY"
        fi
        if ! (cd "$COPIES_DIR" && sha256sum --quiet -c -- ".$NAME.partial" >/dev/null 2>&1); then
          rm -f -- "$COPIES_DIR/$COPY" "$COPIES_DIR/$COPY.counts"
          fail "контрольная сумма $COPY не совпала — копия удалена"
        fi
        mv -- "$TMP" "$COPIES_DIR/$NAME"
        trap - EXIT
        echo "принято: $COPY ($(stat -c %s "$COPIES_DIR/$COPY") байт), контрольная сумма совпала"
        # Хранение: последние KEEP проверенных копий со своими файлами сверки.
        find "$COPIES_DIR" -maxdepth 1 -type f -name 'blokum-*.dump.age.sha256' -printf '%f\n' |
          while IFS= read -r marker; do
            old="${marker%.sha256}"
            if [ -s "$COPIES_DIR/$old" ] && [ -s "$COPIES_DIR/$old.counts" ]; then printf '%s\n' "$old"; fi
          done | sort -r | tail -n +"$((KEEP + 1))" |
          while IFS= read -r old; do
            rm -f -- "$COPIES_DIR/$old" "$COPIES_DIR/$old.sha256" "$COPIES_DIR/$old.counts"
            echo "удалена старая копия: $old"
          done
        ;;
      *)
        mv -- "$TMP" "$COPIES_DIR/$NAME"
        trap - EXIT
        echo "принято: $NAME"
        ;;

    esac
    ;;
  *) fail "неизвестная команда — можно только put <имя> и list" 2 ;;
esac
