# Zuarbeiter: Jobs auf einem zweiten Rechner

Der Server mit der Factory bleibt der **Master**. Sind seine Plätze (`maxParallel`) belegt, startet er weitere Jobs auf einem **Zuarbeiter**. Der braucht nur Docker und SSH, keinen Runner, keine Konsole und keine Config. Ohne Eintrag unter `workers` ändert sich nichts.

## So läuft ein Job dort

1. Der Master verbindet sich per SSH mit Docker auf dem Zuarbeiter. Der Zuarbeiter baut nie selbst eine Verbindung zum Master auf.
2. Fehlt dort das aktuelle Job-Image, überträgt der Master es im Hintergrund. Solange bekommt der Zuarbeiter nichts. Nach jedem Update der Factory geschieht das einmal.
3. Auftrag und Zugänge gehen in Docker-Volumes hinüber, der Job startet mit denselben Grenzen wie auf dem Master.
4. In jedem Durchlauf holt der Master den Zwischenstand ab, am Ende das Ergebnis. Übernommen werden nur normale Dateien mit festem Namen. Danach löscht er Container und Zugänge dort. Der Arbeitsordner bleibt, solange die Aufgabe dort weitergehen kann.

Kennzahlen, Kosten, Grenzen und Not-Aus gelten für alle Rechner zusammen. In `metrics.jsonl` steht bei solchen Läufen `host`.

## Wenn der Zuarbeiter ausgeht

| Zeit ohne Kontakt | Was geschieht |
|---|---|
| sofort | Der Lauf gilt weiter als laufend, die Konsole zeigt „nicht erreichbar“. Neues bekommt der Zuarbeiter nicht. |
| 10 Minuten | Läuft der Job dort noch (nur das Netz ist weg), beendet er sich selbst. |
| 15 Minuten | Der Master startet den Lauf auf einem anderen Rechner neu. |

Der Neustart zählt nicht als Fehlschlag und verbraucht keinen Versuch. In `metrics.jsonl` steht dafür `host-lost`. Nicht gepushte Arbeit ist verloren, der neue Lauf beginnt beim Stand auf GitHub. Startet der Zuarbeiter vor Ablauf der 15 Minuten neu, erkennt der Master den abgebrochenen Lauf sofort.

Kommt der Zuarbeiter zurück, löscht der Master dort alle Factory-Container und Volumes, die er nicht mehr kennt.

**Geplant ausschalten:** In der Konsole unter Betrieb, Karte „Rechner“, den Haken bei „Aktiv“ entfernen und speichern. Zeigt die Karte „abgemeldet, kann ausgeschaltet werden“, ist nichts mehr offen.

## Was auf dem Master bleibt

- Läufe mit dem API-Schlüssel von OpenAI. Läufe über ChatGPT Plus dürfen auf den Zuarbeiter: Jeder bekommt eine Kopie des Zugangs ohne das Erneuerungs-Token. Er kann die Anmeldung also nicht ungültig machen, auch nicht, wenn der Rechner mittendrin ausgeht. Nach dem Lauf löscht der Master die Kopie, nach einem Ausfall beim nächsten Kontakt; spätestens nach etwa 10 Tagen ist sie wertlos
- Läufe für Repos ohne [GitHub App](github-app.md): Sie bekämen sonst deinen persönlichen GitHub-Zugang
- Läufe mit Zugang zu Testsystemen (`repo-env`), außer das Repo steht unter `testAccess`
- volle Testreihe, Vorschauen und Verbesserungs-Lauf

Wer nach einer Antwort oder einem Fehler in seinem Arbeitsordner weitermacht, bleibt auf demselben Rechner. Fehlen nach einem Abbruch nur noch die Pflicht-Checks, geht es dort weiter, wo zuerst ein Platz frei ist. Ist dieser Zuarbeiter aus, geht es woanders mit dem gepushten Stand weiter.

