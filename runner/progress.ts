// Software Factory – Fortschritt eines laufenden Issues
// Schätzt, wie weit ein Issue über alle Phasen (Prüfung → Design → Umsetzung → Abnahme) ist und wie lange es noch dauert.
// Signale: abgehakte Aufgaben in tasks.md (nur Umsetzung), sonst Laufzeit im Vergleich zur üblichen Dauer der Phase
// aus metrics.jsonl. Reine Funktionen, damit sie ohne Docker und Dateisystem testbar sind.

import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { readJobFile } from "./main.ts";
import { SPEC_DIRS, SPEC_DIR_RE } from "./specdir.ts";

export type ProgressPhase = "spec" | "check" | "design" | "build" | "accept";

/** Übliche Dauer in Sekunden, solange es noch keine Laufhistorie gibt */
export const DEFAULT_SECONDS: Record<ProgressPhase, number> = { spec: 10 * 60, check: 6 * 60, design: 10 * 60, build: 35 * 60, accept: 10 * 60 };
/** Ab so vielen beendeten Läufen einer Phase gilt deren Dauer als belastbar und es gibt eine Restzeit in Minuten */
export const MIN_SAMPLES = 5;
/** Zeitbasierte Schätzung bleibt darunter, solange die Phase läuft */
const TIME_CAP = 0.9;

export type PhaseStat = { seconds: number; samples: number };

/** Median der Dauer je Phase aus metrics.jsonl (nur Läufe mit Ergebnis, die letzten 30 je Phase). */
export function phaseDurations(metrics: string): Record<ProgressPhase, PhaseStat> {
  const by: Record<string, number[]> = { spec: [], check: [], design: [], build: [], accept: [] };
  for (const line of metrics.split("\n")) {
    let r: any;
    try { r = JSON.parse(line); } catch { continue; }
    if (!r || !(r.phase in by) || r.status === "failed" || r.status === "host-lost" || r.status === "moved" || !Number.isFinite(r.seconds) || r.seconds <= 0) continue;
    by[r.phase].push(r.seconds);
  }
  const out = {} as Record<ProgressPhase, PhaseStat>;
  for (const p of Object.keys(DEFAULT_SECONDS) as ProgressPhase[]) {
    const xs = by[p].slice(-30).sort((a, b) => a - b);
    const median = xs.length ? (xs.length % 2 ? xs[(xs.length - 1) / 2] : (xs[xs.length / 2 - 1] + xs[xs.length / 2]) / 2) : DEFAULT_SECONDS[p];
    out[p] = { seconds: Math.round(median), samples: xs.length };
  }
  return out;
}

export type Task = { text: string; done: boolean; human: boolean; level: number };

/** Checkboxen aus tasks.md. Aufgaben mit „(Mensch)“ erledigt die Factory nicht, sie zählen nicht mit. */
export function parseTasks(md: string): Task[] {
  const tasks: Task[] = [];
  for (const line of md.split("\n")) {
    const m = line.match(/^(\s*)[-*+]\s+\[([ xX])\]\s+(.*)$/);
    if (!m) continue;
    const text = m[3].replace(/_Anforderungen?:[^_]*_/gi, "").replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
    tasks.push({ text: text.slice(0, 200), done: m[2] !== " ", human: /\(Mensch\)/i.test(m[3]), level: Math.min(3, Math.floor(m[1].replace(/\t/g, "  ").length / 2)) });
  }
  return tasks;
}

/**
 * Welche tasks.md der Job gerade abarbeitet. Der Build-Agent liest und hakt sie ab, daher steht der Pfad in seinem
 * claude.jsonl. Gilt die zuletzt genannte, ohne Treffer null.
 */
export function tasksPathFromStream(stream: string): string | null {
  let found: string | null = null;
  const re = new RegExp(`${SPEC_DIR_RE}/specs/[A-Za-z0-9._-]+/tasks\\.md`, "g");
  for (const line of stream.split("\n")) {
    if (!line.includes("tasks.md") || !line.includes('"tool_use"')) continue;
    for (const m of line.matchAll(re)) found = m[0];
  }
  return found;
}

export type JobProgress = {
  percent: number;                 // 0–99 über alle Phasen
  phases: { key: ProgressPhase; weight: number; fill: number; current: boolean }[];
  basis: "tasks" | "time";
  remainingMinutes: number | null; // null = noch keine belastbare Schätzung
  overdue: boolean;                // Phase läuft deutlich länger als üblich
  usualMinutes: number;            // übliche Dauer der aktuellen Phase
  tasks: { file: string; done: number; total: number; current: string | null; items: Task[] } | null;
};

/**
 * Fortschritt eines laufenden Jobs.
 * Gewichte der Phasen = übliche Dauer. Umsetzung mit tasks.md: Anteil abgehakter Aufgaben. Sonst Laufzeit/übliche Dauer, gedeckelt bei 90 %.
 * Restzeit: in der Umsetzung Tempo der erledigten Aufgaben, sonst übliche Dauer minus Laufzeit, plus die folgenden Phasen.
 */
