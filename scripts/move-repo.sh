#!/usr/bin/env bash
# Repo auf GitHub umgezogen oder umbenannt? Zieht alles nach, was die Factory auf diesem Server unter dem alten Namen führt:
# Config, Test-Zugänge, laufende Aufgaben, Testszenarien, Merge-Auswahl und Status der Nightly-Tests.
#   sudo ./scripts/move-repo.sh alter-besitzer/repo neuer-besitzer/repo
# Erst NACH dem Umzug auf GitHub ausführen und nur, wenn für das Repo gerade nichts läuft.
set -euo pipefail
OLD="${1:?Aufruf: ./scripts/move-repo.sh alt/repo neu/repo}"; NEW="${2:?Aufruf: ./scripts/move-repo.sh alt/repo neu/repo}"
CONF="${FACTORY_CONFIG:-/etc/software-factory/config.json}"
NIGHTLY="${FACTORY_NIGHTLY_DIR:-/var/lib/factory-nightly}"
for r in "$OLD" "$NEW"; do [[ "$r" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]] || { echo "Kein Repo-Name: $r"; exit 1; }; done

FULL=$(gh api "repos/$NEW" --jq .full_name) || { echo "$NEW ist auf GitHub nicht erreichbar. Ist das Repo schon umgezogen?"; exit 1; }
[ "$FULL" = "$NEW" ] || { echo "Auf GitHub heißt das Repo $FULL. Bitte genau so angeben."; exit 1; }
# Groß- und Kleinschreibung wie in der Config, danach heißen auch die Ordner so
KEY=$(jq -r --arg r "$OLD" '.repos[] | select(ascii_downcase == ($r | ascii_downcase))' "$CONF" | head -n1)
[ -n "$KEY" ] || { echo "$OLD steht nicht in $CONF."; exit 1; }
DATA=$(jq -r '.dataDir // "/var/lib/software-factory"' "$CONF")

systemctl stop software-factory
trap 'systemctl start software-factory' EXIT
if [ -n "$(docker ps -aq --filter "label=software-factory=1" --filter "label=sf.repo=$KEY")" ]; then
  echo "Für $KEY läuft gerade ein Job oder wird noch ausgewertet. Bitte in ein paar Minuten wiederholen."; exit 1
fi
# Vorschauen startet der Runner unter dem neuen Namen neu
PREVIEWS=$(docker ps -aq --filter "label=sf.preview=1" --filter "label=sf.repo=$KEY")
[ -z "$PREVIEWS" ] || docker rm -f $PREVIEWS >/dev/null

lower() { tr '[:upper:]' '[:lower:]' <<<"$1"; }
move() { if [ -e "$1" ] && [ "$1" != "$2" ]; then [ ! -e "$2" ] || { echo "$2 gibt es schon, nichts überschrieben."; exit 1; }; mv "$1" "$2"; echo "  ✓ $2"; fi; }
json() { local tmp; tmp=$(mktemp "$1.XXXX"); jq --arg old "$KEY" --arg new "$NEW" "$2" "$1" > "$tmp"; chmod --reference="$1" "$tmp"; chown --reference="$1" "$tmp"; mv "$tmp" "$1"; echo "  ✓ $1"; }

OLDL=$(lower "$KEY"); NEWL=$(lower "$NEW")
move "$(dirname "$CONF")/repo-env/${OLDL/\//__}.env" "$(dirname "$CONF")/repo-env/${NEWL/\//__}.env"
move "$DATA/suites/${OLDL/\//_}.json" "$DATA/suites/${NEWL/\//_}.json"
move "$NIGHTLY/${OLDL/\//_}.json" "$NIGHTLY/${NEWL/\//_}.json"
for dir in "$DATA"/*/; do
  [ -L "${dir%/}" ] && continue
  for f in "$dir${KEY/\//__}__"*; do
    [ -e "$f" ] || continue
    rest="${f##*/}"; rest="${rest#"${KEY/\//__}__"}"
    [[ "$rest" =~ ^[0-9]+(\.[a-z]+)?$ ]] || continue   # nur <nr>, <nr>.json, <nr>.station
    move "$f" "$dir${NEW/\//__}__$rest"
  done
done
[ -f "$DATA/automerge.json" ] && json "$DATA/automerge.json" \
  'map(. as $k | (if startswith("!") then "!" else "" end) as $no | ltrimstr("!") | split("#") as $p | if $p[0] == ($old | ascii_downcase) then $no + ($new | ascii_downcase) + "#" + $p[1] else $k end)'
json "$CONF" 'def m: if ascii_downcase == ($old | ascii_downcase) then $new else . end;
  .repos |= map(m) | if .automation.leadRepos then .automation.leadRepos |= map(m) else . end | if .automation.mergeRepos then .automation.mergeRepos |= map(m) else . end
  | if .factoryRepo then .factoryRepo |= m else . end'
echo "Fertig: $KEY heißt jetzt $NEW."
