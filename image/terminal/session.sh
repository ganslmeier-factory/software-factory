#!/usr/bin/env bash
# Läuft in der tmux-Sitzung eines Projekts: Repo holen, Claude Code starten, nach dem Beenden neu anbieten.
set -uo pipefail
REPO="$1"
DIR="/work/repos/${REPO/\//__}"
umask 077
mkdir -p /work/repos "$CLAUDE_CONFIG_DIR/skills"

# Einstieg ohne Einrichtungsfragen, die Anmeldung kommt vom Factory-Dienst. Mit /login geht auch ein eigenes Konto.
[ -f "$CLAUDE_CONFIG_DIR/.claude.json" ] || echo '{"hasCompletedOnboarding": true, "theme": "dark"}' > "$CLAUDE_CONFIG_DIR/.claude.json"
cp -r /factory/local-skills/. "$CLAUDE_CONFIG_DIR/skills/"

pause() { printf '\n%s ' "$1"; read -r _; }

gh auth setup-git
if LOGIN=$(gh api user --jq .login) && ID=$(gh api user --jq .id); then
  git config --global user.name "$LOGIN"
  git config --global user.email "$ID+$LOGIN@users.noreply.github.com"
fi
git config --global init.defaultBranch main

until [ -d "$DIR/.git" ]; do
  echo "Hole $REPO …"
  gh repo clone "$REPO" "$DIR" || pause "Das Repo ließ sich nicht holen. Enter versucht es noch einmal."
done
cd "$DIR" || exit 1
git fetch --quiet --prune origin
# Nur ein unberührter Standard-Branch wird nachgezogen, angefangene Arbeit bleibt, wie sie ist
if [ -z "$(git status --porcelain)" ] && [ "$(git branch --show-current)" = "$(git symbolic-ref --short refs/remotes/origin/HEAD | sed 's#^origin/##')" ]; then
  git merge --quiet --ff-only '@{upstream}'
fi

ARGS=(--append-system-prompt-file /factory/terminal/prompt.md)
# Nach einem Neustart des Containers geht das letzte Gespräch weiter
HISTORY="$CLAUDE_CONFIG_DIR/projects/$(printf %s "$DIR" | tr -c 'A-Za-z0-9' '-')"
if compgen -G "$HISTORY/*.jsonl" >/dev/null; then claude --continue "${ARGS[@]}"; else claude "${ARGS[@]}"; fi
while true; do
  printf '\nClaude Code ist beendet. Enter: neues Gespräch · w + Enter: letztes Gespräch fortsetzen '
  read -r answer || exit 0
  if [ "$answer" = w ]; then claude --continue "${ARGS[@]}"; else claude "${ARGS[@]}"; fi
done
