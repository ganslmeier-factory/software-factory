#!/usr/bin/env bash
# Baut das Job-Image mit der neuesten Claude-Code-Version.
# Die Version steckt als Build-Argument im Image: Gibt es eine neue, baut Docker ab diesem Schritt neu, sonst greift der Cache.
# Aufruf im Normalfall über factory-rollout oder setup.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
IMAGE=software-factory-job:latest
VERSION_RE='^[0-9]+\.[0-9]+\.[0-9]+$'

installed() { docker run --rm --entrypoint claude "$IMAGE" --version 2>/dev/null | awk '{print $1}' || true; }

BEFORE=$(installed)
WANTED=$(curl -fsSL --max-time 20 https://registry.npmjs.org/@anthropic-ai/claude-code/latest 2>/dev/null | jq -r '.version // empty' 2>/dev/null || true)
if ! [[ "$WANTED" =~ $VERSION_RE ]]; then
  # Versionsabfrage nicht möglich: bei der vorhandenen Version bleiben, das Rollout soll daran nicht scheitern
  if [[ "$BEFORE" =~ $VERSION_RE ]]; then WANTED="$BEFORE"; else WANTED=latest; fi
  echo "  Hinweis: Neueste Claude-Code-Version nicht abrufbar, nehme $WANTED" >&2
fi

if ! docker build -q --build-arg "CLAUDE_CODE_VERSION=$WANTED" -t "$IMAGE" -f image/Dockerfile . >/dev/null; then
  echo "  Job-Image konnte nicht gebaut werden (Claude Code $WANTED). Das bisherige Image bleibt in Benutzung." >&2
  exit 1
fi
# Abgelöste Job-Images ohne Namen entfernen. Images laufender Container und fremde Images bleiben.
docker image prune -f --filter label=sf.image=job >/dev/null || true

AFTER=$(installed)
if [ -n "$BEFORE" ] && [ "$BEFORE" != "$AFTER" ]; then
  echo "  ✓ Job-Image gebaut, Claude Code $BEFORE → ${AFTER:-unbekannt}"
else
  echo "  ✓ Job-Image gebaut, Claude Code ${AFTER:-unbekannt}"
fi
