# Wird von entrypoint.sh und improve.sh eingelesen: Fachwissen aus dem Web für den Agenten.
# Quelle ist workflows/expertise.json aus dem Factory-Repo. Nur https-Server ohne eigenen Code im Job.
EXPERTISE="$HOME_DIR/workflows/expertise.json"
MCP_ARGS=()

# Eine Zeile "name<TAB>url" je gültigem Server
mcp_servers() {
  [ -f "$EXPERTISE" ] || return 0
  jq -r '.mcp // {} | to_entries[] | select((.key | test("^[a-z0-9-]+$")) and (.value | type == "string" and test("^https://[A-Za-z0-9./_-]+$"))) | [.key, .value] | @tsv' "$EXPERTISE" 2>/dev/null || true
}

# Claude Code: --mcp-config. Ein nicht erreichbarer Server hält den Start höchstens 10 Sekunden auf.
claude_expertise() {
  local SERVERS; SERVERS=$(mcp_servers)
  [ -n "$SERVERS" ] || return 0
  jq -Rn '{mcpServers: ([inputs | split("\t") | {key: .[0], value: {type: "http", url: .[1]}}] | from_entries)}' <<<"$SERVERS" > "$WORK/mcp.json"
  MCP_ARGS=(--mcp-config "$WORK/mcp.json")
  export MCP_TIMEOUT="${MCP_TIMEOUT:-10000}"
}

# Codex: Server und Websuche in die config.toml dieses Jobs
codex_expertise() {
  local CONFIG="${CODEX_HOME:-$HOME/.codex}/config.toml" NAME URL
  mkdir -p "$(dirname "$CONFIG")"; touch "$CONFIG"
  # Einstellungen ohne Tabelle müssen in TOML vor der ersten Tabelle stehen
  if ! grep -q '^web_search' "$CONFIG"; then
    local OLD; OLD=$(cat "$CONFIG")
    printf 'web_search = "live"\n%s\n' "$OLD" > "$CONFIG"
  fi
  while IFS=$'\t' read -r NAME URL; do
    [ -n "$NAME" ] || continue
    grep -qF "[mcp_servers.$NAME]" "$CONFIG" || printf '\n[mcp_servers.%s]\nurl = "%s"\nrequired = false\n' "$NAME" "$URL" >> "$CONFIG"
  done < <(mcp_servers)
}

# Codex lädt nur AGENTS.md von selbst, Claude Code nur CLAUDE.md. Damit beide dieselben Projektregeln sehen,
# steht CLAUDE.md bei Codex im Auftrag (im Ordner des Repos aufrufen).
project_rules() {
  local F
  for F in CLAUDE.md .claude/CLAUDE.md; do
    [ -s "$F" ] || continue
    if [ -f AGENTS.md ] && cmp -s "$F" AGENTS.md; then continue; fi
    printf '\n\n---\n\n# Regeln des Projekts (%s)\n\nSie gelten in jeder Phase. Bei Widerspruch gilt das Factory-Playbook.\n\n' "$F"
    cat "$F"
  done
}
