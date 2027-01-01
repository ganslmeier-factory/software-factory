#!/usr/bin/env bash
# Startet einen Factory-Job: Repo holen, Branch auschecken, Claude Code (oder Codex) mit Playbook laufen lassen.
# Erwartet: REPO, ISSUE, BRANCH, MODEL, WORKFLOW, GH_TOKEN (oder /run/gh/token), CLAUDE_CODE_OAUTH_TOKEN (oder ANTHROPIC_API_KEY)
# und /work/prompt.md (vom Runner geschrieben). MODE=merge braucht weder Agent noch Anmeldung.
# AGENT=codex: OpenAI-Modell über Codex CLI. Anmeldung liegt in $CODEX_HOME (Kopie für diesen Job) oder in CODEX_API_KEY.
set -euo pipefail

WORK="${FACTORY_WORK:-/work}"; HOME_DIR="${FACTORY_HOME:-/factory}"   # nur für Tests anders
log() { echo "[factory] $*"; }

: "${REPO:?}" "${ISSUE:?}" "${BRANCH:?}"
MODEL="${MODEL:-opus}"
MODE="${MODE:-new}"              # merge = nur den Standard-Branch hereinholen und prüfen, ohne Agent
export PHASE="${PHASE:-build}"   # spec = Anforderungen schreiben, check = prüfen, design = Architektur, build = entwickeln, accept = unabhängige Abnahme
WORKFLOW="${WORKFLOW:-kiro}"
AGENT="${AGENT:-claude}"

# Auf einem Zuarbeiter: Meldet sich der Master zu lange nicht (heartbeat, siehe runner/workers.ts), beendet sich der Job selbst.
# Der Master startet ihn danach woanders neu, zwei gleichzeitige Läufe derselben Aufgabe gibt es so nicht.
if [ -n "${FACTORY_HEARTBEAT_MINUTES:-}" ]; then
  ( while sleep "${FACTORY_HEARTBEAT_CHECK:-20}"; do
      LAST=$(stat -c %Y "$WORK/heartbeat" 2>/dev/null || echo 0)
      if [ $(($(date +%s) - LAST)) -gt $((FACTORY_HEARTBEAT_MINUTES * 60)) ]; then log "Kein Lebenszeichen des Masters, Job endet"; kill -KILL $$; fi
    done ) &
fi

# Workflow-Skills als Nutzer-Skills bereitstellen (landen nicht im Ziel-Repo)
SKILL_DIR="$HOME/.claude/skills"
[ "$AGENT" = codex ] && SKILL_DIR="${CODEX_HOME:-$HOME/.codex}/skills"
mkdir -p "$SKILL_DIR"
if [ -d "$HOME_DIR/workflows/$WORKFLOW/skills" ]; then
  cp -r "$HOME_DIR/workflows/$WORKFLOW/skills/." "$SKILL_DIR/"
fi

factory-git-setup
. "$HOME_DIR/expertise.sh"
git config --global init.defaultBranch main

cd "$WORK"
# RESUME_BUILT=1: Der vorige Lauf brach nach dem gemeldeten Bau ab. Steht der Branch noch auf diesem Commit, geht es ohne Agent
# gleich mit den Pflicht-Checks weiter (unten).
RESUMED=""
if [ "${RESUME_BUILT:-}" = 1 ] && [ "$PHASE" = build ] && [ "$MODE" != merge ]; then RESUMED=$(jq -r '.sha // empty' built.json 2>/dev/null || true); fi
[ -n "$RESUMED" ] || rm -f built.json
rm -f waiting.json queue.json
if [ ! -d repo/.git ]; then
  log "Klone $REPO"
  gh repo clone "$REPO" repo -- --quiet
fi
cd repo
# In diesem Container läuft noch kein git: Eine Sperre stammt von einem abgebrochenen Lauf
rm -f .git/index.lock
# built setzt einen sauberen Stand voraus. Was jetzt herumliegt, haben abgebrochene Checks hinterlassen
if [ -n "$RESUMED" ]; then git reset --quiet --hard && git clean -fdq; fi
# Abgebrochener Lauf mitten in einem Merge: Offene Konflikte würden das Auschecken verhindern
if [ -n "$(git diff --name-only --diff-filter=U)" ]; then git merge --abort || git reset --quiet --hard; fi
git fetch --quiet origin
DEFAULT_BRANCH=$(gh repo view "$REPO" --json defaultBranchRef --jq .defaultBranchRef.name)
if git ls-remote --exit-code --heads origin "$BRANCH" >/dev/null 2>&1; then
  git checkout --quiet -B "$BRANCH" "origin/$BRANCH"
  # Die Abnahme startet immer mit genau dem gepushten Stand, ohne Reste früherer Läufe
  if [ "$PHASE" = "accept" ]; then git reset --quiet --hard "origin/$BRANCH" && git clean -ffdxq; fi
