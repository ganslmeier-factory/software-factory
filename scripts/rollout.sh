#!/usr/bin/env bash
# Neue Version der Factory übernehmen (z. B. nach dem Merge eines Verbesserungs-PRs) und Claude Code im Job-Image aktualisieren.
# factory-rollout holt zuerst den neuen Stand und startet dann dieses Skript.
#   ./scripts/rollout.sh            Timer für den automatischen Rollout einrichten, Image bauen, Dienst neu starten
#   ./scripts/rollout.sh --install  nur die Befehle factory-rollout und factory-maintenance einrichten
set -euo pipefail
cd "$(dirname "$0")/.."
FACTORY_DIR="$(pwd)"
BIN="${FACTORY_BIN_DIR:-/usr/local/bin}/factory-rollout"

# Neu anlegen statt überschreiben: Der Befehl läuft womöglich gerade
printf '#!/bin/sh\n# Neue Version der Factory übernehmen, siehe scripts/rollout.sh\nset -e\ncd "%s"\ngit pull --ff-only\nexec ./scripts/rollout.sh\n' "$FACTORY_DIR" > "$BIN.new"
chmod 755 "$BIN.new"
mv "$BIN.new" "$BIN"
# Wartungsstopp von der Kommandozeile, siehe docs/maintenance.md
ln -sfn "$FACTORY_DIR/scripts/maintenance.sh" "$(dirname "$BIN")/factory-maintenance"
[ "${1:-}" = "--install" ] && exit 0

# Automatischer Rollout nach Merge (scripts/auto-rollout.sh): Timer einrichten bzw. aktuell halten
UNITS="${FACTORY_SYSTEMD_DIR:-/etc/systemd/system}"
if [ -d "$UNITS" ]; then
  for u in software-factory-autorollout.service software-factory-autorollout.timer; do
    sed "s#/opt/software-factory#$FACTORY_DIR#g" "deploy/$u" > "$UNITS/$u"
  done
  systemctl daemon-reload && systemctl enable --now --quiet software-factory-autorollout.timer \
    || echo "  Hinweis: Timer für den automatischen Rollout ließ sich nicht einschalten" >&2
fi

./scripts/build-image.sh
# Der neue Stand ist da: Nichts wartet mehr darauf, auch wenn der automatische Rollout gerade gesammelt oder angehalten hat
DATA="${FACTORY_DATA_DIR:-/var/lib/software-factory}"
rm -f "$DATA/rollout-next.json" "$DATA/rollout-pending"
systemctl restart software-factory
echo "Factory aktualisiert: $(git log -1 --format=%s)"
