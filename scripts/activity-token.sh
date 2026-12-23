#!/usr/bin/env bash
# Schaltet auf dem Factory-Server Meldungen von anderen Rechnern ein und zeigt das Token dafür.
# Ein vorhandenes Token bleibt. Neues Token: sudo ./scripts/activity-token.sh --neu
# Die Konsole liest die Config bei jedem Aufruf neu, ein Neustart ist nicht nötig.
set -euo pipefail
CONF="${FACTORY_CONFIG:-/etc/software-factory/config.json}"
[ -w "$CONF" ] || { echo "Kein Schreibzugriff auf $CONF, bitte mit sudo starten." >&2; exit 1; }
if [ "${1:-}" = "--neu" ] || ! jq -e '.console.activityToken // empty' "$CONF" >/dev/null; then
  TOKEN="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  TMP="$(mktemp "$CONF.XXXXXX")"
  trap 'rm -f "$TMP"' EXIT
  TOKEN="$TOKEN" jq '.console.activityToken = env.TOKEN' "$CONF" > "$TMP"
  chmod 600 "$TMP"
  mv "$TMP" "$CONF"
fi
jq -r '.console.activityToken' "$CONF"
