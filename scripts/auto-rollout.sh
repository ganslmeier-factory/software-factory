#!/usr/bin/env bash
# Automatischer Rollout, alle 10 Minuten per systemd-Timer (deploy/software-factory-autorollout.timer).
# Neue Stände auf main sammelt es und spielt sie einmal am Tag ein, ab der Uhrzeit rolloutAt aus der Konfiguration (deutsche Zeit,
# Vorgabe 07:00). Bis dahin läuft die Factory normal weiter, <dataDir>/rollout-next.json sagt der Konsole, wann es so weit ist.
# Dann spielt es ein wie factory-rollout. Läuft gerade noch ein Job, legt es <dataDir>/rollout-pending an: Der Runner startet dann nichts Neues, und ein späterer Aufruf spielt ein, sobald alles fertig ist.
# Danach prüft es, ob der Runner wieder startet. Klappt das nicht, springt es auf den vorigen Stand zurück und
# versucht denselben Stand nicht noch einmal. Ergebnis: <dataDir>/autorollout.json, angezeigt in der Konsole unter Zugänge.
#
# Ausschalten: sudo touch /etc/software-factory/no-auto-rollout   (wieder an: Datei löschen)
# Von Hand geht es jederzeit sofort: sudo factory-rollout
set -uo pipefail
cd "$(dirname "$0")/.."

OFF="${FACTORY_AUTOROLLOUT_OFF:-/etc/software-factory/no-auto-rollout}"
STATE="${FACTORY_DATA_DIR:-/var/lib/software-factory}/autorollout.json"
PENDING="$(dirname "$STATE")/rollout-pending"
NEXT="$(dirname "$STATE")/rollout-next.json"
CONFIG="${FACTORY_CONFIG:-/etc/software-factory/config.json}"
WAIT="${FACTORY_SELFTEST_SECONDS:-120}"
SERVICE=software-factory

# Nur wer auf laufende Jobs wartet, lässt rollout-pending stehen, nur wer auf die Uhrzeit wartet, rollout-next.json
WAITING=
COLLECTING=
trap '[ -n "$WAITING" ] || rm -f "$PENDING"; [ -n "$COLLECTING" ] || rm -f "$NEXT" "$NEXT.new"' EXIT
[ -e "$OFF" ] && exit 0
# Während einer Wartung nichts einspielen, sonst startet der Dienst mitten in der Arbeit am Server neu
[ -e "$(dirname "$STATE")/maintenance.json" ] && exit 0
git fetch --quiet origin main 2>/dev/null || exit 0
OLD=$(git rev-parse HEAD)
NEW=$(git rev-parse origin/main)
[ "$OLD" = "$NEW" ] && exit 0
# Derselbe Stand ist schon einmal gescheitert: warten auf einen neuen Stand oder auf factory-rollout von Hand
BAD=$(jq -r '.bad // empty' "$STATE" 2>/dev/null || true)
[ "$NEW" = "$BAD" ] && exit 0

save() { # result message [bad]
  mkdir -p "$(dirname "$STATE")"
  jq -n --arg at "$(date -u +%FT%TZ)" --arg from "$OLD" --arg to "$NEW" --arg result "$1" --arg message "$2" --arg bad "${3:-}" \
    --arg title "$(git log -1 --format=%s "$NEW" 2>/dev/null)" \
    '{at:$at, from:$from, to:$to, title:$title, result:$result, message:$message} + (if $bad == "" then {} else {bad:$bad} end)' > "$STATE.new" \
    && mv "$STATE.new" "$STATE"
  echo "[auto-rollout] $1: $2"
}

# Von Hand eingespielte Änderungen auf dem Server nie überschreiben
if ! git diff --quiet HEAD; then save skipped "Lokale Änderungen in $(pwd), automatischer Rollout ausgesetzt"; exit 0; fi
if ! git merge-base --is-ancestor HEAD origin/main; then save skipped "main lässt sich nicht vorspulen (Server weicht ab)"; exit 0; fi

