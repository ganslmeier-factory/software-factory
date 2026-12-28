# Stack-Pack: Python (uv, ruff, pytest, Dienste)

Gilt, wenn `.DTG-Factory/steering/tech.md` unter „Stack-Packs" `python` nennt oder die Aufgabe Python-Code in einem Projekt mit `pyproject.toml` berührt.

## Werkzeuge
- Umgebung und Pakete nur mit dem Werkzeug des Projekts. Bei `uv.lock`: `uv sync`, `uv add`, `uv run …`, nie `pip install`. Die Lock-Datei gehört in denselben Commit wie `pyproject.toml`.
- Python-Version aus `requires-python`. Neue Abhängigkeit nur, wenn die Standardbibliothek oder Vorhandenes nicht reicht.
- `ruff check` und `ruff format` mit der Konfiguration des Projekts. Regeln nicht per `noqa` abschalten, ohne den Grund danebenzuschreiben.

## Code
- Typangaben an öffentlichen Funktionen. Daten von außen (HTTP, Datei, Datenbank, Fremdsystem) an der Grenze in geprüfte Typen wandeln, danach nicht mehr raten.
- Ausnahmen gezielt fangen, kein nacktes `except`. Jeder Netzaufruf hat ein Zeitlimit und ein festgelegtes Verhalten, wenn die Gegenseite fehlt.
- Zeitpunkte mit Zeitzone (`datetime.now(tz)`, `zoneinfo`). Sommerzeitwechsel und Mitternacht gehören in die Tests.
- `subprocess` mit Argumentliste, nie `shell=True` mit Daten von außen. SQL nur mit Parametern.
- Dateien, die andere lesen: in eine temporäre Datei schreiben, dann `os.replace`.

## asyncio
- Blockierende Aufrufe nicht in der Ereignisschleife (`asyncio.to_thread`).
- Referenz auf jede gestartete Task halten oder `TaskGroup` nutzen, sonst verschwinden Fehler. `CancelledError` weiterreichen.
- Dauerverbindung (WebSocket, Datenbank): neu verbinden mit wachsender Pause, danach den Zustand neu abgleichen, denn Ereignisse sind verloren gegangen.

## Tests
- `pytest`, Dateien in `tmp_path`, Ports vom Betriebssystem vergeben lassen (Port 0), damit parallele Läufe (`-n`) sich nicht stören.
- Auf Zustände warten (mit Zeitgrenze abfragen), nicht mit festem `sleep`.
- Fremdsysteme durch einen kleinen Ersatzdienst nachstellen, der auch Fehler, Zeitüberschreitung und kaputte Antworten liefert. Nicht die eigene Funktion wegmocken, die geprüft werden soll.
- Regressionstest erst rot sehen, dann beheben.

## Abnahme
- Dienst als echten Prozess starten (`uv run …`) und von außen ansprechen. Neustart mitten im Betrieb und fehlendes Nachbarsystem gehören dazu.

Quellen: https://docs.astral.sh/uv/ · https://docs.astral.sh/ruff/ · https://docs.pytest.org/ · https://docs.python.org/3/library/asyncio-task.html