else
  git checkout --quiet -B "$BRANCH" "origin/$DEFAULT_BRANCH"
fi

if [ -n "$RESUMED" ] && [ "$(git rev-parse HEAD)" != "$RESUMED" ]; then
  log "Der Branch steht nicht mehr auf dem gemeldeten Commit ${RESUMED:0:7}, der Agent übernimmt"
  RESUMED=""; rm -f "$WORK/built.json"
fi

export FACTORY_DEFAULT_BRANCH="$DEFAULT_BRANCH"

# Die Pflicht-Checks laufen hier, ohne dass ein Agent wartet. waiting.json sagt dem Runner, wie viel der Laufzeit das war:
# Das Zeitlimit gilt nur für die Arbeit des Agenten.
WAITED=0
verify() {
  local START; START=$(date +%s)
  log "Pflicht-Checks laufen, ohne Agent"
  jq -n --argjson s "$WAITED" --argjson since "$START" '{seconds:$s, since:$since}' > "$WORK/waiting.json"
  local RC=0
  FACTORY_VERIFY_RETRY=1 factory-verify "$WORK/repo" > "$WORK/verify.log" 2>&1 || RC=$?
  WAITED=$((WAITED + $(date +%s) - START))
  jq -n --argjson s "$WAITED" '{seconds:$s}' > "$WORK/waiting.json"
  log "Pflicht-Checks beendet mit Exit-Code $RC"
  return $RC
}
red_checks() { jq -r '[.results[]? | select(.exit != 0) | .name] | join(", ")' "$WORK/verify.json" 2>/dev/null || true; }
status() { jq -n --arg status "$1" --arg summary "$2" '{status:$status, step:"", phase:"build", summary:$summary, at:(now|todate)}' > "$WORK/status.json"; }

# Vor der Installation: Der Standard-Branch kann andere Abhängigkeiten mitbringen
if [ "$MODE" = merge ]; then
  RC=0; FILES=$(factory-merge "$DEFAULT_BRANCH" 2> "$WORK/claude.err") || RC=$?
  if [ $RC -eq 3 ]; then
    log "Konflikte brauchen einen Agenten: $FILES"
    status conflict "Konflikte in: $(echo "$FILES" | paste -sd, | sed 's/,/, /g')"
    exit 0
  fi
  [ $RC -eq 0 ] || exit $RC
fi

# Abhängigkeiten installieren (zum Entwickeln und für die Abnahme nötig)
if [ "$PHASE" != "spec" ] && [ "$PHASE" != "check" ] && [ "$PHASE" != "design" ] && [ -f .factory/setup.json ]; then
  INSTALL=$(jq -r '.install // empty' .factory/setup.json)
  if [ -n "$INSTALL" ]; then
    log "Setup: $INSTALL"
    bash -lc "$INSTALL" > "$WORK/setup.log" 2>&1 || log "Setup fehlgeschlagen (siehe $WORK/setup.log), der Agent kümmert sich"
  fi
fi

if [ "$MODE" = merge ]; then
  # Erst prüfen, dann pushen: Bleibt etwas rot, steht der Pull Request weiter auf dem abgenommenen Stand
  if verify; then
    git push --quiet origin "HEAD:refs/heads/$BRANCH"
    status merged "Standard-Branch hereingeholt, Pflicht-Checks grün."
  else
    status conflict "Nach dem Zusammenführen mit dem Standard-Branch sind rot: $(red_checks)"
  fi
  exit 0
fi

: > "$WORK/claude.jsonl"; : > "$WORK/claude.err"

# Playbook plus Rollenprofil der Phase
cat "$HOME_DIR/playbook.md" > "$WORK/system.md"
if [ -f "$HOME_DIR/rollen/$PHASE.md" ]; then { printf '\n\n---\n\n'; cat "$HOME_DIR/rollen/$PHASE.md"; } >> "$WORK/system.md"; fi
if [ "$AGENT" = codex ]; then codex_expertise; project_rules >> "$WORK/system.md"; else claude_expertise; fi

