// Verlauf der Kennzahlen je Tag und je Woche, aus metrics.jsonl, dazu Merges, Fehler und Eingriffe aus GitHub (signals.ts).
// Reine Funktionen, damit sie ohne Docker und Dateisystem testbar sind.

import type { Rollout } from "./rollouts.ts";
import type { Signals } from "./signals.ts";
import { energyByDay, type Energy, type EnergyUse } from "./energy.ts";

const DAY = 86400_000;
const round = (n: number, digits: number) => Math.round(n * 10 ** digits) / 10 ** digits;

export function parseMetrics(metrics: string): any[] {
  return metrics.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((r) => r && Number.isFinite(Date.parse(r.t)));
}

const hasIssue = (r: any) => r.repo && r.issue;
/** Ohne Besitzer: Zieht ein Repo um, gehören die Zeilen davor und danach zur selben Aufgabe */
const taskKey = (r: any) => `${String(r.repo).split("/").pop()!.toLowerCase()}#${r.issue}`;
/** Abnahme-Läufe ohne Urteil, die die Factory von selbst wiederholt */
const NO_VERDICT = new Set(["interrupted", "host-lost", "moved", "limit", "agent-switch", "safety-retry"]);
const firstAccept = (rs: any[]) => rs.find((r) => r.phase === "accept" && !NO_VERDICT.has(r.status));

function tasksOf(rows: any[]): any[][] {
  const byTask = new Map<string, any[]>();
  for (const r of rows.filter(hasIssue)) {
    const k = taskKey(r), list = byTask.get(k);
    if (list) list.push(r); else byTask.set(k, [r]);
  }
  return [...byTask.values()];
}

/**
 * Je gemergter Aufgabe: Merge-Zeitpunkt, Durchlaufzeit ab dem Start des ersten Laufs, erste Abnahme (null = keine), Rückfragen, Kosten aller Läufe samt Nachbesserungen.
 * `merges` aus GitHub ergänzt Merges, zu denen die Zeile "done" fehlt. Beginnen deren Läufe nicht mit Spec oder Prüfung, fehlt der Anfang: Dann bleiben Zeit und Kosten offen.
 */
export function mergedTasks(rows: any[], merges: Signals["merges"] = []) {
  const known = new Map<string, number>(merges.map((m) => [taskKey(m), Date.parse(m.t)]));
  const tasks = new Map(tasksOf(rows).map((rs) => [taskKey(rs[0]), rs]));
  return [...new Set([...tasks.keys(), ...known.keys()])].flatMap((key) => {
    const rs = tasks.get(key) ?? [], dones = rs.filter((r) => r.phase === "done").map((r) => Date.parse(r.t));
    if (!dones.length && !known.has(key)) return [];
    const done = dones.length ? Math.max(...dones) : known.get(key)!;
    const runs = rs.filter((r) => r.phase !== "done" && Date.parse(r.t) <= done);
    const acc = firstAccept(runs), whole = runs.length > 0 && (dones.length > 0 || ["spec", "check"].includes(runs[0].phase));
    return [{
      done,
      hours: whole ? (done - Math.min(...runs.map((r) => Date.parse(r.t) - (r.seconds ?? 0) * 1000))) / 3600_000 : null,
      firstPass: acc ? acc.status === "review" : null,
      questions: runs.filter((r) => r.status === "question").length,
      cost: whole || dones.length ? runs.reduce((a, r) => a + (typeof r.costUsd === "number" ? r.costUsd : 0), 0) : null,
      /** Läufe über eine Minute ohne Kostenangabe, etwa nach dem Zeitlimit. Die Kosten sind dann eine Untergrenze. */
      uncosted: runs.filter((r) => typeof r.costUsd !== "number" && r.phase !== "merge" && r.mode !== "merge" && r.seconds > 60).length,
    }];
  });
}

