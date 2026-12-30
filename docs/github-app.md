# Factory als GitHub App

Ohne App arbeiten Factory, Stationen und du unter demselben GitHub-Login. Mit App hat die Factory einen eigenen Namen, und jede Station bekommt nur die Rechte, die sie braucht. Der Projektleiter ([projektleiter.md](projektleiter.md)) kann erst dann Specs freigeben, vorher ließe sich seine Freigabe nicht von der einer Station unterscheiden.

| Station | Repo-Inhalt | Issues | Pull Requests |
|---|---|---|---|
| Prüfung | lesen | schreiben | lesen |
| Spec, Umsetzung | schreiben | schreiben | schreiben |
| Design | schreiben | schreiben | lesen |
| Abnahme | lesen | schreiben | schreiben |
| Vorschau | lesen | – | – |
| Firmenhandbuch (nur Runner, geht in keinen Container) | lesen | – | – |

Dateien unter `.github/workflows/` kann keine Station ändern. Jeder Token gilt nur für das eine Repo und höchstens eine Stunde, bei längeren Läufen erneuert ihn der Runner. Der private Schlüssel verlässt den Server nicht.

**Grenze:** Wer Inhalte schreiben darf, dürfte technisch auch mergen. Spec, Design und Umsetzung hält davon nur ihre Anweisung ab, eine Sperre bietet GitHub in privaten Repos erst mit einem bezahlten Plan (Branch-Schutz). Einen Merge ohne bestandene Abnahme meldet die Factory in Repos mit Projektleiter.

## Einrichten

Bei jedem Schritt steht, wo er läuft: **GitHub** (Browser), **eigener Rechner** (Terminal) oder **Server** (nach `ssh benutzer@server`). Der Server braucht die Factory-Version mit App-Unterstützung, also zuerst `sudo factory-rollout`.

1. **GitHub: App anlegen.** Dieser Link füllt das Formular für `ganslmeier-factory` aus, unten auf *Create GitHub App* klicken:
   [App anlegen](https://github.com/organizations/ganslmeier-factory/settings/apps/new?name=ganslmeier-factory-runner&url=https%3A%2F%2Fgithub.com%2Fganslmeier-factory%2Fsoftware-factory&public=false&webhook_active=false&contents=write&issues=write&pull_requests=write&deployments=read&checks=read&statuses=read)
   Prüfe vorher: Webhook aus, *Only on this account*. Rechte: Contents, Issues und Pull requests *Read and write*, Checks, Commit statuses und Deployments *Read-only*.
2. **GitHub: Schlüssel erzeugen.** Auf der Seite der App *Generate a private key*. Der Browser lädt eine `.pem`-Datei herunter. Notiere dir oben die *Client ID*.
3. **GitHub: App installieren.** Links *Install App*, `ganslmeier-factory` wählen, *Only select repositories*: jedes Repo der Organisation, das in der Konsole als Projekt steht, dazu `software-factory` für den Verbesserungs-Lauf und `factory` für dessen Anfragen an O'Brien und Scotty. Ist `handbookRepo` eingestellt, gehört auch dieses Repo dazu.
4. **Eigener Rechner: Schlüssel kopieren.** Den Namen der Datei zeigt der erste Befehl:
   ```bash
   ls -lt ~/Downloads/*.pem
   scp ~/Downloads/DATEINAME.pem benutzer@server:app.pem
   ```
5. **Server: Schlüssel ablegen.** Er muss danach mit `-rw-------` und `root root` erscheinen:
   ```bash
   sudo install -m 600 -o root -g root ~/app.pem /etc/software-factory/github-app.pem && rm ~/app.pem
   sudo ls -l /etc/software-factory/github-app.pem
   ```
   Danach auf dem **eigenen Rechner** die Datei in `~/Downloads` löschen. Geht der Schlüssel verloren, erzeugst du auf der Seite der App einen neuen.
6. **Server: App eintragen.** `CLIENT_ID` durch die Client ID aus Schritt 2 ersetzen. Der erste Befehl sichert die Config, der zweite ergänzt sie:
   ```bash
   sudo cp -p /etc/software-factory/config.json /etc/software-factory/config.json.vor-app
   sudo jq '.githubApp = {clientId: "CLIENT_ID", keyFile: "/etc/software-factory/github-app.pem"}' /etc/software-factory/config.json.vor-app | sudo tee /etc/software-factory/config.json >/dev/null
   ```
7. **Server: neu starten und prüfen.**
   ```bash
   sudo systemctl restart software-factory && sleep 15
   sudo journalctl -u software-factory --since "-1 min" --no-pager | grep -E "github-app|runner:started|rror"
   ```
   Richtig ist eine Zeile mit `github-app:ready`. In der Konsole steht unter *Zugänge* bei *GitHub-Login* jetzt die App. Startet der Dienst nicht, kommst du mit `sudo cp -p /etc/software-factory/config.json.vor-app /etc/software-factory/config.json` und einem Neustart zurück.

Der bisherige `gh`-Login bleibt auf dem Server: für das Board und für Repos außerhalb der Organisation. Kommentare der Factory von vor der Umstellung gelten weiter, begonnene Aufgaben laufen normal weiter.

**Zurück:** `githubApp` aus der Config nehmen und den Dienst neu starten. Wartet ein Issue gerade auf dich, danach prüfen, ob die Factory es noch richtig einordnet, denn die Kommentare der App erkennt sie dann nicht mehr als eigene.

## Ein Repo in die Organisation umziehen

Eine private App lässt sich nur in ihrer eigenen Organisation installieren. Repos in deinem persönlichen Konto laufen deshalb über deinen Login weiter, bis sie umgezogen sind.

1. **Konsole:** warten, bis für das Repo nichts läuft, dann den Not-Aus drücken.
2. **GitHub:** im Repo *Settings → Danger Zone → Transfer ownership*, Ziel `ganslmeier-factory`. Issues, Pull Requests und Labels ziehen mit, alte Links leiten weiter.
3. **GitHub:** in den Einstellungen der App das Repo zur Installation hinzufügen. Dasselbe gilt für die Claude GitHub App, falls sie nur für ausgewählte Repos freigegeben ist.
4. **Server:**
   ```bash
   cd /opt/software-factory && sudo ./scripts/move-repo.sh alter-besitzer/repo ganslmeier-factory/repo
   ```
5. **Konsole:** Not-Aus aufheben.
