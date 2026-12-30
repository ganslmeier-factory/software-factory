#!/usr/bin/env bash
# Verbesserungs-Lauf: wertet die bisherigen Läufe aus und schlägt Änderungen am Playbook vor.
# Erwartet: REPO (Factory-Repo), GH_TOKEN, CLAUDE_CODE_OAUTH_TOKEN (oder ANTHROPIC_API_KEY), MODEL
# Daten unter /data (nur lesend), Arbeitsordner /work.
set -euo pipefail
: "${REPO:?}"
MODEL="${MODEL:-opus}"
export PHASE=improve

factory-git-setup

rm -rf /work/repo
gh repo clone "$REPO" /work/repo -- --quiet
cd /work/repo
DEFAULT_BRANCH=$(gh repo view "$REPO" --json defaultBranchRef --jq .defaultBranchRef.name)
BRANCH="improve/$(date +%Y-%m-%d-%H%M)"
git checkout --quiet -b "$BRANCH"
export FACTORY_DEFAULT_BRANCH="$DEFAULT_BRANCH" FACTORY_METRICS=/data/metrics.jsonl

PLAYBOOK=/work/repo/playbooks/improve.md
[ -f "$PLAYBOOK" ] || PLAYBOOK=/factory/improve.md

RUNS=$(ls /data/runs 2>/dev/null | wc -l)
LINES=$(wc -l < /data/metrics.jsonl 2>/dev/null || echo 0)
echo "[improve] $LINES Läufe in den Metriken, $RUNS Zusammenfassungen, Branch $BRANCH"

# MCP-Server aus workflows/expertise.json
WORK=/work; HOME_DIR=/factory
. /factory/expertise.sh
claude_expertise

# Das Firmenhandbuch bekommt dieser Lauf nicht: Seine Vorschläge landen im Factory-Repo, das öffentlich sein kann.
LANGUAGE_NOTE=""
if [ "${FACTORY_LANGUAGE:-de}" = en ]; then
  LANGUAGE_NOTE=" Schreibe Titel und Text des Pull Requests oder Issues und die Commits auf Englisch. Vorhandene deutsche Dateien führst du auf Deutsch weiter, feste Schlüsselwörter bleiben unverändert."
fi

set +e
claude -p "Werte die bisherigen Läufe der Software Factory aus und schlage Verbesserungen vor, wie im Verbesserungs-Playbook beschrieben. Factory-Repo: $REPO (geklont unter /work/repo, Branch $BRANCH, Standard-Branch $DEFAULT_BRANCH). Daten: /data/metrics.jsonl ($LINES Läufe) und /data/runs ($RUNS Zusammenfassungen).$LANGUAGE_NOTE" \
  --append-system-prompt-file "$PLAYBOOK" "${MCP_ARGS[@]}" \
  --model "$MODEL" \
  --dangerously-skip-permissions \
  --output-format stream-json --verbose \
  > /work/claude.jsonl 2> /work/claude.err
CODE=$?
set -e
tail -n 1 /work/claude.jsonl | jq -r '"Ergebnis: " + ((.result // "-") | tostring | .[0:800])' 2>/dev/null || true
exit $CODE
