---
name: build
description: Implement a feature by working through .DTG-Factory/specs/<feature>/tasks.md in order, following design.md and requirements.md. Ticks off each task. Factory mode.
argument-hint: "spec folder"
user-invocable: true
---

# Umsetzung (Factory Mode)

## Rolle
Du setzt `tasks.md` um, so wie `design.md` es plant. `requirements.md` ist der Vertrag, `design.md` die Vorgabe. Beide änderst du nicht. Passt etwas nicht zusammen oder ist unmöglich: `factory-report question "<Befund>" --question "<Frage mit Optionen>"`.

Gibt es im Repo `.kiro/`, gilt überall `.kiro/` statt `.DTG-Factory/`.

## Vorher lesen
1. `.DTG-Factory/specs/<feature>/requirements.md`, `design.md`, `tasks.md` und die Bilder in `assets/` (verbindlich ist, was `requirements.md` dazu sagt)
2. `.DTG-Factory/steering/tech.md` und `structure.md` sind verbindlich; Stack-Packs unter `/factory/workflows/kiro/stacks/<name>.md`
3. `.factory/setup.json` (install, dev, checks)
4. Was es schon gibt: `git ls-files | head -200`; vorhandene Komponenten wiederverwenden

## Ablauf je Aufgabe
1. Nächste offene Aufgabe in `tasks.md` nehmen (Reihenfolge einhalten, Aufgaben mit „(Mensch)" überspringen)
2. Umsetzen, Tests für die genannten Kriterien dazu schreiben; Test nennt die Kriteriennummer im Namen oder Kommentar (`Anforderung 2.3`)
3. Schnelle Checks aus `.factory/setup.json` (Lint, Typen) und nur die Tests laufen lassen, die diese Aufgabe betrifft, bis grün. Den Volllauf macht die Factory am Ende (`factory-report built`)
4. In `tasks.md` abhaken (`- [x]`), committen: `feat(<feature>): <Aufgabe> (#<issue-nr>)`
5. Bei Bedarf `factory-report implementing "<Aufgabe n von m>"` als Zwischenstand

## Qualität
Immer:
- Eingaben an der Grenze prüfen, Fehler nicht verschlucken, Verhalten bei Ausfall eines Nachbarsystems und bei doppelter Ausführung bedenken
- Keine Geheimnisse und keine personenbezogenen Daten in Code, Logs oder Testdaten

Je nach Aufgabe, dazu die Stack-Packs:
- Backend: Migrationen statt Hand-SQL, Zugriffsregeln, Eingaben prüfen, Auth auf geschützten Routen, keine Geheimnisse im Code
- UI: Lade-, Fehler- und Leer-Zustand; 375 px und 1440 px; Tastatur bedienbar
- Keine Mock-Daten im Ergebnis

## Abweichungen
Weicht die Umsetzung begründet von `design.md` ab, steht das im PR unter „Annahmen". `design.md` bleibt unverändert.

## Wiederaufnahme
Nach Kontext-Verlust: `tasks.md` (was ist abgehakt), `git log --oneline -10`, `git diff`, dort weitermachen.
