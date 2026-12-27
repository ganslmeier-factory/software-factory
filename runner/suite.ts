// Software Factory – Volle Testreihe nach Bedarf (statt nächtlicher Läufe)
// Ein Repo nennt in .factory/setup.json unter "suite" den Befehl für seine langen Tests. Die Factory führt ihn auf dem Standard-Branch aus,
//   - auf einem freien Platz, wenn sich der Branch seit dem letzten Lauf geändert hat, höchstens einmal in 24 Stunden,
//   - immer, bevor ein Abnahme-Schritt aus PLAN.md startet (sein Text beginnt mit „Abnahme“).
// Ein Fehlschlag wird ein Issue mit Label "nightly", das der Projektleiter klärt. Solange es offen ist, wartet die Abnahme.
// Der Container bekommt keine Zugangsdaten. Stand je Repo: <dataDir>/suites/<owner>_<repo>.json

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { PlanStep } from "./plan.ts";

export const SUITE_EVERY_MS = 24 * 3600_000;

export type SuiteState = {
  name: string; repo: string; onDemand: true;
  /** lost = Lauf abgebrochen, ohne Ergebnis; zählt wie nie gelaufen */
  state: "running" | "passed" | "failed" | "lost";
  sha: string; startedAt: string; finishedAt: string; exitCode: number | null; summary: string;
  /** Offenes oder zuletzt angelegtes Fehler-Issue */
  issue?: number; issueUrl?: string;
  /** Abnahme-Issue, für das dieser Lauf gestartet wurde */
  before?: number;
};

export const suitesDir = (dataDir: string) => join(dataDir, "suites");
export const suiteFile = (dataDir: string, repo: string) => join(suitesDir(dataDir), `${repo.replace("/", "_").toLowerCase()}.json`);
export function readSuite(dataDir: string, repo: string): SuiteState | null {
  try { const s = JSON.parse(readFileSync(suiteFile(dataDir, repo), "utf8")); return s && typeof s === "object" ? s : null; } catch { return null; }
}
export function writeSuite(dataDir: string, s: SuiteState) {
  const f = suiteFile(dataDir, s.repo);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f + ".tmp", JSON.stringify(s) + "\n");
  renameSync(f + ".tmp", f);
}

/** Befehl aus dem Text von .factory/setup.json, "" wenn das Repo keine lange Testreihe hat */
export function suiteCommand(setup: string): string {
  try { const c = JSON.parse(setup)?.suite; return typeof c === "string" ? c.trim() : ""; } catch { return ""; }
}

/** Ist ein Lauf fällig, wenn gerade ein Platz frei ist? */
export function suiteDue(s: SuiteState | null, head: string, now = Date.now()): boolean {
  if (!s || s.state === "lost") return true;
  return s.state !== "running" && s.sha !== head && now - Date.parse(s.startedAt) >= SUITE_EVERY_MS;
}

export const isAcceptanceStep = (step: PlanStep | undefined) => !!step && /^Abnahme\b/.test(step.id ? step.text.slice(step.id.length).trim() : step.text);

/** Darf der Abnahme-Schritt starten? go = ja, wait = Lauf oder Fehler abwarten, run = zuerst die Testreihe starten */
export function suiteGate(s: SuiteState | null, head: string, issue: number, isOpen: (n: number) => boolean): "go" | "wait" | "run" {
  if (!s || s.state === "lost") return "run";
  if (s.state === "running") return "wait";
  // Ein Merge während des Laufs löst keinen zweiten aus, sonst käme die Abnahme nie dran
  const counts = s.sha === head || s.before === issue;
  if (s.state === "passed") return counts ? "go" : "run";
  if (s.issue && isOpen(s.issue)) return "wait";
  // Fehler-Issue geschlossen: Ist der Fehler behoben, gibt es einen neuen Stand. Sonst hat ihn jemand bewusst abgehakt.
  return s.sha === head ? "go" : "run";
}

/** Ergebniszeile aus der Ausgabe: pytest, sonst die letzte Zeile */
export function suiteSummary(out: string): string {
  const pytest = out.match(/\d+ (?:passed|failed|errors?)\b[^\n=]* in [\d.]+s(?: \([\d:]+\))?/g);
  return (pytest?.at(-1) ?? out.trim().split("\n").at(-1) ?? "").trim().slice(0, 200);
}

export const suiteFailText = (s: SuiteState, reason: string, tail: string) => [
  `Die volle Testreihe auf dem Standard-Branch ist fehlgeschlagen (Stand \`${s.sha.slice(0, 7)}\`${reason ? `, ${reason}` : ""}).`, ``,
  "```", tail.replace(/```/g, "'''"), "```", ``,
  `Der Projektleiter klärt den Fehler. Läuft die Testreihe wieder durch, schließt die Factory dieses Issue. Abnahme-Schritte warten, solange es offen ist.`,
].join("\n");

/** Zeile für das Issue Factory-Status */
export function suiteText(s: SuiteState | null): string | undefined {
  if (!s) return undefined;
  const what = { running: "läuft gerade", passed: "bestanden", failed: "**fehlgeschlagen**", lost: "abgebrochen, startet neu" }[s.state];
  return `${what}, Stand \`${s.sha.slice(0, 7)}\`${s.finishedAt ? `, ${s.finishedAt}` : ""}${s.state === "failed" && s.issue ? `, siehe #${s.issue}` : ""}`;
}
