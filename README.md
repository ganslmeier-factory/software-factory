# Software Factory

Eine Software Factory mit Claude Code, die rund um die Uhr auf deinem eigenen Server läuft.

> 🖥️ **Server:** Die Factory läuft auf einem Linux-VPS. Getestet ist sie auf dem **Hostinger KVM 2** (2 CPU-Kerne, 8 GB RAM) mit der Vorlage „Ubuntu 24.04 mit Claude Code“.
> Server holen: **[hostinger.com/alexclaude](https://hostinger.com/alexclaude)**. Mit dem Code **`ALEXCLAUDE`** sparst du zusätzlich 10 %.
> Einrichtung Schritt für Schritt: **[docs/hostinger-vps-setup.md](docs/hostinger-vps-setup.md)**
>
> _Affiliate-Link: Wenn du darüber kaufst, bekomme ich eine Provision. Für dich ändert sich am Preis nichts, mit dem Code wird es günstiger._

**Du entscheidest, was gebaut wird. Die Factory baut es.**

1. Du schreibst lokal mit Claude Code die Anforderungen (`/kiro-spec`, EARS-Format nach [Kiro](https://kiro.dev/docs/specs/)), prüfst sie und pushst sie.
2. Du übergibst sie mit `/to-factory` an die Factory. Das legt ein GitHub Issue mit Label `factory` an, das auf die Spec zeigt.
3. Ein Agent auf deinem Server prüft die Spec und schreibt Testszenarien. Ein zweiter Agent schreibt Design und Aufgabenplan, ein dritter arbeitet die Aufgaben ab und testet, mit Pull Request mit Belegen (Checks, Screenshots, getroffene Annahmen). Ein unabhängiger Agent nimmt das Ergebnis mit den Testszenarien ab, die der Entwickler nie gesehen hat. Ist etwas unklar, fragt die Factory im Issue nach und macht weiter, sobald du antwortest.
4. Du prüfst den Pull Request und mergst. **Gemergt wird von dir**, außer du schaltest *Automerge* ein (siehe unten).

Bugs gehen auch ohne Spec: Issue mit Label `factory` anlegen und beschreiben, was falsch ist und was du erwartest.

**Status auf dem Board:** Neu → In Prüfung → Rückfrage / Abgelehnt → Freigegeben → Design → (Design-Review) → Design fertig → In Arbeit (Umsetzung · Tests) → Abnahme → Review → Fertig, bei technischen Fehlern Fehlgeschlagen. Prüfung, Entwicklung und Abnahme sind getrennte Läufe in eigenen Containern: Neue Issues werden sofort geprüft, entwickelt wird, sobald ein Platz frei ist.

> 🚧 Erste Version, in aktiver Entwicklung.

## So funktioniert es

```
GitHub Issue (Label "factory")
        │
        ▼
Runner auf deinem Server ── prüft jede Minute die Issues
        │
        ▼
Eigener Docker-Container pro Issue
  └─ Claude Code + Playbook + Workflow-Skills
       Triage → Analyse → Umsetzung → Prüfung → Pull Request
        │
        ├─ unklar?  → Frage als Kommentar im Issue, wartet auf dich
        └─ fertig?  → Pull Request mit Checks + Screenshots
                          │
                          ▼
                    Du reviewst und mergst
```

- **Runner** (`runner/`): kleiner Dienst auf dem Server. Holt Issues, startet Container, setzt Labels und Board-Status. Schreibt selbst keinen Code.
- **Job-Image** (`image/`): Claude Code, GitHub CLI, git, Node und Chromium (für Tests und Screenshots).
- **Playbook** (`playbooks/factory.md`): die festen Regeln für jeden Lauf. Stages melden, bei Unklarheit fragen statt raten, Pflicht-Checks, nie selbst mergen.
- **Workflow** (`workflows/kiro/`): Spec-Driven nach dem Muster von Kiro. Pro Feature `.DTG-Factory/specs/<feature>/` mit `requirements.md` (Mensch), `design.md` und `tasks.md` (Factory); projektweiter Kontext in `.DTG-Factory/steering/`. Projekte, die schon `.kiro/` haben, behalten diesen Ordner. Siehe [workflow.md](workflows/kiro/workflow.md).
- **Rollenprofile** (`playbooks/rollen/`): Expertise, Prüfpunkte und typische Fehler je Phase. Der Job hängt das Profil seiner Phase an das Playbook, bei Claude und OpenAI-Modellen gleich.
- **Stack-Packs** (`workflows/kiro/stacks/`): Regeln für einen bestimmten Stack (`nextjs`, `supabase`, `python`, `ansible`, `asterisk`). Es gelten die in `.DTG-Factory/steering/tech.md` genannten und die, deren Stack die Aufgabe berührt.
- **Fachwissen aus dem Web** (`workflows/expertise.json`): Jede Phase darf im Web, über MCP und in Skills geprüfter Herausgeber nachlesen. Siehe [docs/fachwissen.md](docs/fachwissen.md).
- **Lokale Skills** (`local-skills/`): `kiro-init` (Steering-Dateien und Grundgerüst), `kiro-spec` (Anforderungen im Interview), `to-factory` (an die Factory übergeben), optional `kiro-from` (Spec aus einer bestehenden Website oder App, mit [Craft Anything](https://github.com/storytold/craft-anything) falls installiert, nur Clean-Room-Erfassung, kein Nachbau). Einmal pro Rechner installieren: `./scripts/install-local-skills.sh`.
- **Projekt-Vorlage**: [factory-template](https://github.com/AlexPEClub/factory-template), stack-unabhängig. Neues Projekt: `./scripts/new-project.sh mein-projekt`.

## Voraussetzungen

- Ein Linux-Server mit Ubuntu 24.04, mindestens 2 vCPU und 8 GB RAM
- Ein Claude-Abo (Pro, Max, Team oder Enterprise) **oder** ein Anthropic-API-Key
- Ein GitHub-Account

## Schnellstart

```bash
git clone https://github.com/AlexPEClub/software-factory.git /opt/software-factory
cd /opt/software-factory
./setup.sh
```

Danach:
1. **Claude-Login:** auf deinem Rechner `claude setup-token` ausführen und den Token als `CLAUDE_CODE_OAUTH_TOKEN=...` in `/etc/software-factory/secrets.env` eintragen
2. **GitHub-Login** auf dem Server: `gh auth login -s project`
3. **Factory starten:** `systemctl restart software-factory`
4. **Auf deinem Rechner:** `./scripts/install-local-skills.sh`, dann `FACTORY_SERVER=root@DEINE-IP ./scripts/new-project.sh mein-projekt`. Legt das Repo aus der Vorlage an und bindet es samt Labels und Kanban-Board an die Factory an. Ein bestehendes Repo bindest du stattdessen auf dem Server mit `./scripts/add-repo.sh dein-name/dein-repo` an.
5. Im Projekt: `/kiro-init` (einmalig) → pro Feature `/kiro-spec` → `/to-factory`

Die ausführliche Schritt-für-Schritt-Anleitung (inkl. Server bei Hostinger): [docs/hostinger-vps-setup.md](docs/hostinger-vps-setup.md).

## Messen und verbessern

Jeder Lauf wird mit Dauer, Schritten, Tokens und Ergebnis in `/var/lib/software-factory/metrics.jsonl` festgehalten.

**Fortschritt in der Konsole.** „Läuft gerade“ zeigt je Issue Prozent, Restzeit und einen Balken über Prüfung → Design → Umsetzung → Abnahme. Die Abschnitte sind so breit wie die übliche Dauer der Phase (Median der letzten 30 Läufe aus `metrics.jsonl`). In der Umsetzung zählen die abgehakten Aufgaben der `tasks.md`, die der Agent bearbeitet (aufklappbar unter „Aufgaben“); in den anderen Phasen die Laufzeit im Vergleich zur üblichen Dauer, höchstens 90 %. Eine Restzeit in Minuten gibt es erst ab 5 beendeten Läufen der Phase oder sobald eine Aufgabe abgehakt ist. Läuft eine Phase 1,5-mal so lang wie üblich, steht dort „länger als üblich“.

**Kennzahlen in der Konsole.** Die Karte „Leistung · 30 Tage“ zeigt je gemergter Aufgabe: Durchlaufzeit vom ersten Lauf bis zum Merge (Median), wie oft die Abnahme beim ersten Mal besteht, Rückfragen und Kosten-Gegenwert. Der Merge-Zeitpunkt steht als Zeile mit Phase `done` in `metrics.jsonl`; erfasst wird er ab dieser Version.

**Kernzahlen je Woche.** Die Karte zeigt diese Trends: Anteil der beim ersten Mal bestandenen Abnahmen, Fehler nach der Abnahme, Eingriffe des Menschen und Kosten je gemergter Aufgabe, Durchlaufzeit als Median und für die langsamsten 10 %. Gelbe Dreiecke markieren, wann ein Update der Factory eingespielt wurde (aus `.git/logs/HEAD` auf dem Server, ohne zurückgenommene Stände). Merges, Fehler und Eingriffe liest der Runner stündlich aus GitHub, auch rückwirkend (`runner/signals.ts`); gespeichert werden nur Nummern, Zeitpunkte und Art. Als Fehler zählen Issues mit Label `bug` oder Titel „Bug“, Fehler der vollen Testreihe und Nacharbeiten. Wie genau gezählt wird und was fehlt, steht in der Karte unter „So wird gezählt“.

Als sechste Kernzahl steht dort der Stromverbrauch in kWh, sobald Home Assistant den Zählerstand eines Energiemessers meldet ([docs/energie.md](docs/energie.md)). Er gilt für alles, was am Messer hängt, nicht nur für die Factory.

**Verlauf in der Konsole.** Darunter zeigt die Karte „Verlauf“ je Tag oder je Woche: Läufe und davon fehlgeschlagene, erste Abnahmen und davon bestandene, gemergte Aufgaben, Durchlaufzeit, Dauer der Umsetzung, Kosten-Gegenwert und Stromverbrauch. Der Verlauf reicht so weit zurück wie `metrics.jsonl`, Merges kommen ergänzend aus GitHub. Bei Zeiten ist jeder Punkt eine Aufgabe bzw. ein Lauf, einen Median gibt es erst ab drei Werten. „Erste Abnahme“ zählt hier alle Aufgaben am Tag ihrer ersten Abnahme, die Karte „Leistung“ nur gemergte. Tage und Wochen gelten nach Berliner Zeit.

Auswertung auf dem Server:

```bash
factory-stats            # alles
factory-stats --tage 7   # letzte Woche
```

Weil jede Aufgabe denselben Ablauf durchläuft, siehst du so, ob eine Änderung am Playbook, an den Skills oder am Modell etwas bringt: Laufzeit pro Aufgabe, Anteil Rückfragen, wie oft die Abnahme beim ersten Mal besteht.

## Das Ziel-Repo

Die Factory liest `.factory/setup.json` im Ziel-Repo:

```json
{
  "install": "npm ci",
  "dev": "npm run dev -- -p $PORT",
  "checks": {
    "lint": "npm run lint",
    "typecheck": "npx tsc --noEmit",
    "test": "npm test",
    "build": "npm run build"
  }
}
```

`/kiro-init` legt sie passend zum Stack an. Braucht dein Stack eine andere Laufzeit als Node oder Python, ergänzt `/kiro-init` eine `.factory/Dockerfile`, die auf dem Factory-Image aufbaut.

### Zugang zu Testsystemen

Braucht ein Repo beim Entwickeln ein Testsystem, etwa eine Test-API im Heimnetz, legst du die Zugangsdaten auf dem Server ab, nie im Repo:

```bash
sudo install -d -m 700 /etc/software-factory/repo-env
sudo install -m 600 /dev/null /etc/software-factory/repo-env/besitzer__repo.env   # klein geschrieben, zwei Unterstriche
sudo nano /etc/software-factory/repo-env/besitzer__repo.env                       # NAME=wert je Zeile, ohne Anführungszeichen
```

Der Runner gibt die Werte als Umgebungsvariablen an Design, Bau und Abnahme genau dieses Repos weiter, ab dem nächsten Lauf und ohne Neustart. Der Agent kann sie lesen. Trage deshalb nur Zugänge zu Testsystemen ohne echte Daten ein, nie Produktivzugänge oder ein Vault-Passwort.

## Claude-Abo: was ist erlaubt?

Die Factory startet die **unveränderte, offizielle Claude Code CLI** auf deinem eigenen Server. Angemeldet wird mit deinem eigenen Abo über `claude setup-token`, den Weg, den Anthropic für Skripte und CI dokumentiert ([Authentication](https://code.claude.com/docs/en/authentication)). Das Repo speichert oder teilt keine fremden Logins.

- Abo-Limits gelten für die Factory und deine normale Claude-Nutzung zusammen. Starte mit `maxParallel: 1–2`.
- Für Teams oder wenn du die Factory als Dienst für andere betreibst: `ANTHROPIC_API_KEY` verwenden ([Legal and Compliance](https://code.claude.com/docs/en/legal-and-compliance)).
- Stand: November 2026. Anthropic kann die Regeln ändern, prüf die verlinkte Doku.

## Sicherheit und Grenzen (Version 0.1)

- Jeder Lauf hat einen eigenen Container mit Speicher- und Prozesslimit. Standard: zwei Agent-Läufe gleichzeitig (`maxParallel: 2`), passend zu 8 GB RAM. Pflicht-Checks und volle Testreihe laufen dabei immer nur in einem Job, die anderen warten auf die Testsperre.
- Antworten und Änderungswünsche nimmt die Factory nur von dir an (plus `allowedUsers`). Fremde Kommentare sieht der Agent nicht.
- Ein Bau zählt nur, wenn `factory-verify` auf genau dem gepushten Commit grün ist und die Spec unverändert bleibt. Die Checks laufen im Container, nachdem der Agent sich beendet hat, und in der Abnahme, bevor er startet. Was im Bau auf genau demselben Commit mit demselben Befehl grün war, übernimmt die Abnahme, statt es zu wiederholen; nach jedem neuen Commit läuft alles neu. Rotes geht im Bau höchstens dreimal an den Agenten zurück. Ein roter Check läuft einmal von selbst erneut, bei pytest nur mit den roten Tests; besteht er dann, steht das im Ergebnis, mit den Namen der Tests. Das Zeitlimit zählt nur die Arbeit des Agenten, mit den Checks zusammen ist nach dem Dreifachen Schluss (ohne das Warten auf die Testsperre). Besteht die Abnahme nach zwei Runden nicht, landet der PR mit „Abnahme nicht bestanden“ bei dir, nie als bestanden.
- Bricht ein Lauf ohne Ergebnis ab (Exit-Code ungleich 0 oder Container nie gestartet, etwa nach einem Neustart von Docker), startet die Factory ihn einmal von selbst neu. Beim zweiten Mal entscheidet der Mensch, die Meldung nennt den Exit-Code. Hatte der Agent `built` schon gemeldet und steht der Branch noch auf diesem Commit, holt der Neustart nur die fehlenden Pflicht-Checks nach. Meldet sich der Agent selbst nicht (Exit-Code 0) oder endet er mit einem Fehler, gilt das nicht als Abbruch. Ging der Server während des Laufs aus oder startete neu, zählt das bis zu dreimal je Station nicht als Versuch (`host-lost` in `metrics.jsonl`).
- Geht ein Zuarbeiter während eines Laufs aus, startet der Lauf nach 15 Minuten woanders neu, ohne einen Versuch zu verbrauchen ([docs/zuarbeiter.md](docs/zuarbeiter.md)).
- Vorschauen laufen ohne Zugangsdaten, mit Passwort und mit Domain über HTTPS.
- Jede Station beginnt mit einem leeren Arbeitsordner und holt das Repo frisch von GitHub. Nur wer nach einer Antwort oder einem Fehler an der eigenen Arbeit weitermacht, behält ihn; die Abnahme nie.
- Die Agents arbeiten mit deinem GitHub-Login. Als GitHub App bekommt die Factory einen eigenen Namen und jede Station nur ihre Rechte: [docs/github-app.md](docs/github-app.md).
- Getestet: Ubuntu 24.04 auf Hostinger KVM 2, Next.js-Projekte. Weitere Stacks sind vorgesehen, aber noch nicht erprobt.

Tests für Runner und Konsole: `node --test runner/*.test.ts scripts/*.test.ts` (Node 22.6+, ohne GitHub und Docker).

## Erweiterungen in diesem Fork (ganslmeier-factory)

**Spec-Driven nach Kiro.** Anforderungen in EARS (`WENN … DANN SOLL …`), nummeriert 1.1, 1.2 …; Design und Aufgabenplan schreibt die Factory; die Umsetzung hakt `tasks.md` Aufgabe für Aufgabe ab, sodass der Fortschritt in der Datei sichtbar ist. Der Runner lehnt einen Bau ab, der `requirements.md` oder `.DTG-Factory/steering/` ändert.

**Design als eigener Lauf.** Nach der Freigabe schreibt ein eigener Container `design.md` und `tasks.md`, committet und endet. Die Umsetzung läuft danach in einem neuen Container und darf `design.md` nicht ändern.

**Design-Freigabe.** Steht in `requirements.md` `Design-Freigabe: ja`, hält die Factory nach dem Design im Status *Design-Review*. Das Label `design-ok` gibt die Umsetzung frei; ein Kommentar im Issue schickt den Entwurf zur Überarbeitung zurück. `designGate` in der Config: `spec` (Standard), `always`, `never`.

**Modell pro Rolle.** `models.check`, `models.design`, `models.build`, `models.accept`, `models.improve`; fehlende Rollen nehmen `model`. Mit `openai:astra|sol|terra|luna` läuft eine Rolle über Codex CLI mit dem neuesten OpenAI-Modell der Familie (ChatGPT Plus, API-Schlüssel als Reserve, sonst Claude), siehe [docs/openai.md](docs/openai.md).

```json
"workflow": "kiro",
"model": "opus",
"models": { "check": "sonnet", "design": "opus", "build": "sonnet", "accept": "sonnet", "improve": "opus" },
"designGate": "spec"
```

Die Konsole bietet Opus 5.6 (`claude-opus-5-6`), Fable 5.2 (`claude-fable-5-2`), Sonnet 5.6 (`claude-sonnet-5-6`) und Haiku 5.5 (`claude-haiku-5-5`) an. Diese Namen legen die Version fest und brauchen Claude Code ab 2.1.354 im Job-Image. Die Kurznamen `opus`, `sonnet` und `haiku` bleiben gültig und nehmen die Version, die das Claude Code im Job-Image dafür vorsieht; die Konsole zeigt sie nur, solange sie eingestellt sind. Fable kann je nach Claude-Abo über kostenpflichtiges Zusatzguthaben laufen; im Factory-Job fragt Claude Code davor nicht nach. `factory-rollout` aktualisiert Claude Code mit und zeigt die Version an.

**Zuarbeiter.** Sind auf dem Server alle Plätze belegt, kann die Factory Jobs auf einem zweiten Rechner im Heimnetz starten (`workers` in der Config). Der braucht nur Docker und SSH und darf jederzeit aus sein. Auswertung, Zahlen und Konsole bleiben auf dem Server. Einrichtung und Grenzen: [docs/zuarbeiter.md](docs/zuarbeiter.md).

**Abarbeitungsplan (Pflicht).** Jedes angebundene Repo braucht im Hauptverzeichnis eine `PLAN.md`. Fehlt sie, nimmt die Factory dort keine neuen Issues an: Sie setzt das Issue einmal auf *Rückfrage* mit einem Hinweis und macht von selbst weiter, sobald die Datei auf dem Standard-Branch liegt. Laufende Issues sind nicht betroffen.

```markdown
# Abarbeitungsplan: Praxis-PBX
## S0 Labor
- [x] L1 Ansible-Grundgerüst
- [~] L6 Amtsleitung über die FritzBox #14
- [ ] L7 Anrufbeantworter, Zeitsteuerung, Ansagen
## S1 Praxis-MVP (aktuell)
- [ ] M1 IVR
- [ ] M2 Rückruf-Liste (braucht: M1)
```

`[x]` fertig, `[~]` in Arbeit, `[ ]` offen, `[!]` blockiert. `#14` am Zeilenende verknüpft den Schritt mit einem Issue. Jede `##`-Überschrift ist eine Phase; `(aktuell)` markiert, wo das Projekt steht (ohne Markierung gilt die erste Phase mit offenen Schritten). Eingerückte Unterpunkte sind Notizen. Die Prüfung nennt im Bericht den passenden Plan-Schritt, die Umsetzung pflegt ihren Schritt im selben PR (`[~]` bzw. `[x]`). Die Konsole zeigt den Plan jedes Projekts mit Links ins Repo und, solange die Factory ein verknüpftes Issue bearbeitet, dessen Status.

**Vorgänger.** `(braucht: M1, M5c)` am Zeilenende sagt, welche Schritte vorher fertig sein müssen. Ein Issue dieses Schritts wartet dann vor der Prüfung, statt abgelehnt zu werden: Die Factory schreibt einmal „Wartet auf …“ ins Issue und startet die Prüfung von selbst, sobald alle Vorgänger fertig sind (Schritt `[x]` oder alle seine Issues geschlossen). Ein schon *abgelehntes* Issue startet weiterhin erst nach einem Kommentar; kommt der vor dem Merge der Vorgänger, wartet es ebenfalls. Unbekannte Kennungen werden ignoriert.

**Abarbeitungsbaum und Fahnen.** Die Startseite der Konsole zeigt die offenen Schritte aus `PLAN.md` als Baum: je Phase ein Band, oben steht, was auf nichts wartet, darunter, was Vorgänger braucht (`(braucht: M1, M3)` im Plan). Farben zeigen, was läuft, bereit ist, wartet oder stockt. Ein Klick auf einen Block hebt seine ganze Kette hervor und zeigt Stand, Vorgänger und Issue. Mit der Fahne markierst du, was dir zeitlich wichtig ist, auf Wunsch mit Termin: Die Factory zieht den Schritt samt allen offenen Vorgängern beim nächsten freien Platz vor. Laufendes bricht sie dafür nicht ab, und eine Fahne gibt nichts frei. Als Issues eines Schritts zählen die `#`-Verweise in `PLAN.md` und offene Issues, die seine Kennung am Titelanfang oder in einer Zeile `Spec:` bzw. `Plan-Schritt:` nennen.

**Riker und „Du bist dran“.** Der Projektleiter heißt in der Konsole Riker, egal welcher KI-Anbieter dahinter steht. Oben auf der Startseite steht sein Einsatzplan (Issue mit Label `einsatzplan`) und ein Knopf in sein Projekt; die Adresse trägst du unter *Team* ein (`leads.<owner/repo>.chatUrl`). Unter „Du bist dran“ steht nur, was dich braucht: Fragen aus dem Einsatzplan, Design-Freigaben und Pull Requests ohne Automerge. Rückfragen, Ablehnungen, Fehlschläge und Spec-Freigaben gehen in Projekten mit Projektleiter zuerst an ihn und erscheinen dort erst nach 24 Stunden. Ist sein Einsatzplan älter als sechs Stunden, meldet die Konsole das.

**Specs von der Factory.** Hat ein Plan-Schritt noch keine Spec, legt der Projektleiter (oder du) ein Issue mit der Zeile `<!-- software-factory-needs-spec -->` und dem Label `factory` an. Die Factory schreibt dann zuerst (ohne die Bremsen) die `requirements.md` und öffnet einen PR von `factory/spec-<nr>`: Status *Spec-Freigabe*. Mit dem Merge gibst du die Spec frei, danach läuft das Issue wie jedes andere. Ein Kommentar im Issue schickt die Spec zur Überarbeitung zurück. Diese Freigabe bleibt auch bei voller Automatik bei dir oder deinem Projektleiter (siehe unten). Modell: `models.spec`, sonst `model`.

**Firmenhandbuch und Firmensprache.** Beides ist optional und ändert ohne Eintrag nichts.

```json
"handbookRepo": "besitzer/handbuch",
"language": "en"
```

- `handbookRepo`: Repo mit den Regeln der Firma. Der Runner holt die Markdown-Dateien (höchstens 50, Einstieg `README.md`) und legt sie jeder Station nur lesbar unter `/handbook` in den Container. Der Token der Station gilt weiter nur für ihr eigenes Repo. Mit GitHub App muss das Handbuch-Repo in der Installation der App stehen. Ist es nicht erreichbar, gilt der letzte geholte Stand, sonst läuft die Station ohne; im Log steht dann `handbook:error`. Bei Widerspruch gelten Playbook, Rollenprofil und Projektregeln.
- **Das Handbuch bleibt intern:** Für öffentliche Ziel-Repos und für den Verbesserungs-Lauf wird es nicht bereitgestellt, weil deren Pull Requests jeder lesen könnte.
- `language`: `de` (Vorgabe) oder `en`. Mit `en` schreiben die Stationen alles Neue auf Englisch. Schlüsselwörter, die die Factory ausliest (`Plan-Schritt:`, `Design-Freigabe: ja`, `(braucht: …)` und weitere), bleiben deutsch, ebenso vorhandene deutsche Dateien. Die festen Meldungen der Factory selbst und die Konsole sind weiterhin deutsch.
- Der Projektleiter arbeitet außerhalb der Factory. Er braucht das Handbuch-Repo in seinem Projekt und die Sprache in seinen Anweisungen. `Freigabe:`, `## Reihenfolge` und `## Fragen an dich` schreibt er immer deutsch.

**Automatischer Rollout.** Alle 10 Minuten sieht ein systemd-Timer (`software-factory-autorollout.timer`, eingerichtet von `factory-rollout`) nach, ob `main` einen neuen Stand hat. Eingespielt wird einmal am Tag, ab der Uhrzeit `rolloutAt` (Vorgabe `"07:00"`, deutsche Zeit, in der Konsole unter Betrieb einstellbar): alles, was bis dahin auf `main` war. Spätere Merges warten auf den nächsten Tag, die Factory arbeitet solange normal weiter und zeigt in der Konsole, wann das Update kommt. Ist der Server zur Uhrzeit aus, holt er es nach dem Start nach. Sofort geht es immer mit `sudo factory-rollout`. Läuft zur Einspielzeit noch etwas, startet die Factory nichts Neues (`rollout-pending` im Datenordner), lässt Laufendes fertig werden und spielt den Stand dann ein wie `factory-rollout`. Meldet sich der Runner danach nicht innerhalb von 2 Minuten mit `runner:started`, springt er auf den vorigen Stand zurück und versucht diesen Stand nicht noch einmal; ein neuerer Stand (zur nächsten Einspielzeit) oder `factory-rollout` von Hand geht wieder. Lokale Änderungen auf dem Server überschreibt er nie. Ergebnis in der Konsole unter Zugänge, Zeile „Letztes Auto-Rollout“, und in `journalctl -u software-factory-autorollout`. Ausschalten: `sudo touch /etc/software-factory/no-auto-rollout`.

**Konsole.** Weboberfläche im Heimnetz unter `http://<server>:8088` (Login `factory`), aktiv sobald `console.password` gesetzt ist. Reiter: *Plan* (Einsatzplan, „Du bist dran“, Abarbeitungsbaum, laufende Jobs), *Betrieb* (Grenzen, Automerge, Projekte, Not-Aus), *Team* (Projektleiter, Namen, Modell und ungefährer Tokenverbrauch im Monat je Phase), *Zahlen* und *Zugänge*. Sie schreibt nur `config.json` (mit Sicherung, die letzten 10 bleiben); der Runner liest die Datei bei jedem Durchlauf neu. Passwörter und Tokens zeigt sie nie an.

```json
"console": { "port": 8088, "password": "<langes Passwort>" }
```

**Dashboard-Kachel (Heimdall).** Mit `console.statusToken` (eigenes, langes Token, nicht das Konsolen-Passwort) liefert die Konsole einen lesenden Status, ohne Zugriff auf Einstellungen:

- `GET /api/status` mit `Authorization: Bearer <statusToken>`: JSON mit Plätzen, laufenden Jobs, Plan-Fortschritt je Projekt und Wochenzahlen.
- `POST /api/template` mit `{"template": "<schlüssel>"}`: ein kurzer Text. Das ist das Protokoll von Home Assistant, darum füllt Heimdalls Enhanced App **HomeAssistant** die Kachel ohne eigene App.

| Schlüssel | Wert | Beispiel |
|---|---|---|
| `plaetze` | belegte/alle Plätze | `0/2` |
| `schritt` | fertige/alle Schritte der aktuellen Phase | `5/11` |
| `plan` | fertige/alle Schritte über alle Phasen | `5/18` |
| `phase` | Name der aktuellen Phase | `S0 Labor` |
| `laufend`, `laeufe`, `fehler`, `rueckfragen` | laufende Jobs, Läufe/Fehler/Rückfragen der letzten 7 Tage | `1` |

Ohne Zusatz zählt das erste Repo mit Plan, `schritt:Praxis-PBX` wählt ein bestimmtes.

Einrichtung in Heimdall: Anwendung hinzufügen, Typ *HomeAssistant*, URL `http://<server>:8088`, Access token = `statusToken`, *First stat title* `Plätze`, *First stat template* `plaetze`, *Second stat title* `Schritt`, *Second stat template* `schritt`. Bleiben die Template-Felder leer, liefert die Konsole trotzdem Plätze und Schritt, nur die Titel stehen dann auf „Total lights“. Name, Farbe und Icon frei (Icon: `http://<server>:8088/logo.png` herunterladen und hochladen).

```json
"console": { "port": 8088, "password": "<langes Passwort>", "statusToken": "<anderes langes Token>" }
```

Nach dem Update `./scripts/add-repo.sh <repo>` erneut ausführen, damit die Labels für Design und `design-ok` angelegt werden.

**Aktivitäten außerhalb der Factory.** Rollouts, Wartung oder Testläufe auf anderen Rechnern erscheinen in der Konsole in der Karte „Außerhalb der Factory“, für jedes Projekt gleich. Der andere Rechner meldet sich bei der Factory, nie umgekehrt: Die Factory führt nichts aus und braucht keinen Zugang zu Zielsystemen. Übertragen werden Projekt, Titel, Schritt, Ergebnis und Zeiten, keine Ausgaben; Namen von Ansible-Aufgaben mit `no_log` bleiben verdeckt.

1. Auf dem Server einmal `sudo ./scripts/activity-token.sh`. Das Token (`console.activityToken`) erlaubt nur das Melden, sonst nichts.
2. Auf dem Rechner einmal `./scripts/install-activity-client.sh http://<server>:8088` und das Token eingeben.
3. Pro Projekt eine `.factory/activity.json` mit `{ "project": "Mein Projekt" }`.

Danach meldet sich jedes `ansible-playbook` in diesem Projekt von selbst. Alles andere meldet der Befehl `factory-activity`:

```bash
factory-activity run --title "Lasttest" -- ./lasttest.sh   # Exit-Code bleibt erhalten
id=$(factory-activity start --title "Datenbank umziehen")  # Handarbeit in Schritten
factory-activity step "$id" "Tabellen kopieren"
factory-activity end "$id" ok --summary "12 Tabellen"
factory-activity check                                     # Adresse und Token prüfen
```

Ist die Factory nicht erreichbar, läuft die Arbeit unverändert weiter. Bleibt ein Lauf fünf Minuten still (nach `start` zwei Stunden), steht dort „Keine Meldung“. Eigene Werkzeuge melden direkt per `POST /api/activity` mit `Authorization: Bearer <activityToken>` und JSON: `id` (selbst gewählt, 8 bis 64 Zeichen), `project`, `title`, dazu optional `step`, `state` (`running`, `ok`, `failed`, `cancelled`), `summary`, `ttlSeconds`. Die Konsole spricht HTTP ohne Verschlüsselung, also nur im eigenen Netz oder über VPN nutzen.

**Automatik im Dauerbetrieb.** Die Factory arbeitet rund um die Uhr. Jedes Issue mit dem Label `factory` startet, sobald ein Platz frei ist und seine Vorgänger fertig sind. In der Konsole unter *Betrieb* schaltest du zwischen *Automatik* (alle Rollen ohne Rückfrage) und *Individuell pro Rolle* (Prüfung, Design, Umsetzung, Abnahme je Automatik oder Freigabe). Eine Rolle mit Automatik stellt keine Rückfrage, sondern trifft Annahmen und schreibt sie unter „Annahmen“ in ihren Bericht. Das Design läuft ohne Halt weiter, außer die Spec verlangt `Design-Freigabe: ja`: Dann wartet es auch bei voller Automatik auf `design-ok`. Nach einem Fehlschlag startet die Factory einmal von selbst neu. Bremsen: Läufe und rechnerische Kosten in den letzten 24 Stunden (`maxRunsPerDay`, `maxCostPerDay`, Vorgabe 80 und 120 $), Specs zählen nicht mit. Der Not-Aus bricht laufende Läufe ab und startet nichts Neues. Der Wartungsstopp startet ebenfalls nichts Neues, lässt Laufendes aber fertig werden ([Anleitung](docs/maintenance.md)). Fest: Specs gibst du oder dein Projektleiter frei, die Factory deployt nie; `maxReworks` und das Zeitlimit gelten weiter. Ohne `automation` in der Config hält die Factory überall an.

```json
"automation": { "mode": "individual", "roles": { "check": "auto", "design": "approve" }, "merge": "approve",
  "maxRunsPerDay": 80, "maxCostPerDay": 120, "paused": false }
```

Die Nachtliste gibt es nicht mehr: Das Label `auto`, das Zeitfenster (`window`), `scope` und die Felder `…PerNight` haben keine Wirkung. Soll ein Issue nicht laufen, nimm ihm das Label `factory`; sein Stand (`factory:<status>`) bleibt und gilt, sobald das Label wieder da ist.

**Volle Testreihe nach Bedarf.** Lange Tests, die nicht in jedem Lauf stecken sollen, nennt ein Projekt in `.factory/setup.json` unter `suite`, etwa `"suite": "uv sync -q && uv run pytest -m asterisk"`. Die Factory führt den Befehl auf dem Standard-Branch aus: auf einem freien Platz, wenn sich der Branch geändert hat, höchstens einmal in 24 Stunden, und immer, bevor ein Abnahme-Schritt aus `PLAN.md` startet (sein Text beginnt mit „Abnahme“). Der Container bekommt keine Zugangsdaten, es gelten Speicher- und Zeitlimit der Jobs. Ein Fehler wird ein Issue mit Label `nightly`, das der Projektleiter klärt. Solange es offen ist, wartet der Abnahme-Schritt; läuft die Reihe wieder durch, schließt die Factory es. Wer es ohne neuen Stand von Hand schließt, lässt die Abnahme trotzdem starten.

**Reihenfolge.** Ein freier Platz geht zuerst an Angefangenes (Abnahme vor Nachbesserung), dann an Schritte mit deiner Fahne samt ihren Vorgängern, dann an den Einsatzplan des Projektleiters (offenes Issue mit Label `einsatzplan`, Abschnitt `## Reihenfolge`), sonst zählt die Reihenfolge in `PLAN.md`. Laufendes wird nie abgebrochen. Die Fahnen liegen auf dem Server (`flags.json` im Datenordner), damit kein Agent sie setzt. Bei mehreren Projekten kommen die mit einer Fahne zuerst dran, sonst gilt die Reihenfolge der Repos in der Config.

**Claude-Kontingent leer.** Das zählt nicht als Fehlschlag: Die Aufgabe behält ihren Stand, und neue Claude-Läufe warten, bis das Kontingent wieder da ist (höchstens sechs Stunden am Stück, dann prüft ein Lauf nach). Phasen mit OpenAI-Modell laufen weiter. Ist nur das Wochenlimit für Opus oder Sonnet erreicht, pausieren nur Phasen mit diesem Modell. Sofort weiter: `claude-limit.json` im Datenordner löschen.

**Automerge.** Standard ist die Freigabe durch dich. Die Factory mergt einen Umsetzungs-PR nur selbst, wenn zwei Schalter auf Auto stehen: *Merge* unter *Betrieb* (`automation.merge`) und die Aufgabe selbst, im Seitenfeld ihres Blocks (*Factory | Ich selbst*, Vorgabe *Ich selbst*). Der Schalter im Betrieb hat Vorrang. Der Modus *Automatik* schaltet den Merge nicht mit ein.

| Betrieb | Aufgabe | Merge |
|---|---|---|
| aus | egal | du |
| an | Ich selbst | du |
| an | Factory | Factory |

Dazu muss die Abnahme bestanden und `factory-verify` auf genau diesem Commit grün sein (in der Abnahme gelaufen oder aus dem Bau übernommen), GitHub-Checks (falls vorhanden) grün, kein Konflikt, keine verlangten Änderungen im Review und kein unbeantworteter Kommentar im Issue. Ändert der PR `requirements.md`, `.DTG-Factory/steering/` oder `.github/workflows/`, oder könnte ein Merge ein Deployment auslösen (Deployments auf GitHub oder ein passender Workflow), bleibt er bei dir. Den Grund schreibt die Factory an den PR. Ein Urteil „Bitte genau prüfen“ im PR-Text hält Automerge nicht auf. Der Not-Aus gilt auch für den Merge, und das nächste Teil-Issue startet nur, solange Läufe- und Kostenbremse es zulassen.

**Konflikte.** Ist ein abgenommener Pull Request nur noch durch einen Konflikt mit dem Standard-Branch blockiert und dürfte die Factory ihn mergen, holt sie den Standard-Branch selbst herein, ohne Agent. Konflikte in `PLAN.md` löst sie, wenn der Branch dort nur Status und Issue-Nummer seines Schritts geändert hat. Sind danach alle Pflicht-Checks grün, gilt die Abnahme für den neuen Stand weiter, ohne zweite Abnahme; das steht am Pull Request. Bei Konflikten im Code oder roten Checks löst ein Agent nur den Konflikt, und die Abnahme prüft nur, was davon berührt ist. Nach drei Versuchen je Aufgabe bleibt der Konflikt bei dir.

Grenze des Automerge: Die Checks liefen auf dem Branch, nicht auf dem Ergebnis des Merges. Zwei parallel gebaute PRs, die sich inhaltlich widersprechen, ohne dass Git einen Konflikt sieht, fallen erst danach auf.

Die Auswahl je Aufgabe liegt auf dem Server (`automerge.json` im Datenordner), nicht als Label auf GitHub. So kann sie kein Agent setzen.

Unter *Betrieb* lässt sich je Projekt einstellen, dass Aufgaben ohne eigene Auswahl die Factory mergt (`automation.mergeRepos`). Eine Aufgabe, die du auf *Ich selbst* stellst, bleibt bei dir.

**Projektleiter.** Für ein Vorhaben kann ein Projektleiter die Reihenfolge festlegen, Specs verfeinern und freigeben und Rückfragen klären, solange die Factory auf *Automatik* steht. Er mergt nie selbst: Er setzt am Pull Request `spec-ok` und nennt im Kommentar den gelesenen Commit, die Factory prüft und mergt. Das gilt nur für Specs und für Pull Requests, die allein `PLAN.md` ändern. In Repos mit Projektleiter pflegt die Factory ein Issue *Factory-Status* und meldet Merges ohne bestandene Abnahme. Rolle, Befugnisse und Einrichtung: [docs/projektleiter.md](docs/projektleiter.md).

Die Labels `einsatzplan` und `nightly` legt `./scripts/add-repo.sh <repo>` an (nach dem Update einmal erneut ausführen).

## Lizenz

MIT