# Fällig ist ein Stand, der schon vor der letzten Einspielzeit auf main war. Was danach kommt, wartet auf die nächste.
# Die Zeitzone steht als Regel da, damit sie auch ohne tzdata stimmt; der Server selbst läuft in UTC.
berlin() { TZ='CET-1CEST,M3.5.0,M10.5.0/3' date "$@"; }
AT=$(jq -r '.rolloutAt // empty' "$CONFIG" 2>/dev/null || true)
[[ "$AT" =~ ^([01][0-9]|2[0-3]):[0-5][0-9]$ ]] || AT=07:00
# Fällt die Uhrzeit in die Stunde, die es bei der Umstellung auf Sommerzeit nicht gibt, gilt 03:00
slot() { berlin -d "$1 $AT" +%s 2>/dev/null || berlin -d "$1 03:00" +%s; }
NOW="${FACTORY_NOW:-$(date +%s)}"
TODAY=$(berlin -d "@$NOW" +%F)
LAST=$(slot "$TODAY"); COMING=$(slot "$(date -u -d "$TODAY + 1 day" +%F)")
if [ "$NOW" -lt "$LAST" ]; then COMING=$LAST; LAST=$(slot "$(date -u -d "$TODAY - 1 day" +%F)"); fi
# Nach einem gescheiterten Stand zählt nur, was danach dazukam: Auch die Korrektur wartet auf die nächste Einspielzeit
BASE="$OLD"
[ -n "$BAD" ] && git merge-base --is-ancestor "$BAD" origin/main 2>/dev/null && git merge-base --is-ancestor "$OLD" "$BAD" 2>/dev/null && BASE="$BAD"
# Zeitpunkt der Merges auf main, nicht der einzelnen Commits in den Pull Requests
MERGES=$(git log --first-parent --format=%ct "$BASE..origin/main")
if [ "$(sort -n <<< "$MERGES" | head -n 1)" -ge "$LAST" ]; then
  COLLECTING=1
  mkdir -p "$(dirname "$NEXT")"
  jq -n --arg next "$(date -u -d "@$COMING" +%FT%TZ)" --arg to "$NEW" --argjson count "$(wc -l <<< "$MERGES")" '{next:$next, to:$to, count:$count}' > "$NEXT.new" \
    && mv "$NEXT.new" "$NEXT"
  exit 0
fi

# Ab hier nichts Neues mehr starten. Eingespielt wird nur, wenn nichts läuft: weder Station (auch nicht auf einem Zuarbeiter,
# workers.json) noch Verbesserungs-Lauf noch volle Testreihe
mkdir -p "$(dirname "$PENDING")" && touch "$PENDING"
if [ -n "$(docker ps -q --filter label=software-factory=1)$(docker ps -q --filter label=sf.improve=1)$(docker ps -q --filter label=sf.suite=1)" ] || [ "$(jq '[.[].jobs | length] | add // 0' "$(dirname "$STATE")/workers.json" 2>/dev/null || echo 0)" -gt 0 ]; then WAITING=1; exit 0; fi
if ! git merge --ff-only --quiet origin/main; then save skipped "main lässt sich nicht vorspulen (Server weicht ab)"; exit 0; fi

selftest() {
  local since="$1" i
  for ((i = 0; i < WAIT / 5; i++)); do
    if systemctl is-active --quiet "$SERVICE" \
      && journalctl -u "$SERVICE" --since "$since" --no-pager -o cat 2>/dev/null | grep -q '"runner:started"'; then return 0; fi
    sleep 5
  done
  return 1
}

SINCE=$(date '+%Y-%m-%d %H:%M:%S')
if ./scripts/rollout.sh && selftest "$SINCE"; then
  save ok "Eingespielt: $(git log -1 --format=%s)"
  exit 0
fi

# Rücksprung auf den Stand davor
git reset --hard --quiet "$OLD"
SINCE=$(date '+%Y-%m-%d %H:%M:%S')
if ./scripts/rollout.sh && selftest "$SINCE"; then
  save failed "Neuer Stand startete nicht, zurück auf $(git log -1 --format=%h). Prüfen und von Hand mit factory-rollout einspielen." "$NEW"
else
  save failed "Neuer Stand und Rücksprung starteten nicht. Bitte auf dem Server prüfen: journalctl -u $SERVICE" "$NEW"
fi
exit 1
