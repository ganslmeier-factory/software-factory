# OpenAI-Modelle pro Rolle

Jede Rolle (Spec, Prüfung, Design, Umsetzung, Abnahme) kann statt Claude ein OpenAI-Modell nutzen. Die Jobs laufen dann mit
[Codex CLI](https://learn.chatgpt.com/docs/non-interactive-mode) im selben Job-Image. Playbook, Skills, Status, Pull Request
und Abnahme bleiben gleich. Codex lädt von selbst nur `AGENTS.md`, deshalb gibt der Job die `CLAUDE.md` des Projekts mit dem Auftrag mit. Der Verbesserungs-Lauf nutzt immer Claude.

## Einstellen

In der Konsole unter **Team** die Gruppe „OpenAI“ wählen oder in der Config:

```json
"models": { "check": "openai:sol", "build": "claude-sonnet-5-6" },
"openai": { "fallbackKey": true, "keyBudgetUsdPerMonth": 20, "maxParallel": 2, "safetyFallback": "claude-opus-5-6" }
```

- `openai:astra`, `openai:sol`, `openai:terra`, `openai:luna`: immer die neueste Version der Familie. Der Runner holt einmal am Tag
  den Modellkatalog des Kontos (`codex debug models`) und nimmt die höchste Versionsnummer. Lehnt OpenAI eine Version ab, gilt
  7 Tage lang die nächstältere, gibt es keine, läuft die Rolle mit Claude.
- `openai:gpt-6.2-sol`: feste Version.
- Ungültige Werte (Tippfehler, falscher Typ im `openai`-Block) legen den Dienst nicht lahm. Die Rolle läuft dann mit Claude, das Log
  (`config:warning`) und die Konsole (Zugänge → OpenAI) zeigen den Hinweis.

## Anmeldung

1. **ChatGPT Plus (zuerst):** einmal `cd /opt/software-factory && sudo ./scripts/codex-probe.sh` (beim ersten Mal mit Anmeldung per
   Gerätecode). Die Zugangsdatei liegt in `/var/lib/software-factory/codex`. Jeder Job bekommt nur eine Kopie des Zugangs,
   ohne das Erneuerungs-Token. Das gilt nur einmal, und so können parallele Jobs die Anmeldung nicht gegenseitig ungültig machen, auch nicht auf einem
   [Zuarbeiter](zuarbeiter.md). Nur der Runner erneuert sie, spätestens alle 5 Tage und sofort, wenn OpenAI sie ablehnt.
   Erneuern: `sudo ./scripts/codex-probe.sh --login`.
2. **API-Schlüssel (Reserve):** `OPENAI_API_KEY=sk-...` in `/etc/software-factory/secrets.env`, dann `sudo systemctl restart software-factory`.
   Er springt ein, wenn Plus nicht angemeldet ist oder pausiert. Kosten werden aus den Tokens und einer Preistabelle berechnet
   (`openai.prices` überschreibt sie) und zählen zur Kostenbremse in 24 Stunden.

Reihenfolge je Lauf: Plus → Schlüssel (solange `keyBudgetUsdPerMonth` im Kalendermonat nicht erreicht ist) → Claude.

Meldet Codex „Kontingent aufgebraucht“ oder eine ungültige Anmeldung, pausiert Plus 1 bzw. 6 Stunden und die Station startet
ohne Fehlschlag neu auf dem nächsten Weg (höchstens zweimal je Issue). Dasselbe gilt, wenn OpenAI eine Modellversion ablehnt.

Sperrt OpenAI einen Lauf als mögliches Sicherheitsrisiko („flagged for possible cybersecurity risk“), ist das bei Factory-Aufgaben
meist ein Fehlalarm (etwa bei einer Telefonanlage oder Netzwerk-Code). Die Station startet dann ohne Fehlschlag **einmal** neu mit
`openai.safetyFallback` (Standard `claude-opus-5-6`, nur Claude-Modelle). Das Issue bekommt einen Kommentar dazu, der Bericht
(`runs/*.json`, `metrics.jsonl`) vermerkt `fallback: "safety-blocked"` am gesperrten und `fallback: "safety"` am wiederholten Lauf.
Sperrt OpenAI dieselbe Station desselben Issues ein zweites Mal, gilt das als normaler Fehlschlag. Danach läuft wieder das
eingestellte OpenAI-Modell.

## Was der Runner speichert

- `metrics.jsonl`: zusätzlich `agent: "codex"`, `auth: "plus" | "key"`, die aufgelöste Version als `model`.
  Läufe über Plus kosten 0 $. Status `agent-switch` = auf einen anderen Weg umgestellt.
- `openai/state.json`: Pause für Plus, abgelehnte Versionen, letzte Pflege. `openai/catalog.json`: Modellkatalog.
- Im Job: `codex.jsonl` (Rohausgabe), `claude.jsonl` (übersetzt, daraus lesen Konsole und Fortschritt).