export type Bucket = {
  /** Erster Tag des Abschnitts, JJJJ-MM-TT in Berliner Zeit */
  start: string;
  runs: number; failed: number; questions: number; costUsd: number;
  /** Aufgaben, deren erste Abnahme in den Abschnitt fiel, auch noch nicht gemergte */
  firstAccepts: number; firstPassed: number;
  /** Dauer jeder erfolgreichen Umsetzung */
  buildMinutes: number[];
  /** null: Merges wurden damals noch nicht erfasst */
  merged: number | null;
  /** Durchlaufzeit und Kosten jeder gemergten Aufgabe */
  leadHours: number[]; mergeCosts: number[];
  /** Läufe gemergter Aufgaben ohne Kostenangabe */
  uncostedRuns: number;
  /** Nach der Abnahme gemeldet, siehe defectKind in signals.ts. null: GitHub noch nicht abgefragt */
  defects: { bug: number; suite: number; followup: number } | null;
  /** Eingriffe des Menschen. null: GitHub noch nicht abgefragt */
  interventions: number | null;
  /** Strom am Messpunkt, für alles, was dort hängt. null: nichts gemessen */
  energy: EnergyUse | null;
  kpi: Kpi;
};
/** Die fünf Kernzahlen eines Abschnitts. null = keine Grundlage, etwa keine gemergte Aufgabe. */
export type Kpi = {
  firstPassPct: number | null; defectsPerMerge: number | null; interventionsPerMerge: number | null;
  costPerMerge: number | null; leadMedian: number | null; leadP90: number | null;
};

/** Nächster Rang: 90 % der Werte liegen höchstens so hoch. Unter zehn Werten ist das der größte. */
export function quantile(values: number[], q: number): number | null {
  const s = [...values].sort((a, b) => a - b);
  return s.length ? s[Math.ceil(q * s.length) - 1] : null;
}
export function median(values: number[]): number | null {
  const s = [...values].sort((a, b) => a - b), m = s.length >> 1;
  return !s.length ? null : s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function kpiOf(b: Omit<Bucket, "kpi">): Kpi {
  const perMerge = (n: number | null, digits: number) => n === null || !b.merged ? null : round(n / b.merged, digits);
  const lead = median(b.leadHours);
  return {
    firstPassPct: b.firstAccepts ? Math.round((100 * b.firstPassed) / b.firstAccepts) : null,
    defectsPerMerge: perMerge(b.defects && b.defects.bug + b.defects.suite + b.defects.followup, 2),
    interventionsPerMerge: perMerge(b.interventions, 2),
    costPerMerge: b.mergeCosts.length ? round(b.mergeCosts.reduce((x, y) => x + y, 0) / b.mergeCosts.length, 2) : null,
    leadMedian: lead === null ? null : round(lead, 1), leadP90: quantile(b.leadHours, 0.9),
  };
}

const berlin = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" });
const dayOf = (t: number) => berlin.format(t);
const clockOf = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit" });
/** Anteil des Tages, der in Berlin schon vergangen ist, 0 bis 1 */
const dayPart = (t: number) => { const [h, m] = clockOf.format(t).split(":").map(Number); return (h + m / 60) / 24; };
const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * DAY).toISOString().slice(0, 10);
const mondayOf = (day: string) => addDays(day, -((new Date(Date.parse(day)).getUTCDay() + 6) % 7));

/**
 * Abschnitte bis heute, der letzte läuft noch. Beginnt frühestens beim ersten Lauf, damit keine leere Zeit davor als Null erscheint.
 * `mergedSince` ist der Tag des ersten bekannten Merges. Ohne `signals` kennt der Verlauf nur die Zeilen phase "done", die es erst seit Ende Dezember 2026 gibt.
 * `rollouts` nennt, wann welche Verbesserung der Factory eingespielt wurde, `energy` die gemeldeten Zählerstände.
 */
