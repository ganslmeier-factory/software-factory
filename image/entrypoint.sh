#!/usr/bin/env bash
# Startet einen Factory-Job: Repo holen, Branch auschecken, Claude Code (oder Codex) mit Playbook laufen lassen.
# Erwartet: REPO, ISSUE, BRANCH, MODEL, WORKFLOW, GH_TOKEN (oder /run/gh/token), CLAUDE_CODE_OAUTH_TOKEN (oder ANTHROPIC_API_KEY)
# und /work/prompt.md (vom Runner geschrieben).
# AGENT=codex: OpenAI-Modell über Codex CLI. Anmeldung liegt in $CODEX_HOME (Kopie für diesen Job) oder in CODEX_API_KEY.
set -euo pipefail

log() { echo "[factory] $*"; }

: "${REPO:?}" "${ISSUE:?}" "${BRANCH:?}"
MODEL="${MODEL:-opus}"
export PHASE="${PHASE:-build}"   # spec = Anforderungen schreiben, check = prüfen, design = Architektur, build = entwickeln, accept = unabhängige Abnahme
WORKFLOW="${WORKFLOW:-kiro}"
AGENT="${AGENT:-claude}"

# Workflow-Skills als Nutzer-Skills bereitstellen (landen nicht im Ziel-Repo)
SKILL_DIR="$HOME/.claude/skills"
[ "$AGENT" = codex ] && SKILL_DIR="${CODEX_HOME:-$HOME/.codex}/skills"
mkdir -p "$SKILL_DIR"
if [ -d "/factory/workflows/$WORKFLOW/skills" ]; then
  cp -r "/factory/workflows/$WORKFLOW/skills/." "$SKILL_DIR/"
fi

factory-git-setup
git config --global init.defaultBranch main

cd /work
if [ ! -d repo/.git ]; then
  log "Klone $REPO"
  gh repo clone "$REPO" repo -- --quiet
fi
cd repo
git fetch --quiet origin
DEFAULT_BRANCH=$(gh repo view "$REPO" --json defaultBranchRef --jq .defaultBranchRef.name)
if git ls-remote --exit-code --heads origin "$BRANCH" >/dev/null 2>&1; then
  git checkout --quiet -B "$BRANCH" "origin/$BRANCH"
  # Die Abnahme startet immer mit genau dem gepushten Stand, ohne Reste früherer Läufe
  if [ "$PHASE" = "accept" ]; then git reset --quiet --hard "origin/$BRANCH" && git clean -ffdxq; fi
else
  git checkout --quiet -B "$BRANCH" "origin/$DEFAULT_BRANCH"
fi

# Abhängigkeiten installieren (zum Entwickeln und für die Abnahme nötig)
if [ "$PHASE" != "spec" ] && [ "$PHASE" != "check" ] && [ "$PHASE" != "design" ] && [ -f .factory/setup.json ]; then
  INSTALL=$(jq -r '.install // empty' .factory/setup.json)
  if [ -n "$INSTALL" ]; then
    log "Setup: $INSTALL"
    bash -lc "$INSTALL" > /work/setup.log 2>&1 || log "Setup fehlgeschlagen (siehe /work/setup.log), der Agent kümmert sich"
  fi
fi

export FACTORY_DEFAULT_BRANCH="$DEFAULT_BRANCH"
set +e
if [ "$AGENT" = codex ]; then
  log "Starte Codex ($MODEL, Phase: $PHASE, Workflow: $WORKFLOW) für $REPO#$ISSUE auf $BRANCH"
  # Codex kennt keinen eigenen Systemprompt-Schalter: Das Playbook steht vor dem Auftrag.
  { cat /factory/playbook.md; printf '\n\n---\n\n'; cat /work/prompt.md; } > /work/codex-prompt.md
  export STARTED_MS=$(date +%s%3N)
  # Rohausgabe nach codex.jsonl, übersetzt nach claude.jsonl (Live-Schritte und Auswertung wie bei Claude Code)
  codex exec --json --dangerously-bypass-approvals-and-sandbox --skip-git-repo-check \
    --add-dir "/factory/workflows/$WORKFLOW" -m "$MODEL" - < /work/codex-prompt.md 2> /work/claude.err \
    | tee /work/codex.jsonl | node /factory/codex-stream.mjs > /work/claude.jsonl
  CODE=${PIPESTATUS[0]}
  node /factory/codex-stream.mjs --result /work/codex.jsonl "$CODE" /work/claude.err >> /work/claude.jsonl
  log "Codex beendet mit Exit-Code $CODE"
else
  log "Starte Claude Code ($MODEL, Phase: $PHASE, Workflow: $WORKFLOW) für $REPO#$ISSUE auf $BRANCH"
  claude -p "$(cat /work/prompt.md)" \
    --append-system-prompt-file /factory/playbook.md \
    --add-dir "/factory/workflows/$WORKFLOW" \
    --model "$MODEL" \
    --dangerously-skip-permissions \
    --output-format stream-json --verbose \
    > /work/claude.jsonl 2> /work/claude.err
  CODE=$?
  log "Claude Code beendet mit Exit-Code $CODE"
fi
set -e
tail -n 1 /work/claude.jsonl | jq -r '"Ergebnis: " + ((.result // "-") | tostring | .[0:500])' 2>/dev/null || true
exit $CODE