# Eine Runde des Agenten. $1 = Datei mit dem Auftrag, $2 = "weiter" setzt die Sitzung fort. Ergebnis in CODE.
run_agent() {
  set +e
  if [ "$AGENT" = codex ]; then
    log "Starte Codex ($MODEL, Phase: $PHASE, Workflow: $WORKFLOW) für $REPO#$ISSUE auf $BRANCH"
    # Codex kennt keinen eigenen Systemprompt-Schalter: Playbook, Rollenprofil und Projektregeln stehen vor dem Auftrag. Jede Runde ist eine neue Sitzung.
    { cat "$WORK/system.md"; printf '\n\n---\n\n'; cat "$WORK/prompt.md"; [ "${2:-}" = weiter ] && { printf '\n\n---\n\n'; cat "$1"; }; } > "$WORK/codex-prompt.md"
    export STARTED_MS=$(date +%s%3N)
    # Rohausgabe nach codex.jsonl, übersetzt nach claude.jsonl (Live-Schritte und Auswertung wie bei Claude Code)
    codex exec --json --dangerously-bypass-approvals-and-sandbox --skip-git-repo-check \
      --add-dir "$HOME_DIR/workflows/$WORKFLOW" -m "$MODEL" - < "$WORK/codex-prompt.md" 2> "$WORK/claude.err" \
      | tee "$WORK/codex.jsonl" | node "$HOME_DIR/codex-stream.mjs" >> "$WORK/claude.jsonl"
    CODE=${PIPESTATUS[0]}
    node "$HOME_DIR/codex-stream.mjs" --result "$WORK/codex.jsonl" "$CODE" "$WORK/claude.err" >> "$WORK/claude.jsonl"
    log "Codex beendet mit Exit-Code $CODE"
  else
    log "Starte Claude Code ($MODEL, Phase: $PHASE, Workflow: $WORKFLOW) für $REPO#$ISSUE auf $BRANCH"
    local RESUME=(); [ "${2:-}" = weiter ] && RESUME=(--continue)
    claude -p "$(cat "$1")" "${RESUME[@]}" \
      --append-system-prompt-file "$WORK/system.md" "${MCP_ARGS[@]}" \
      --add-dir "$HOME_DIR/workflows/$WORKFLOW" \
      --model "$MODEL" \
      --dangerously-skip-permissions \
      --output-format stream-json --verbose \
      >> "$WORK/claude.jsonl" 2> "$WORK/claude.err"
    CODE=$?
    log "Claude Code beendet mit Exit-Code $CODE"
  fi
  set -e
}

# Abnahme: Das Ergebnis der Checks liegt schon bereit, wenn der Prüfer anfängt. Was im Bau auf demselben Commit grün war
# (verify.json vom Runner), läuft nicht noch einmal.
if [ "$PHASE" = accept ]; then verify || true; fi

if [ -n "$RESUMED" ]; then
  log "Bau auf ${RESUMED:0:7} war schon gemeldet, es fehlen nur die Pflicht-Checks"
  jq '{status:"working", step:"verifying", phase:"build", summary, question:"", pr, unresolved:false, at:(now|todate)}' "$WORK/built.json" > "$WORK/status.json"
  CODE=0
else
  run_agent "$WORK/prompt.md"
fi

# Bau: Meldet der Agent built ohne grüne Checks (built.json), prüft die Factory. Rotes geht höchstens dreimal zurück.
ROUND=0
while [ "$PHASE" = build ] && [ "$CODE" -eq 0 ] && [ -f "$WORK/built.json" ]; do
  SUMMARY=$(jq -r .summary "$WORK/built.json"); PR=$(jq -r .pr "$WORK/built.json")
  RC=0; verify || RC=$?
  if [ $RC -eq 0 ]; then factory-report built "$SUMMARY" --pr "$PR"; break; fi
  ROUND=$((ROUND + 1))
  if [ $ROUND -gt 3 ]; then
    factory-report failed "Nach drei Runden sind die Pflicht-Checks nicht grün: $(red_checks)"
    break
  fi
  rm -f "$WORK/built.json"
  {
    echo "Die Factory hat \`factory-verify\` auf deinem gemeldeten Stand ausgeführt. Ergebnis: nicht grün (Rückgabe $ROUND von 3)."
    echo; [ $RC -eq 1 ] && cat "$WORK/verify.md" || cat "$WORK/verify.log"
    echo; echo "Rote Checks liefen schon zweimal. Vollständige Ausgaben: \`$WORK/verify-logs/<check>.log\`."
    echo "Behebe die Ursache, prüfe nur die betroffenen Tests, committe, pushe und melde wieder \`factory-report built\`. Den Volllauf startest du nicht selbst."
  } > "$WORK/fix-prompt.md"
  if [ -n "$RESUMED" ]; then
    # Die Sitzung des abgebrochenen Laufs gibt es in diesem Container nicht: neue Sitzung mit dem ganzen Auftrag
    RESUMED=""
    { cat "$WORK/prompt.md"; printf '\n\n---\n\n'; cat "$WORK/fix-prompt.md"; } > "$WORK/resume-prompt.md"
    run_agent "$WORK/resume-prompt.md"
  else
    run_agent "$WORK/fix-prompt.md" weiter
  fi
done

# Mehrere Runden: eine Ergebniszeile mit den Summen ans Ende, der Runner liest nur die letzte
node "$HOME_DIR/merge-results.mjs" < "$WORK/claude.jsonl" > "$WORK/result.tmp" && cat "$WORK/result.tmp" >> "$WORK/claude.jsonl" || true
tail -n 1 "$WORK/claude.jsonl" | jq -r '"Ergebnis: " + ((.result // "-") | tostring | .[0:500])' 2>/dev/null || true
exit $CODE
