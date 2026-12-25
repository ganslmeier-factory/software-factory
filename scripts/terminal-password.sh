#!/usr/bin/env bash
# Schaltet auf dem Factory-Server das Claude-Terminal der Konsole ein und zeigt das Passwort dafür.
# Ein vorhandenes Passwort bleibt. Neues Passwort: sudo ./scripts/terminal-password.sh --neu
# Abschalten: sudo ./scripts/terminal-password.sh --aus
# Die Konsole liest die Config bei jedem Aufruf neu, ein Neustart ist nicht nötig.
set -euo pipefail
CONF="${FACTORY_CONFIG:-/etc/software-factory/config.json}"
[ -w "$CONF" ] || { echo "Kein Schreibzugriff auf $CONF, bitte mit sudo starten." >&2; exit 1; }
write() {
  TMP="$(mktemp "$CONF.XXXXXX")"
  trap 'rm -f "$TMP"' EXIT
  jq "$1" "$CONF" > "$TMP"
  chmod 600 "$TMP"
  mv "$TMP" "$CONF"
}
if [ "${1:-}" = "--aus" ]; then
  write 'del(.console.terminalPassword)'
  docker rm -f sf-terminal >/dev/null 2>&1 || true
  echo "Claude-Terminal ist aus."
  exit 0
fi
if [ "${1:-}" = "--neu" ] || ! jq -e '.console.terminalPassword // empty' "$CONF" >/dev/null; then
  PW="$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  export PW
  write '.console.terminalPassword = env.PW'
fi
jq -r '.console.terminalPassword' "$CONF"
