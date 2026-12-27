#!/usr/bin/env bash
# Automatischer Rollout, alle 10 Minuten per systemd-Timer (deploy/software-factory-autorollout.timer).
# Gibt es auf main einen neuen Stand, spielt dieses Skript ihn ein wie factory-rollout. Läuft gerade noch ein Job, legt es
# <dataDir>/rollout-pending an: Der Runner startet dann nichts Neues, und ein späterer Aufruf spielt ein, sobald alles fertig ist.
# Danach prüft es, ob der Runner wieder startet. Klappt das nicht, springt es auf den vorigen Stand zurück und
# versucht denselben Stand nicht noch einmal. Ergebnis: <dataDir>/autorollout.json, angezeigt in der Konsole unter Zugänge.
#
# Ausschalten: sudo touch /etc/software-factory/no-auto-rollout   (wieder an: Datei löschen)
# Von Hand bleibt sudo factory-rollout wie bisher.
set -uo pipefail
cd "$(dirname "$0")/.."

OFF="${FACTORY_AUTOROLLOUT_OFF:-/etc/software-factory/no-auto-rollout}"
STATE="${FACTORY_DATA_DIR:-/var/lib/software-factory}/autorollout.json"
PENDING="$(dirname "$STATE")/rollout-pending"
WAIT="${FACTORY_SELFTEST_SECONDS:-120}"
SERVICE=software-factory

# Nur wer auf laufende Jobs wartet, lässt die Datei stehen
WAITING=
trap '[ -n "$WAITING" ] || rm -f "$PENDING"' EXIT
[ -e "$OFF" ] && exit 0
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
# Ab hier nichts Neues mehr starten. Eingespielt wird nur, wenn nichts läuft: weder Station noch Verbesserungs-Lauf noch volle Testreihe
mkdir -p "$(dirname "$PENDING")" && touch "$PENDING"
if [ -n "$(docker ps -q --filter label=software-factory=1)$(docker ps -q --filter label=sf.improve=1)$(docker ps -q --filter label=sf.suite=1)" ]; then WAITING=1; exit 0; fi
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
