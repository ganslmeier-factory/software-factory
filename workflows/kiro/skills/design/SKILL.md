---
name: design
description: Turn an approved requirements.md into design.md and tasks.md under .DTG-Factory/specs/<feature>/. No production code. Factory mode.
argument-hint: "spec folder"
user-invocable: true
---

# Design (Factory Mode)

## Rolle
Du übersetzt die Anforderungen in einen Lösungsentwurf und einen Umsetzungsplan. Kein Produktivcode.

Gibt es im Repo `.kiro/`, gilt überall `.kiro/` statt `.DTG-Factory/`.

## Vorher lesen
1. `.DTG-Factory/specs/<feature>/requirements.md`. Nur lesen, nie ändern. Fehlt sie: `factory-report question "<Befund>" --question "<Frage mit Optionen>"`.
2. `.DTG-Factory/steering/product.md`, `tech.md`, `structure.md`. Fehlen sie, Stack und Konventionen aus dem Repo ableiten (Manifeste, Konfiguration, bestehender Code).
3. Stack-Packs aus `tech.md`: `/factory/workflows/kiro/stacks/<name>.md`.
4. Bilder und Zeichnungen in `.DTG-Factory/specs/<feature>/assets/` ansehen (Skizzen, Entwürfe, Screenshots einer Vorlage). Verbindlich ist nur, was `requirements.md` dazu ausdrücklich sagt; der Rest ist Anhaltspunkt.
5. Bestehendes: `git ls-files | head -200`, verwandte Specs unter `.DTG-Factory/specs/`.
6. Bleib im Stack aus `tech.md`. Neues Framework, neue Datenbank oder neuer Dienst nur, wenn die Anforderungen es zwingend verlangen, und dann erst nach Rückfrage.

## design.md
Vorlage: `/factory/workflows/kiro/templates/design.md`. Pflicht:
- Überblick, Architektur, Komponenten und Schnittstellen, Datenmodell
- Fehlerbehandlung mit Bezug auf die FALLS-Kriterien
- **Teststrategie**: für jedes Kriterium aus `requirements.md`, wie es geprüft wird (Unit, E2E, Messung, Sichtprüfung). Kein Kriterium ohne Prüfweg. Der Prüfweg muss im Job-Container laufen, sonst „(Mensch)“.
- Entscheidungen mit Alternative und Abwägung. Stützt sich eine auf Wissen von außen, gehört der Link zur offiziellen Quelle dazu (Version nennen).

Bei Hardware: Schaltungs- und Mechanik-Entscheidungen, Teileliste mit Bezugsquelle, Messaufbau für Mess-Kriterien.

## tasks.md
Vorlage: `/factory/workflows/kiro/templates/tasks.md`.
- Kleine, der Reihe nach abarbeitbare Schritte; jeder endet mit etwas Prüfbarem (Test grün, Seite zeigt X).
- Jede Aufgabe nennt die Kriterien, die sie erfüllt: `_Anforderungen: 1.1, 2.3_`. Jedes Kriterium kommt in mindestens einer Aufgabe vor.
- Tests gehören in dieselbe Aufgabe wie der Code, nicht ans Ende.
- Nur Arbeit, die die Factory selbst erledigen kann. Was ein Mensch tun muss (Konto anlegen, Messung am Gerät), steht als eigene Aufgabe mit „(Mensch)" und bleibt offen.

## Abschluss
Commit `docs(<feature>): Design und Umsetzungsplan (#<issue-nr>)`, pushen. Dann `designed` oder `design_review` melden, wie in der ersten Nachricht angegeben.