export function history(metrics: string, now = Date.now(), { signals = null, rollouts = [], energy = null }: { signals?: Signals | null; rollouts?: Rollout[]; energy?: Energy | null } = {}) {
  const maxDays = 30, maxWeeks = 12;
  const rows = parseMetrics(metrics).filter((r) => Date.parse(r.t) <= now);
  const today = dayOf(now);
  const merged = mergedTasks(rows, signals?.merges.filter((m) => Date.parse(m.t) <= now));
  const mergedSince = merged.map((m) => dayOf(m.done)).sort()[0] ?? null;
  const first = rows.map((r) => dayOf(Date.parse(r.t))).sort()[0] ?? today;
  const readings = (energy?.readings ?? []).filter(([t]) => t <= now), power = energyByDay(readings, dayOf);
  const firstAccepts = tasksOf(rows).map(firstAccept).filter(Boolean);

  const buckets = (keyOf: (day: string) => string, step: number, max: number): Bucket[] => {
    const by = new Map<string, Omit<Bucket, "kpi">>();
    const last = keyOf(today), from = [addDays(last, -step * (max - 1)), keyOf(first)].sort()[1];
    for (let start = from; start <= last; start = addDays(start, step)) {
      by.set(start, { start, runs: 0, failed: 0, questions: 0, costUsd: 0, firstAccepts: 0, firstPassed: 0, buildMinutes: [],
        merged: mergedSince && start >= keyOf(mergedSince) ? 0 : null, leadHours: [], mergeCosts: [], uncostedRuns: 0,
        defects: signals && { bug: 0, suite: 0, followup: 0 }, interventions: signals && 0, energy: null });
    }
    const at = (t: number) => by.get(keyOf(dayOf(t)));
    for (const r of rows) {
      const b = at(Date.parse(r.t));
      if (!b || r.phase === "done") continue;
      b.runs++;
      if (r.status === "failed") b.failed++;
      if (r.status === "question") b.questions++;
      if (typeof r.costUsd === "number") b.costUsd += r.costUsd;
      if (r.phase === "build" && r.status === "accepting" && r.seconds) b.buildMinutes.push(Math.round(r.seconds / 60));
    }
    for (const r of firstAccepts) {
      const b = at(Date.parse(r.t));
      if (b) { b.firstAccepts++; if (r.status === "review") b.firstPassed++; }
    }
    for (const m of merged) {
      const b = at(m.done);
      if (!b) continue;
      b.merged = (b.merged ?? 0) + 1;
      if (m.hours !== null) b.leadHours.push(round(m.hours, 1));
      if (m.cost !== null) { b.mergeCosts.push(round(m.cost, 2)); b.uncostedRuns += m.uncosted; }
    }
    for (const d of signals?.defects ?? []) { const b = at(Date.parse(d.t)); if (b?.defects) b.defects[d.kind]++; }
    for (const i of signals?.interventions ?? []) { const b = at(Date.parse(i.t)); if (b) b.interventions!++; }
    for (const [day, e] of power) {
      const b = by.get(keyOf(day));
      if (b) b.energy = { kwh: (b.energy?.kwh ?? 0) + e.kwh, hours: (b.energy?.hours ?? 0) + e.hours };
    }
    return [...by.values()].map((b) => ({ ...b, costUsd: round(b.costUsd, 2), energy: b.energy && { kwh: round(b.energy.kwh, 2), hours: round(b.energy.hours, 1) }, kpi: kpiOf(b) }));
  };
  const weeks = buckets(mondayOf, 7, maxWeeks);
  const shown = rollouts.filter((r) => Date.parse(r.at) <= now && dayOf(Date.parse(r.at)) >= weeks[0].start)
    .map((r) => { const t = Date.parse(r.at), day = dayOf(t); return { ...r, day, part: round(dayPart(t), 2) }; });
  const last = readings.at(-1);
  return { mergedSince, energy: last ? { label: energy!.label, lastAt: new Date(last[0]).toISOString() } : null, signals: !!signals, rollouts: shown, days: buckets((d) => d, 1, maxDays), weeks };
}
