// Verlauf der Kennzahlen je Tag und je Woche, aus metrics.jsonl.
// Reine Funktionen, damit sie ohne Docker und Dateisystem testbar sind.

const DAY = 86400_000;
const round = (n: number, digits: number) => Math.round(n * 10 ** digits) / 10 ** digits;

export function parseMetrics(metrics: string): any[] {
  return metrics.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((r) => r && Number.isFinite(Date.parse(r.t)));
}

const hasIssue = (r: any) => r.repo && r.issue;

function tasksOf(rows: any[]): any[][] {
  const byTask = new Map<string, any[]>();
  for (const r of rows.filter(hasIssue)) {
    const k = `${r.repo}#${r.issue}`, list = byTask.get(k);
    if (list) list.push(r); else byTask.set(k, [r]);
  }
  return [...byTask.values()];
}

/** Je gemergter Aufgabe: Merge-Zeitpunkt, Durchlaufzeit ab dem Start des ersten Laufs, erste Abnahme (null = keine), Rückfragen, Kosten */
export function mergedTasks(rows: any[]) {
  return tasksOf(rows).filter((rs) => rs.some((r) => r.phase === "done")).map((rs) => {
    const done = Math.max(...rs.filter((r) => r.phase === "done").map((r) => Date.parse(r.t)));
    const runs = rs.filter((r) => r.phase !== "done" && Date.parse(r.t) <= done);
    const acc = runs.find((r) => r.phase === "accept");
    return {
      done,
      hours: runs.length ? (done - Math.min(...runs.map((r) => Date.parse(r.t) - (r.seconds ?? 0) * 1000))) / 3600_000 : null,
      firstPass: acc ? acc.status === "review" : null,
      questions: runs.filter((r) => r.status === "question").length,
      cost: runs.reduce((a, r) => a + (typeof r.costUsd === "number" ? r.costUsd : 0), 0),
    };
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
};

const berlin = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" });
const dayOf = (t: number) => berlin.format(t);
const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * DAY).toISOString().slice(0, 10);
const mondayOf = (day: string) => addDays(day, -((new Date(Date.parse(day)).getUTCDay() + 6) % 7));

/**
 * Abschnitte bis heute, der letzte läuft noch. Beginnt frühestens beim ersten Lauf, damit keine leere Zeit davor als Null erscheint.
 * `mergedSince` ist der Tag des ersten erfassten Merges (die Zeile phase "done" gibt es erst seit Ende Dezember 2026).
 */
export function history(metrics: string, now = Date.now(), maxDays = 30, maxWeeks = 12) {
  const rows = parseMetrics(metrics).filter((r) => Date.parse(r.t) <= now);
  const today = dayOf(now);
  const dones = rows.filter((r) => r.phase === "done" && hasIssue(r)).map((r) => dayOf(Date.parse(r.t))).sort();
  const mergedSince = dones[0] ?? null;
  const first = rows.map((r) => dayOf(Date.parse(r.t))).sort()[0] ?? today;
  const merged = mergedTasks(rows);
  const firstAccepts = tasksOf(rows).map((rs) => rs.find((r) => r.phase === "accept")).filter(Boolean);

  const buckets = (keyOf: (day: string) => string, step: number, max: number): Bucket[] => {
    const by = new Map<string, Bucket>();
    const last = keyOf(today), from = [addDays(last, -step * (max - 1)), keyOf(first)].sort()[1];
    for (let start = from; start <= last; start = addDays(start, step)) {
      by.set(start, { start, runs: 0, failed: 0, questions: 0, costUsd: 0, firstAccepts: 0, firstPassed: 0, buildMinutes: [],
        merged: mergedSince && start >= keyOf(mergedSince) ? 0 : null, leadHours: [], mergeCosts: [] });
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
      b.mergeCosts.push(round(m.cost, 2));
    }
    return [...by.values()].map((b) => ({ ...b, costUsd: round(b.costUsd, 2) }));
  };
  return { mergedSince, days: buckets((d) => d, 1, maxDays), weeks: buckets(mondayOf, 7, maxWeeks) };
}
