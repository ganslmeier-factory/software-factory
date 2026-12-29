// Software Factory – Pausen im Dauerbetrieb
// 1. Claude-Kontingent leer: kein Fehlschlag. Die Aufgabe behält ihren Stand, neue Claude-Läufe warten, bis es zurückgesetzt ist.
//    Läufe mit OpenAI-Modellen gehen weiter. Gemerkt in <dataDir>/claude-limit.json.
// 2. Neue Version der Factory: Einmal am Tag, ab rolloutAt (deutsche Zeit), wird eingespielt, was auf main wartet. Bis dahin läuft alles
//    weiter, <dataDir>/rollout-next.json nennt den Zeitpunkt. Dann: scripts/auto-rollout.sh legt <dataDir>/rollout-pending an. Solange die Datei frisch ist,
//    startet nichts Neues, Laufendes wird fertig, danach spielt das Skript ein.

import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type ClaudeLimit = { until: string; reason: string };
/** Schlüssel: "all" oder eine Modellfamilie (opus, sonnet), wenn nur deren Wochenlimit erreicht ist */
export type ClaudeLimits = Record<string, ClaudeLimit>;
const file = (dataDir: string) => join(dataDir, "claude-limit.json");

/** Länger pausiert die Factory nie am Stück. Danach prüft ein einzelner Lauf, ob es wieder geht, etwa nach einem Wechsel des Abos. */
const MAX_PAUSE_MS = 6 * 3600_000;
const MIN_PAUSE_MS = 5 * 60_000;

export function readLimits(dataDir: string): ClaudeLimits {
  try { const l = JSON.parse(readFileSync(file(dataDir), "utf8")); return l && typeof l === "object" ? l : {}; } catch { return {}; }
}
export function writeLimit(dataDir: string, key: string, limit: ClaudeLimit) {
  writeFileSync(file(dataDir), JSON.stringify({ ...readLimits(dataDir), [key]: limit }, null, 2) + "\n");
}

/** Gilt für dieses Modell gerade eine Pause? */
export function limitFor(limits: ClaudeLimits, model: string, now = Date.now()): ClaudeLimit | undefined {
  return Object.entries(limits).find(([k, l]) => (k === "all" || model.toLowerCase().includes(k)) && Date.parse(l.until) > now)?.[1];
}

const TEXT_RE = /You've hit your (session|weekly|Opus|Sonnet|usage)? ?limit|Claude (?:AI )?usage limit reached|Credit balance is too low|out of (?:extra usage|usage credits)/i;

/**
 * Endete ein Claude-Lauf, weil das Kontingent leer war? Maßgeblich ist die letzte Meldung "rate_limit_event" im stream-json
 * (resetsAt in Unix-Sekunden), sonst der Text im Ergebnis. Nur für Läufe aufrufen, die nicht erfolgreich waren.
 */
export function claudeLimit(stream: string, resultText: string, now = Date.now()): { key: string; limit: ClaudeLimit } | null {
  let info: any = null;
  for (const line of stream.split("\n")) {
    if (!line.includes('"rate_limit_event"')) continue;
    try { const e = JSON.parse(line); if (e?.type === "rate_limit_event") info = e.rate_limit_info; } catch {}
  }
  const text = resultText.match(TEXT_RE);
  // Mit Zusatzguthaben läuft Claude trotz "rejected" weiter: Dann lag der Fehlschlag an etwas anderem
  const rejected = info?.status === "rejected" && !info.isUsingOverage && !(info.resetsAt && info.resetsAt * 1000 < now);
  if (!rejected && !text) return null;
  const family = String(info?.rateLimitType ?? "").match(/^seven_day_(opus|sonnet)$/)?.[1] ?? text?.[1]?.match(/^(opus|sonnet)$/i)?.[1]?.toLowerCase();
  const reset = rejected && typeof info.resetsAt === "number" ? info.resetsAt * 1000 : now + 3600_000;
  const until = Math.min(Math.max(reset, now + MIN_PAUSE_MS), now + MAX_PAUSE_MS);
  return { key: family ?? "all", limit: { until: new Date(until).toISOString(), reason: family ? `Claude-Kontingent für ${family === "opus" ? "Opus" : "Sonnet"} leer` : "Claude-Kontingent leer" } };
}

const berlin = (iso: string) => new Date(iso).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Berlin" });
export const limitText = (l: ClaudeLimit) => `${l.reason}, weiter ab ${berlin(l.until)} Uhr`;

/** Der Timer erneuert die Datei alle 10 Minuten. Bleibt das aus (Timer abgeschaltet), hält sie nichts dauerhaft an. */
export const ROLLOUT_FRESH_MS = 25 * 60_000;
export function rolloutPending(dataDir: string, now = Date.now()): boolean {
  try { return now - statSync(join(dataDir, "rollout-pending")).mtimeMs < ROLLOUT_FRESH_MS; } catch { return false; }
}
export const ROLLOUT_TEXT = "Neue Version der Factory: Laufendes wird fertig, dann wird sie eingespielt";

export const ROLLOUT_AT = "07:00";
export const validTime = (t: unknown): t is string => typeof t === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
const day = (ms: number) => new Date(ms).toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });

/** Wartet ein neuer Stand auf die nächste Einspielzeit? Satz für die Konsole, sonst "". Ist die Zeit vorbei, übernimmt der Timer binnen Minuten. */
export function nextRollout(dataDir: string, now = Date.now()): string {
  let next: number;
  try { next = Date.parse(JSON.parse(readFileSync(join(dataDir, "rollout-next.json"), "utf8")).next); } catch { return ""; }
  if (!(next > now)) return "";
  return `Neue Version der Factory ist da, eingespielt wird ${day(next) === day(now) ? "heute" : "morgen"} ab ${berlin(new Date(next).toISOString())} Uhr. Bis dahin läuft alles normal weiter`;
}

/** Schalter wie in scripts/auto-rollout.sh */
export const autoRolloutOff = () => existsSync(process.env.FACTORY_AUTOROLLOUT_OFF ?? "/etc/software-factory/no-auto-rollout");
