#!/usr/bin/env bash
# Probelauf für OpenAI-Modelle über ChatGPT Plus (Schritt 1 im Bauplan). Ändert nichts am Runner.
#   sudo ./scripts/codex-probe.sh            beim ersten Mal: Anmeldung mit Plus, danach die Prüfungen
#   sudo ./scripts/codex-probe.sh --login    Anmeldung erneuern
# Die Anmeldung liegt danach in /var/lib/software-factory/codex (nur für den Dienst lesbar).
# Jeder Prüfcontainer bekommt nur eine Kopie davon, so wie später jeder Job.
set -euo pipefail
cd "$(dirname "$0")/.."

IMAGE=software-factory-job:latest
CODEX_DIR=/var/lib/software-factory/codex
OUT=/var/lib/software-factory/codex-probe/$(date +%Y%m%d-%H%M%S)
FAMILIES="astra sol terra luna"

[ "$(id -u)" = 0 ] || { echo "Bitte mit sudo starten." >&2; exit 1; }
if ! docker run --rm --entrypoint codex "$IMAGE" --version >/dev/null 2>&1; then
  echo "Im Job-Image ist noch kein Codex. Bitte zuerst: sudo factory-rollout" >&2
  exit 1
fi
UID_JOB=$(docker run --rm --entrypoint id "$IMAGE" -u)

install -d -m 700 -o "$UID_JOB" "$CODEX_DIR"
# Zugangsdaten als Datei ablegen (nicht im Schlüsselbund), damit der Runner sie verwalten kann
if [ ! -f "$CODEX_DIR/config.toml" ]; then
  printf 'cli_auth_credentials_store = "file"\n' > "$CODEX_DIR/config.toml"
  chown "$UID_JOB" "$CODEX_DIR/config.toml"
fi

if [ ! -f "$CODEX_DIR/auth.json" ] || [ "${1:-}" = "--login" ]; then
  echo "Anmeldung mit ChatGPT Plus: Gleich erscheinen ein Link und ein Code."
  echo "Öffne den Link auf einem beliebigen Gerät, melde dich an und gib den Code ein."
  docker run --rm -it --entrypoint codex -e CODEX_HOME=/codex -v "$CODEX_DIR:/codex" "$IMAGE" login --device-auth
fi
[ -f "$CODEX_DIR/auth.json" ] || { echo "Keine Anmeldung gefunden, Abbruch." >&2; exit 1; }

mkdir -p "$OUT/home"
cp "$CODEX_DIR/config.toml" "$CODEX_DIR/auth.json" "$OUT/home/"
chown -R "$UID_JOB" "$OUT"
chmod 700 "$OUT/home"
trap 'rm -f "$OUT/home/auth.json"' EXIT

echo "Prüfe … (dauert einige Minuten, Ergebnisse unter $OUT)"
# Die Prüfungen laufen im Job-Image, so wie später ein Job
cat > "$OUT/pruefung.sh" <<'INNER'
set -u
cd /out
R=/out/bericht.txt
say() { echo "$*" | tee -a "$R"; }
say "Codex: $(codex --version 2>&1)"
say "Anmeldung: $(codex login status 2>&1 | head -n 3 | tr '\n' ' ')"

# 1. Modellkatalog des Kontos (vom Server, nicht nur der mitgelieferte)
codex debug models > katalog.json 2> katalog.err || true
if jq -e .models katalog.json >/dev/null 2>&1; then
  say "Katalog: $(jq -r '[.models[] | select(.visibility=="list") | .slug] | join(", ")' katalog.json)"
else
  say "Katalog: nicht lesbar ($(head -c 300 katalog.err))"
fi

# 2. Neueste Version je Familie (höchste Versionsnummer, sichtbar, ohne Ablösung)
: > neueste.txt
for f in $FAMILIES; do
  m=$(jq -r --arg f "$f" '[.models[] | select(.visibility=="list" and .upgrade==null) | .slug
        | select(test("^gpt-[0-9]+(\\.[0-9]+)?-" + $f + "$"))]
      | sort_by(capture("^gpt-(?<v>[0-9.]+)-").v | split(".") | map(tonumber)) | last // empty' katalog.json 2>/dev/null)
  echo "$f $m" >> neueste.txt
  say "Neueste $f: ${m:-keine gefunden}"
done

# 3. Kurzer Aufruf je Familie: antwortet das Modell mit Plus?
mkdir -p leer && cd leer
while read -r f m; do
  [ -n "$m" ] || continue
  timeout 300 codex exec --json --skip-git-repo-check --dangerously-bypass-approvals-and-sandbox -m "$m" "Antworte nur mit dem Wort ok." < /dev/null > "/out/kurz-$f.jsonl" 2> "/out/kurz-$f.err"
  code=$?
  usage=$(grep '"turn.completed"' "/out/kurz-$f.jsonl" | tail -n 1 | jq -c .usage 2>/dev/null)
  fehler=$(grep -E '"(turn.failed|error)"' "/out/kurz-$f.jsonl" | tail -n 1 | head -c 300)
  [ -n "$fehler" ] || fehler=$(tail -c 300 "/out/kurz-$f.err" | tr '\n' ' ')
  say "Aufruf $m: Exit $code, Tokens ${usage:-?}${fehler:+, Meldung: $fehler}"
done < /out/neueste.txt
cd /out

# 4. Echter kleiner Auftrag mit Sol: Datei anlegen, Befehl ausführen, Skills sehen
SOL=$(awk '$1=="sol"{print $2}' neueste.txt)
SOL=${SOL:-gpt-6.2-sol}
mkdir -p "$CODEX_HOME/skills" "$HOME/.agents/skills"
cp -r /factory/workflows/kiro/skills/. "$CODEX_HOME/skills/" 2>/dev/null
cp -r /factory/workflows/kiro/skills/. "$HOME/.agents/skills/" 2>/dev/null
mkdir -p repo && cd repo && git init -q && git config user.email probe@local && git config user.name probe
echo "# Probe" > README.md && git add . && git commit -qm init
timeout 900 codex exec --json --dangerously-bypass-approvals-and-sandbox -m "$SOL" -o /out/auftrag-antwort.txt \
  "Lege die Datei hello.txt mit dem Inhalt ok an und führe danach ls -la aus. Nenne am Ende die Namen aller Skills, die dir zur Verfügung stehen, als Liste." \
  < /dev/null > /out/auftrag.jsonl 2> /out/auftrag.err
code=$?
say "Auftrag ($SOL): Exit $code, hello.txt $( [ "$(cat hello.txt 2>/dev/null)" = ok ] && echo angelegt || echo fehlt )"
say "Ereignisarten: $(jq -r '.type + (if .item.type then "/" + .item.type else "" end)' /out/auftrag.jsonl 2>/dev/null | sort | uniq -c | awk '{printf "%s×%s ", $1, $2}')"
say "Tokens: $(grep '"turn.completed"' /out/auftrag.jsonl | tail -n 1 | jq -c .usage 2>/dev/null)"
say "Antwort: $(head -c 600 /out/auftrag-antwort.txt 2>/dev/null | tr '\n' ' ')"
INNER
chown "$UID_JOB" "$OUT/pruefung.sh"
docker run --rm --entrypoint bash -e CODEX_HOME=/out/home -e FAMILIES="$FAMILIES" -v "$OUT:/out" "$IMAGE" /out/pruefung.sh
echo
echo "Fertig. Bitte den Inhalt von $OUT/bericht.txt im Thread einfügen:"
echo "  sudo cat $OUT/bericht.txt"
