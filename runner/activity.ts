// Aktivitäten außerhalb der Factory: Rollouts, Wartung, Testläufe auf anderen Rechnern.
// Der andere Rechner meldet Start, Schritt und Ende an POST /api/activity (siehe clients/factory_activity.py).
// Die Factory nimmt nur Text entgegen, sie führt nichts aus und braucht keinen Zugang zum Zielsystem.
// Projektneutral: Welches Projekt was tut, steht allein in der Meldung.

import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readJobFile, redact } from "./main.ts";

export type ActivityState = "running" | "ok" | "failed" | "cancelled";
export type Activity = {
  id: string; project: string; title: string; step: string; state: ActivityState; summary: string;
  startedAt: string; updatedAt: string; finishedAt: string;
  /** So lange darf es still sein, bevor die Konsole warnt */
  ttlSeconds: number;
};

const STATES: ActivityState[] = ["running", "ok", "failed", "cancelled"];
const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const DEFAULT_TTL = 300;
const KEEP = 200;
const KEEP_DAYS = 14;
/** Nach dieser Stille gilt ein Lauf ohne Abschlussmeldung als verloren und verlässt die laufenden */
const LOST_SECONDS = 24 * 3600;
export const ACTIVITY_MAX_BYTES = 8_192;

export const activityFile = (dataDir: string) => join(dataDir, "activities.json");

const clean = (v: unknown, max: number) => redact(String(v).replace(/[\s\x00-\x1f\x7f]+/g, " ").trim()).slice(0, max);

/**
 * Trägt eine Meldung ein. Jede Meldung darf den ganzen Stand enthalten, so schadet es nicht, wenn eine verloren geht.
 * Zeiten setzt die Factory selbst; `elapsedSeconds` gleicht einen verspätet gemeldeten Start aus.
 */
export function applyReport(list: Activity[], report: unknown, now = Date.now()): { list: Activity[]; error?: string; status?: number } {
  const fail = (error: string, status = 400) => ({ list, error, status });
  if (typeof report !== "object" || report === null || Array.isArray(report)) return fail("Meldung ist kein Objekt");
  const r = report as Record<string, unknown>;
  if (typeof r.id !== "string" || !ID_RE.test(r.id)) return fail("id: 8 bis 64 Zeichen aus A-Z, a-z, 0-9, _ und -");
  for (const k of ["project", "title", "step", "summary"]) if (k in r && typeof r[k] !== "string") return fail(`${k}: Text erwartet`);
  if ("state" in r && !STATES.includes(r.state as ActivityState)) return fail(`state: ${STATES.join(", ")}`);
  for (const [k, max] of [["ttlSeconds", 86_400], ["elapsedSeconds", 7 * 86_400]] as const) {
    if (k in r && !(typeof r[k] === "number" && (r[k] as number) >= 0 && (r[k] as number) <= max)) return fail(`${k}: Zahl von 0 bis ${max}`);
  }

  const old = list.find((a) => a.id === r.id);
  const project = "project" in r ? clean(r.project, 80) : old?.project ?? "";
  const title = "title" in r ? clean(r.title, 120) : old?.title ?? "";
  if (!project || !title) return old ? fail("project und title dürfen nicht leer sein") : fail("Unbekannte id, für eine neue Aktivität fehlen project und title", 404);
  // Eine verspätete Zwischenmeldung öffnet einen beendeten Lauf nicht wieder
  if (old?.finishedAt) return { list };

  const at = new Date(now).toISOString();
  const state = (r.state as ActivityState | undefined) ?? "running";
  const next: Activity = {
    id: r.id, project, title, state,
    step: "step" in r ? clean(r.step, 160) : old?.step ?? "",
    summary: "summary" in r ? clean(r.summary, 200) : old?.summary ?? "",
    startedAt: old?.startedAt ?? new Date(now - ((r.elapsedSeconds as number | undefined) ?? 0) * 1000).toISOString(),
    updatedAt: at, finishedAt: state === "running" ? "" : at,
    ttlSeconds: Math.max(60, (r.ttlSeconds as number | undefined) ?? old?.ttlSeconds ?? DEFAULT_TTL),
  };
  const cutoff = now - KEEP_DAYS * 86_400_000;
  return {
    list: [next, ...list.filter((a) => a.id !== r.id && Date.parse(a.updatedAt) >= cutoff)]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, KEEP),
  };
}

export function readActivities(dataDir: string): Activity[] {
  try {
    const list = JSON.parse(readJobFile(activityFile(dataDir), 2_000_000) ?? "[]");
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

export function writeActivities(dataDir: string, list: Activity[]) {
  const path = activityFile(dataDir), tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(list), { mode: 0o600 });
  renameSync(tmp, path);
}

/** Für die Konsole: laufende Aktivitäten und die zuletzt beendeten der letzten 24 Stunden */
export function activityView(list: Activity[], now = Date.now(), max = 5) {
  const quiet = (a: Activity) => (now - Date.parse(a.updatedAt)) / 1000;
  const lost = (a: Activity) => !a.finishedAt && quiet(a) > Math.max(a.ttlSeconds, LOST_SECONDS);
  const running = list.filter((a) => !a.finishedAt && !lost(a))
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
    .map((a) => ({ ...a, stale: quiet(a) > a.ttlSeconds }));
  const recent = list.filter((a) => a.finishedAt ? now - Date.parse(a.finishedAt) <= 86_400_000 : lost(a) && quiet(a) <= 2 * LOST_SECONDS)
    .slice(0, max).map((a) => ({ ...a, state: a.finishedAt ? a.state : "lost" }));
  return { running, recent };
}
