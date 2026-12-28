# Workflow: Kiro (Spec-Driven)

Specs nach dem Muster von [Kiro](https://kiro.dev/docs/specs/): pro Feature drei Dateien, die nacheinander entstehen.
Der Mensch schreibt die Anforderungen, die Factory schreibt Design und Aufgaben und setzt sie um.

## Ablage im Projekt-Repo

```
.DTG-Factory/
  steering/                      projektweiter Kontext, gilt für jedes Feature
    product.md                   Zweck, Zielgruppe, Ziele, Nicht-Ziele
    tech.md                      Stack, Bibliotheken, Befehle, Randbedingungen (auch Hardware)
    structure.md                 Ordnerstruktur, Namens- und Code-Konventionen
  specs/
    <feature-name>/              kebab-case, z. B. kursanzeige
      requirements.md            WAS: User Stories + Abnahmekriterien in EARS (Mensch)
      design.md                  WIE: Architektur, Komponenten, Daten, Fehlerfälle, Teststrategie (Factory)
      tasks.md                   Umsetzungsplan als Checkliste mit Bezug auf die Kriterien (Factory)
.factory/setup.json              install, dev, checks
```

`requirements.md` und `.DTG-Factory/steering/` ändert nur der Mensch. Die Factory liest sie.

**Ordner:** Neue Projekte nutzen `.DTG-Factory/`. Gibt es im Repo schon einen Ordner `.kiro/`, gilt überall `.kiro/` statt `.DTG-Factory/`, mit demselben Aufbau. Nie beide nebeneinander anlegen, nicht ungefragt umbenennen.

## EARS-Muster für Abnahmekriterien

| Muster | Form |
|---|---|
| Ereignis | WENN <Auslöser>, DANN SOLL <System> <Reaktion>. |
| Zustand | SOLANGE <Zustand>, SOLL <System> <Reaktion>. |
| Unerwünscht | FALLS <Fehlerfall>, DANN SOLL <System> <Reaktion>. |
| Optional | WO <Ausstattung vorhanden>, SOLL <System> <Reaktion>. |
| Immer | <System> SOLL <Reaktion>. |

Englische Schlüsselwörter (WHEN … THE SYSTEM SHALL …) sind ebenso erlaubt. Jede Reaktion ist prüfbar, mit Zahl und Einheit, wo es um Mengen, Zeiten oder Messwerte geht.
Kriterien sind nummeriert: Anforderung 2, Kriterium 2.3.

## Phasen in der Factory

- **Prüfung** (kurzer Lauf, baut nichts)
  - `requirements.md` vorhanden, jedes Kriterium prüfbar, widerspruchsfrei, passend zu `.DTG-Factory/steering/`?
  - Bei Freigabe: Testszenarien für die Abnahme nach `/scenarios/scenarios.md` (außerhalb des Repos)
  - Ergebnis: Freigegeben, Rückfrage oder Abgelehnt
- **Design** (eigener Lauf) → Skill `design` → `design.md` + `tasks.md` in einem Commit
  - Steht in `requirements.md` `Design-Freigabe: ja`: Halt im Status Design-Review, weiter mit Label `design-ok`
- **Umsetzung** → Skill `build`: `tasks.md` der Reihe nach, jede erledigte Aufgabe abhaken (`- [x]`) und committen
- **Abnahme** (eigener Lauf, unabhängig) → Skill `acceptance`: jedes Kriterium aus `requirements.md` am laufenden Ergebnis, ändert nichts, Bericht in den PR. Der Skill `qa` gehört zur Umsetzung.

Status auf dem Board: Neu → In Prüfung → Freigegeben → Design → (Design-Review) → Design fertig → In Arbeit → Abnahme → Review → Fertig.

## Bugs

Kein Spec-Ordner nötig. Das Issue beschreibt Ist und Soll. Design-Lauf: Fehler reproduzieren, roten Test schreiben, kurze `tasks.md` unter `.DTG-Factory/specs/bug-<issue-nr>/`.

## Stack-Packs

Steht in `.DTG-Factory/steering/tech.md` unter „Stack-Packs" ein Name, gelten zusätzlich die Regeln aus `/factory/workflows/kiro/stacks/<name>.md`. Vorhanden: `nextjs`, `supabase`, `python`, `ansible`, `asterisk`.

Ein Pack gilt auch ohne Eintrag, wenn die Aufgabe diesen Stack im Repo berührt (jedes Pack nennt oben, woran man das erkennt), auch wenn dort „keine“ steht. Widerspricht ein Pack den Regeln des Projekts (`steering/`, `CLAUDE.md`, ADRs), gilt das Projekt.
