import { test } from "node:test";
import assert from "node:assert/strict";
import { history } from "./history.ts";

const row = (t: string, issue: number | undefined, phase: string, status: string, seconds = 0, costUsd: number | null = 0) =>
  JSON.stringify({ t, repo: "o/r", issue, phase, status, seconds, costUsd });
const now = Date.parse("2026-12-29T15:00:00Z"); // Dienstag

test("Verlauf: Tage zählen Läufe, erste Abnahmen und Merges am richtigen Tag", () => {
  const h = history([
    row("2026-12-26T10:00:00Z", 1, "build", "accepting", 3600, 2),
    row("2026-12-26T11:00:00Z", 1, "accept", "working", 60, 1),
    row("2026-12-26T23:30:00Z", 1, "accept", "review", 60, 1), // in Berlin schon der 27.
    row("2026-12-28T10:00:00Z", 1, "done", "merged"),
    row("2026-12-28T12:00:00Z", 2, "accept", "review", 60, null),
    row("2026-12-28T13:00:00Z", 3, "build", "failed", 60, 0.5),
    row("2026-12-28T14:00:00Z", 4, "check", "question", 60, 0.5),
    "kaputte Zeile",
    row("2026-12-30T10:00:00Z", 5, "build", "failed"), // Zukunft, zählt nicht
  ].join("\n"), now);
  assert.equal(h.mergedSince, "2026-12-28");
  assert.deepEqual(h.days.map((d) => d.start), ["2026-12-26", "2026-12-27", "2026-12-28", "2026-12-29"]);
  const [a, b, c, d] = h.days;
  assert.deepEqual([a.runs, a.costUsd, a.firstAccepts, a.firstPassed, a.buildMinutes], [2, 3, 1, 0, [60]]);
  assert.deepEqual([b.runs, b.firstAccepts], [1, 0]); // zweite Abnahme derselben Aufgabe
  assert.deepEqual([c.runs, c.failed, c.questions, c.firstAccepts, c.firstPassed], [3, 1, 1, 1, 1]);
  // Vor dem ersten erfassten Merge ist die Zahl unbekannt, nicht null
  assert.deepEqual([a.merged, b.merged, c.merged, d.merged], [null, null, 1, 0]);
  assert.deepEqual([c.leadHours, c.mergeCosts], [[49], [4]]); // 26.12. 09:00 bis 28.12. 10:00
});

test("Verlauf: Wochen beginnen montags und enden mit der laufenden", () => {
  const h = history([row("2026-12-13T10:00:00Z", 1, "check", "approved"), row("2026-12-28T10:00:00Z", 1, "done", "merged")].join("\n"), now);
  assert.deepEqual(h.weeks.map((w) => [w.start, w.runs, w.merged]), [["2026-12-07", 1, null], ["2026-12-14", 0, null], ["2026-12-21", 0, null], ["2026-12-28", 0, 1]]);
});

test("Verlauf: begrenzt auf 30 Tage und 12 Wochen, auch über die Zeitumstellung, und ohne Daten nur heute", () => {
  const spring = history(row("2026-01-01T10:00:00Z", 1, "check", "approved"), Date.parse("2026-04-10T10:00:00Z"));
  assert.equal(spring.days.length, 30);
  assert.equal(new Set(spring.days.map((d) => d.start)).size, 30);
  assert.equal(spring.days.at(-1)!.start, "2026-04-10");
  assert.equal(spring.weeks.length, 12);
  const empty = history("", now);
  assert.deepEqual([empty.days.length, empty.weeks.length, empty.mergedSince], [1, 1, null]);
});