**Umzug.** Wartet ein gepushter, gemeldeter Bau auf dem Master länger als fünf Minuten auf die Testsperre, zieht er um, sobald ein Zuarbeiter einen Platz frei hat und dort niemand testet. Laufen seine Checks auf dem Master schon, zieht er nur um, wenn sie auf dem Zuarbeiter voraussichtlich mindestens zehn Minuten früher fertig sind. Grundlage ist die übliche Dauer der letzten fünf Baue je Rechner und Repo. Wird der Master schneller, hört das von selbst auf. Schon grüne Checks gelten weiter, ein Versuch wird nicht verbraucht. In `metrics.jsonl` steht dafür `moved`. Zurück zieht kein Lauf.

## Einrichten

**Auf dem Zuarbeiter** (am besten eine eigene VM nur dafür):

- Linux auf x86-64 wie der Master, Docker, SSH-Server, Zeitabgleich (weicht die Uhr um mehr als zwei Minuten ab, bekommt er nichts)
- ein Nutzer `factory` in der Gruppe `docker`, Anmeldung nur mit Schlüssel
- Firewall eingehend: nur TCP 22 vom Master. Sonst nichts, der Zuarbeiter bietet keine eigenen Dienste an.
- Firewall ausgehend: DNS und Internet (GitHub, Claude-API, für OpenAI-Modelle `chatgpt.com`, Paketquellen), das übrige Heimnetz gesperrt wie beim Master. Mit `testAccess` zusätzlich die Adressen und Ports der Testsysteme, das muss nicht 443 sein.

> Zugriff auf Docker ist voller Zugriff auf diesen Rechner. Dort liegen während eines Laufs außerdem das Claude-Token (bei OpenAI-Modellen stattdessen der Zugang zu ChatGPT) und ein kurzlebiger GitHub-Token. Auf demselben System sollte nichts anderes Wichtiges laufen.

**Auf dem Master**, als der Nutzer, unter dem die Factory läuft (Vorgabe `root`): Schlüssel anlegen und den öffentlichen Teil beim Nutzer `factory` auf dem Zuarbeiter eintragen, in `~/.ssh/authorized_keys` mit `from="<Adresse des Masters>",restrict ` davor. Ist das Heimnetz für den Master gesperrt, braucht seine Firewall eine Ausnahme: ausgehend TCP 22 zum Zuarbeiter, vor der Sperre.

```bash
sudo ssh-keygen -t ed25519 -N '' -f /root/.ssh/zuarbeiter
```

`/root/.ssh/config` (`HostName` ist die Adresse der VM, nicht die des Proxmox-Rechners darunter):

```
Host tarox
  HostName 192.168.2.27
  User factory
  IdentityFile /root/.ssh/zuarbeiter
  BatchMode yes
  ConnectTimeout 5
  ServerAliveInterval 5
  ServerAliveCountMax 2
```

Einmal prüfen (bestätigt auch den Host-Schlüssel, den vorher vergleichen):

```bash
sudo ssh -o BatchMode=no tarox docker version
sudo docker -H ssh://tarox version
```

Dann in `/etc/software-factory/config.json`, erst wenn die Factory auf einem Stand mit dieser Funktion läuft. Ein Neustart ist nicht nötig, der Eintrag gilt ab dem nächsten Durchlauf:

```json
"workers": [
  { "name": "TAROX", "host": "ssh://tarox", "slots": 2, "repos": ["owner/repo"], "enabled": true }
]
```

| Feld | Bedeutung |
|---|---|
| `slots` | gleichzeitige Läufe dort, 0 bis 8. Je Lauf gilt `containerMemory`. |
| `repos` | nur diese Repos dürfen dorthin |
| `testAccess` | Repos, deren `repo-env` mitgehen darf. Hat ein Repo eine solche Datei und fehlt hier, laufen Design, Umsetzung und Abnahme nur auf dem Master. Der Zuarbeiter muss die Testsysteme dann auch erreichen. |
| `enabled` | `false` = abgemeldet, auch in der Konsole |

Adresse und Repos ändert nur, wer auf dem Server arbeitet. Die Konsole stellt Plätze und An- und Abmelden um.
