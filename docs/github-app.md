# Factory als GitHub App

Ohne App arbeiten Factory, Stationen und du unter demselben GitHub-Login. Mit App hat die Factory einen eigenen Namen, und jede Station bekommt nur die Rechte, die sie braucht. Der Projektleiter ([projektleiter.md](projektleiter.md)) kann erst dann Specs freigeben, vorher ließe sich seine Freigabe nicht von der einer Station unterscheiden.

| Station | Repo-Inhalt | Issues | Pull Requests |
|---|---|---|---|
| Prüfung | lesen | schreiben | lesen |
| Spec, Umsetzung | schreiben | schreiben | schreiben |
| Design | schreiben | schreiben | lesen |
| Abnahme | lesen | schreiben | schreiben |
| Vorschau | lesen | – | – |

Dateien unter `.github/workflows/` kann keine Station ändern. Jeder Token gilt nur für das eine Repo und höchstens eine Stunde, bei längeren Läufen erneuert ihn der Runner. Der private Schlüssel verlässt den Server nicht.

**Grenze:** Wer Inhalte schreiben darf, dürfte technisch auch mergen. Spec, Design und Umsetzung hält davon nur ihre Anweisung ab, eine Sperre bietet GitHub in privaten Repos erst mit einem bezahlten Plan (Branch-Schutz). Einen Merge ohne bestandene Abnahme meldet die Factory in Repos mit Projektleiter.

## Einrichten

1. **App anlegen.** Dieser Link füllt das Formular für `ganslmeier-factory` aus, unten auf *Create GitHub App* klicken:
   [App anlegen](https://github.com/organizations/ganslmeier-factory/settings/apps/new?name=ganslmeier-factory-runner&url=https%3A%2F%2Fgithub.com%2Fganslmeier-factory%2Fsoftware-factory&public=false&webhook_active=false&contents=write&issues=write&pull_requests=write&deployments=read&checks=read&statuses=read)
   Prüfe vorher: Webhook aus, *Only on this account*. Rechte: Contents, Issues und Pull requests *Read and write*, Checks, Commit statuses und Deployments *Read-only*.
2. **Schlüssel erzeugen.** Auf der Seite der App *Generate a private key*. Die `.pem`-Datei landet auf deinem Rechner. Notiere dir oben die *Client ID*.
3. **App installieren.** Links *Install App*, `ganslmeier-factory` wählen, dann die Repos, in denen die Factory arbeitet, dazu `software-factory` für den Verbesserungs-Lauf.
4. **Schlüssel auf den Server.** Per `scp` auf den Server kopieren, dann dort:
   ```bash
   sudo install -m 600 -o root -g root app.pem /etc/software-factory/github-app.pem && rm app.pem
   ```
   Danach die Datei auch auf deinem Rechner löschen. Geht der Schlüssel verloren, erzeugst du auf der Seite der App einen neuen.
5. **Eintragen** in `/etc/software-factory/config.json`:
   ```json
   "githubApp": { "clientId": "Iv…", "keyFile": "/etc/software-factory/github-app.pem" }
   ```
6. **Neu starten:** `sudo systemctl restart software-factory`. In der Konsole steht unter *Betrieb* bei *GitHub-Login* jetzt die App. Startet der Dienst nicht, steht der Grund in `journalctl -u software-factory -n 20`.

Der bisherige `gh`-Login bleibt auf dem Server: für das Board, für das Claude-Terminal und für Repos außerhalb der Organisation. Kommentare der Factory von vor der Umstellung gelten weiter, begonnene Aufgaben laufen normal weiter.

**Zurück:** `githubApp` aus der Config nehmen und den Dienst neu starten. Wartet ein Issue gerade auf dich, danach prüfen, ob die Factory es noch richtig einordnet, denn die Kommentare der App erkennt sie dann nicht mehr als eigene.

## Ein Repo in die Organisation umziehen

Eine private App lässt sich nur in ihrer eigenen Organisation installieren. Repos in deinem persönlichen Konto laufen deshalb über deinen Login weiter, bis sie umgezogen sind.

1. In der Konsole warten, bis für das Repo nichts läuft, und den Not-Aus drücken.
2. Auf GitHub im Repo *Settings → Danger Zone → Transfer ownership*, Ziel `ganslmeier-factory`. Issues, Pull Requests und Labels ziehen mit, alte Links leiten weiter.
3. In den Einstellungen der App das Repo zur Installation hinzufügen. Dasselbe gilt für die Claude GitHub App, falls sie nur für ausgewählte Repos freigegeben ist.
4. Auf dem Server:
   ```bash
   cd /opt/software-factory && sudo ./scripts/move-repo.sh alter-besitzer/repo ganslmeier-factory/repo
   ```
5. Not-Aus in der Konsole aufheben.
