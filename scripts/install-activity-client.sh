#!/usr/bin/env bash
# Richtet auf einem Rechner das Melden an die Factory-Konsole ein: Befehl factory-activity und
# Ansible-Callback. Gilt für alle Projekte. Updates: im Factory-Repo "git pull" (es sind Verknüpfungen).
#   ./scripts/install-activity-client.sh http://<server>:8088
# Das Token kommt vom Server: sudo ./scripts/activity-token.sh
set -euo pipefail
URL="${1:?Aufruf: ./scripts/install-activity-client.sh http://<server>:8088}"
SRC="$(cd "$(dirname "$0")/.." && pwd)/clients/factory_activity.py"
CONF="$HOME/.config/software-factory/activity.json"

printf 'Token (Eingabe bleibt unsichtbar): '
read -rs TOKEN; echo
[ -n "$TOKEN" ] || { echo "Kein Token eingegeben, nichts geändert." >&2; exit 1; }

mkdir -p "$(dirname "$CONF")" "$HOME/.local/bin" "$HOME/.ansible/plugins/callback"
(umask 077; TOKEN="$TOKEN" python3 -c 'import json, os, sys; print(json.dumps({"url": sys.argv[1], "token": os.environ["TOKEN"]}))' "$URL" > "$CONF.tmp")
mv "$CONF.tmp" "$CONF"
ln -sfn "$SRC" "$HOME/.local/bin/factory-activity"
ln -sfn "$SRC" "$HOME/.ansible/plugins/callback/factory_activity.py"
echo "  ✓ $CONF"
echo "  ✓ ~/.local/bin/factory-activity"
echo "  ✓ ~/.ansible/plugins/callback/factory_activity.py"
"$SRC" check
echo 'Pro Projekt fehlt nur noch .factory/activity.json mit {"project": "<Name>"}.'
