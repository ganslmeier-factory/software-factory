#!/usr/bin/env bash
# Neue Version der Factory übernehmen (z. B. nach dem Merge eines Verbesserungs-PRs) und Claude Code im Job-Image aktualisieren.
# factory-rollout holt zuerst den neuen Stand und startet dann dieses Skript.
#   ./scripts/rollout.sh            Image bauen, Dienst neu starten
#   ./scripts/rollout.sh --install  nur den Befehl factory-rollout einrichten
set -euo pipefail
cd "$(dirname "$0")/.."
FACTORY_DIR="$(pwd)"
BIN="${FACTORY_BIN_DIR:-/usr/local/bin}/factory-rollout"

# Neu anlegen statt überschreiben: Der Befehl läuft womöglich gerade
printf '#!/bin/sh\n# Neue Version der Factory übernehmen, siehe scripts/rollout.sh\nset -e\ncd "%s"\ngit pull --ff-only\nexec ./scripts/rollout.sh\n' "$FACTORY_DIR" > "$BIN.new"
chmod 755 "$BIN.new"
mv "$BIN.new" "$BIN"
[ "${1:-}" = "--install" ] && exit 0

./scripts/build-image.sh
systemctl restart software-factory
echo "Factory aktualisiert: $(git log -1 --format=%s)"
