# Stromverbrauch in den Kennzahlen

Die Konsole zeigt unter *Zahlen* den Stromverbrauch je Tag und je Woche. Home Assistant meldet dafür alle 30 Minuten den Zählerstand eines Energiemessers an die Konsole. Die Factory fragt nichts ab: Sie braucht keinen Zugang zu Home Assistant und keine Freigabe ins Heimnetz.

Der Wert gilt für alles, was am Messer hängt, auch für andere Dienste auf denselben Rechnern.

## Einrichten

1. **Auf dem Factory-Server** das Token für Meldungen anzeigen. Ein vorhandenes bleibt, es erlaubt nur das Melden:

   ```bash
   cd /opt/software-factory && sudo ./scripts/activity-token.sh
   ```

2. **In Home Assistant** in `secrets.yaml` eintragen:

   ```yaml
   factory_token: "Bearer <Token>"
   ```

3. **In Home Assistant** in `configuration.yaml` eintragen. Gibt es `rest_command:` schon, nur den Block darunter ergänzen. `<Sensor>` ist die Entität des Messers mit einem fortlaufenden Zähler in kWh, `label` nennt die Geräte daran:

   ```yaml
   rest_command:
     factory_energie:
       url: "http://<Factory-Server>:8088/api/energy"
       method: post
       headers:
         authorization: !secret factory_token
       content_type: "application/json"
       payload: '{"kwh": {{ states("<Sensor>") | float }}, "label": "<Geräte am Messer>"}'
   ```

4. Home Assistant neu starten, dann eine Automation anlegen (Einstellungen → Automationen, in YAML bearbeiten):

   ```yaml
   alias: Stromverbrauch an die Factory melden
   triggers:
     - trigger: time_pattern
       minutes: "/30"
   conditions:
     - condition: template
       value_template: "{{ is_number(states('<Sensor>')) }}"
   actions:
     - action: rest_command.factory_energie
   mode: single
   ```

5. Prüfen: unter Entwicklerwerkzeuge → Aktionen `rest_command.factory_energie` ausführen. Die Antwort muss `status: 200` zeigen. Ein Balken erscheint nach der zweiten Meldung.

## So wird gerechnet

- Gezählt wird ab der ersten Meldung, frühere Werte fehlen.
- Der Verbrauch ist der Unterschied zwischen zwei Zählerständen. Fällt die Meldung eine Zeit lang aus, verteilt die Konsole ihn gleichmäßig auf die Lücke.
- Sinkt der Stand um mehr als 10 %, gilt der Zähler als zurückgesetzt. Sprünge über 5 kW im Mittel zählen als Messfehler.
- Zählerstände liegen 100 Tage in `energy.json` im Datenordner.

Die Konsole spricht HTTP ohne Verschlüsselung, also nur im eigenen Netz nutzen.