export function estimateProgress(opts: {
  phase: ProgressPhase; mode?: string; elapsedSeconds: number; stats: Record<ProgressPhase, PhaseStat>;
  designPhase?: boolean; tasks?: Task[] | null; tasksFile?: string;
}): JobProgress {
  // Nach der Spec wartet das Issue auf den Menschen, darum zählt sie für sich
  const order: ProgressPhase[] = opts.phase === "spec" ? ["spec"] : opts.designPhase === false ? ["check", "build", "accept"] : ["check", "design", "build", "accept"];
  const stats = { ...opts.stats };
  // Ohne eigene Design-Phase plant der Bau-Lauf mit, die Design-Zeit steckt dann in „build“.
  const idx = Math.max(0, order.indexOf(opts.phase));
  const total = order.reduce((a, p) => a + stats[p].seconds, 0) || 1;
  const elapsed = Math.max(0, opts.elapsedSeconds);
  const usual = stats[opts.phase]?.seconds ?? DEFAULT_SECONDS[opts.phase];

  const counted = (opts.tasks ?? []).filter((t) => !t.human);
  const done = counted.filter((t) => t.done).length;
  // Nach einer Rückgabe aus der Abnahme oder bei einem Konflikt ist tasks.md schon fertig abgehakt: dann zählt die Zeit
  const useTasks = opts.phase === "build" && counted.length > 0 && done < counted.length && !["rework", "change-request", "merge", "conflict"].includes(opts.mode ?? "");

  let fill: number;
  let phaseRemaining: number | null;
  let overdue = false;
  if (useTasks) {
    fill = done / counted.length;
    phaseRemaining = done > 0 ? (elapsed / done) * (counted.length - done) : stats.build.samples >= MIN_SAMPLES ? Math.max(usual - elapsed, 60) : null;
  } else {
    fill = Math.min(TIME_CAP, elapsed / usual);
    overdue = elapsed > usual * 1.5 && elapsed - usual > 3 * 60;
    phaseRemaining = stats[opts.phase].samples >= MIN_SAMPLES && !overdue ? Math.max(usual - elapsed, 60) : null;
  }
  const later = order.slice(idx + 1).reduce((a, p) => a + stats[p].seconds, 0);
  const remaining = phaseRemaining === null ? null : Math.round((phaseRemaining + later) / 60);

  const phases = order.map((key, i) => ({
    key, weight: Math.round((stats[key].seconds / total) * 1000) / 10,
    fill: i < idx ? 1 : i === idx ? Math.round(fill * 100) / 100 : 0, current: i === idx,
  }));
  const before = order.slice(0, idx).reduce((a, p) => a + stats[p].seconds, 0);
  const percent = Math.min(99, Math.round(((before + stats[opts.phase].seconds * fill) / total) * 100));

  const tasks = opts.tasks && opts.tasks.length && opts.phase === "build" ? {
    file: opts.tasksFile ?? "tasks.md", done, total: counted.length,
    current: counted.find((t) => !t.done)?.text ?? null, items: opts.tasks.slice(0, 60),
  } : null;
  return { percent, phases, basis: useTasks ? "tasks" : "time", remainingMinutes: remaining, overdue, usualMinutes: Math.round(usual / 60), tasks };
}

/** Liest tasks.md eines laufenden Jobs aus seinem Arbeitsordner (Repo unter <jobDir>/repo). */
export function jobTasks(dir: string, issue: number, stream: string): { file: string; tasks: Task[] } | null {
  const repo = join(dir, "repo");
  const seen = tasksPathFromStream(stream);
  const candidates = seen ? [seen] : SPEC_DIRS.map((d) => `${d}/specs/bug-${issue}/tasks.md`);
  let rel = candidates.find((f) => existsSync(join(repo, f)));
  if (!rel) {
    // Letzter Ausweg: genau eine tasks.md mit offenen Aufgaben im Repo
    const list = (dir: string) => { try { return readdirSync(join(repo, dir, "specs")).map((d) => `${dir}/specs/${d}/tasks.md`); } catch { return []; } };
    const open = SPEC_DIRS.flatMap(list)
      .filter((f) => { try { return statSync(join(repo, f)).isFile() && parseTasks(readJobFile(join(repo, f), 200_000) ?? "").some((t) => !t.done && !t.human); } catch { return false; } });
    if (open.length === 1) rel = open[0];
  }
  if (!rel) return null;
  // Nur Dateien innerhalb des Repos lesen, auch wenn ein Ordner darin ein Symlink ist
  try { const root = realpathSync(repo), real = realpathSync(join(repo, rel)); if (!real.startsWith(root + sep)) return null; } catch { return null; }
  const md = readJobFile(join(repo, rel), 200_000);
  return md === null ? null : { file: rel, tasks: parseTasks(md) };
}
