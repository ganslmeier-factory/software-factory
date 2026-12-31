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
3. **Nachbarfälle** je Kriterium wirklich ausführen, nicht nur im Code nachlesen. Nimm aus der Liste, was auf das Kriterium zutrifft:
   - **Werte:** genau an der Grenze und knapp daneben, leer, sehr lang, falscher Typ, andere gültige Schreibweise desselben Werts
   - **Ablauf:** zweimal, gleichzeitig durch zwei Nutzer, veraltete Ansicht, Umschalten während etwas noch wartet
   - **Störung:** Nachbarsystem weg, antwortet mit Fehler oder meldet selbst eine Störung, und danach die Erholung: Ist die alte Meldung wieder weg?
   - **Einstellungen:** jede neue Option einmal abweichend von der Vorgabe (wirkt sie?) und einmal ungültig (bricht es vor der ersten Änderung ab?), Funktion ausgeschaltet
   - **Zusammenspiel:** jede vorhandene Funktion, die dieselben Daten, Seiten oder Wege nutzt, auch was seit dem Design auf den Standard-Branch kam
   - **Oberfläche:** alle Themes, Zwischenbreiten neben 375 und 1440 px, gescrollte Liste, lange Namen, gehaltene Taste
   - **Echte Teile:** Ersetzt ein Test eine Bibliothek oder einen Dienst durch eine Attrappe, das Original mindestens einmal in der festgelegten Version starten
   - **Neue Prüfungen und Wächtertests:** Finden sie auch die anderen üblichen Schreibweisen desselben Fehlers?
   Was fehlschlägt, behebst du und sicherst es mit einem Test. Was sich im Container nicht ausführen lässt, steht als „offen" im PR.
4. Liegen Entwürfe oder Screenshots einer Vorlage in `assets/`: Screenshots der eigenen Umsetzung (`factory-screenshot`) danebenlegen. Abweichungen in Punkten, die `requirements.md` als verbindlich nennt, sind Fehler; sonstige Abweichungen nur notieren.
5. Sicherheit: fremde Daten lesen/ändern, Injection, Geheimnisse im Client oder in Logs, fehlende Auth-Prüfung.
6. Fehlende Tests ergänzen; jeder Test nennt seine Kriteriennummer.
7. Screenshots geänderter Seiten mit `factory-screenshot`.
8. Kriterien, die nur ein Mensch prüfen kann (Messung am Gerät, Sichtprüfung der Mechanik), als „offen, Mensch" markieren, mit Anleitung, wie zu prüfen ist.

## Ergebnis
Kein eigener Bericht im Repo. Die Tabelle „Kriterium · Ergebnis · Beleg" kommt in den PR-Text, im Beleg stehen die geprüften Nachbarfälle in Stichworten, Fehler mit Schweregrad (Critical, High, Medium, Low) und Schritten zum Nachstellen.
Produktionsreif nur ohne Critical und High.

## Nach einer Rückgabe
1. Jeden Befund nachstellen, bevor du etwas änderst.
2. Die Ursache in einem Satz benennen: Welche Art von Eingabe oder Lage geht schief, nicht nur welches Beispiel?
3. Dieselbe Ursache an anderen Stellen suchen und mit beheben, soweit es dieselben Kriterien betrifft.
4. Ein Test deckt die ganze Fehlerart ab, mit mehreren Varianten (bei Formaten und Eingaben eine erzeugte Menge mit fester Startzahl) und mit Gegenbeispielen, die weiter funktionieren müssen. Vor der Korrektur ist er rot.
5. Die Fälle aus früheren Runden erneut ausführen: Eine Korrektur darf keinen alten Befund zurückbringen.
6. Im PR je Befund: Ursache, geprüfte Varianten, Test.

## Bugs
Roter Test aus dem Design-Lauf ist jetzt grün, gemeldetes Szenario von Hand geprüft, verwandte Funktionen auf Regression geprüft.
