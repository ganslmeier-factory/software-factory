#!/usr/bin/env bash
# Wartungsstopp der Factory auf dem Server schalten, siehe docs/maintenance.md. Eingerichtet als Befehl factory-maintenance.
#   sudo factory-maintenance on <Name> "<Grund>"   nichts Neues starten, Laufendes wird fertig
#   sudo factory-maintenance status                Exit-Code 0 = Server frei, 2 = läuft noch etwas, 3 = kein Wartungsstopp
#   sudo factory-maintenance off                   Factory arbeitet weiter
set -euo pipefail
DATA="${FACTORY_DATA_DIR:-/var/lib/software-factory}"
FILE="$DATA/maintenance.json"
STATE="$DATA/maintenance-state.json"

usage() { sed -n '3,5s/^# *//p' "$0" >&2; exit 64; }
note() { if command -v logger >/dev/null; then logger -t factory-maintenance "$1" || true; fi; }

case "${1:-}" in
  on)
    [ $# -eq 3 ] && [ -n "${2// /}" ] && [ -n "${3// /}" ] || usage
    if [ -e "$FILE" ]; then
      echo "Es gilt schon ein Wartungsstopp: $(jq -r '"\(.by): \(.reason), seit \(.since)"' "$FILE" 2>/dev/null || echo "Datei unlesbar, $FILE")" >&2
      exit 1
    fi
    jq -cn --arg since "$(date -u +%FT%T.%3NZ)" --arg by "$2" --arg reason "$3" '{since:$since, by:$by, reason:$reason}' > "$FILE.cli"
    mv "$FILE.cli" "$FILE"
    note "on, $2: $3"
    echo "Wartungsstopp gesetzt. Laufendes wird noch fertig. Ob der Server frei ist, sagt: factory-maintenance status"
    ;;
  status)
    [ -e "$FILE" ] || { echo "Kein Wartungsstopp, die Factory arbeitet."; exit 3; }
    since=$(jq -r '.since // ""' "$FILE" 2>/dev/null || true)
    if [ "$(jq -r --arg s "$since" '.since == $s and .ready' "$STATE" 2>/dev/null || true)" = true ]; then
      echo "Server frei: Es läuft nichts mehr, und es startet nichts Neues."
      exit 0
    fi
    echo "Noch nicht frei. Läuft noch: $(jq -r --arg s "$since" 'if .since == $s then (.running | join(", ")) + " (Stand \(.at))" else "wird gerade geprüft" end' "$STATE" 2>/dev/null || echo "wird gerade geprüft")"
    systemctl is-active --quiet software-factory || echo "Achtung: Der Dienst software-factory läuft nicht, der Stand ändert sich so nicht." >&2
    exit 2
    ;;
  off)
    [ -e "$FILE" ] || { echo "Es galt kein Wartungsstopp."; exit 0; }
    rm -f "$FILE"
    note "off"
    echo "Wartungsstopp aufgehoben, die Factory arbeitet beim nächsten Durchlauf weiter."
    ;;
  *) usage ;;
esac
