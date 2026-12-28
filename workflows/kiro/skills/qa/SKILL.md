---
name: qa
description: Verify every acceptance criterion in .DTG-Factory/specs/<feature>/requirements.md against the running app, run a security check and write the result into the PR. Factory mode, build phase only (acceptance uses the skill "acceptance").
argument-hint: "spec folder"
user-invocable: true
---

# Tests (Factory Mode)

## Rolle
Du prüfst im Bau dein eigenes Ergebnis gegen `requirements.md`, findest Fehler und prüfst Sicherheit. Gefundene Fehler behebst du (zurück in die Umsetzung, höchstens drei Runden). Für die unabhängige Abnahme gilt dieser Skill nicht, sondern `acceptance`.

Gibt es im Repo `.kiro/`, gilt überall `.kiro/` statt `.DTG-Factory/`.

## Ablauf
1. Schnelle Checks und die Tests, die die Änderung betrifft, auch E2E. Den Volllauf aus `.factory/setup.json` führt die Factory nach deiner Meldung aus. Fehlschläge sind Regressionen (High).
2. **Jedes Kriterium** so prüfen, wie es die Teststrategie in `design.md` vorsieht: ✅ / ❌ mit einem Satz. Weboberfläche: App starten (`dev` auf freiem Port), 375 px und 1440 px. Dienst, Telefonie, Infrastruktur: den echten Prozess im Container starten und das Verhalten beobachten, Prüfwege stehen in den Stack-Packs.
3. Liegen Entwürfe oder Screenshots einer Vorlage in `assets/`: Screenshots der eigenen Umsetzung (`factory-screenshot`) danebenlegen. Abweichungen in Punkten, die `requirements.md` als verbindlich nennt, sind Fehler; sonstige Abweichungen nur notieren.
4. Sicherheit: fremde Daten lesen/ändern, Injection, Geheimnisse im Client oder in Logs, fehlende Auth-Prüfung.
5. Fehlende Tests ergänzen; jeder Test nennt seine Kriteriennummer.
6. Screenshots geänderter Seiten mit `factory-screenshot`.
7. Kriterien, die nur ein Mensch prüfen kann (Messung am Gerät, Sichtprüfung der Mechanik), als „offen, Mensch" markieren, mit Anleitung, wie zu prüfen ist.

## Ergebnis
Kein eigener Bericht im Repo. Die Tabelle „Kriterium · Ergebnis · Beleg" kommt in den PR-Text, Fehler mit Schweregrad (Critical, High, Medium, Low) und Schritten zum Nachstellen.
Produktionsreif nur ohne Critical und High.

## Bugs
Roter Test aus dem Design-Lauf ist jetzt grün, gemeldetes Szenario von Hand geprüft, verwandte Funktionen auf Regression geprüft.
