// Software Factory – Konsole
// Kleine Weboberfläche im Heimnetz: Übersicht, Team und Modelle, Betrieb, Zugänge.
// Schreibt nur /etc/software-factory/config.json (mit Sicherung). Der Runner liest die Datei
// bei jedem Durchlauf neu, ein Neustart ist nicht nötig.
// Login per HTTP Basic Auth: Nutzer "factory", Passwort aus config.console.password.

import { readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { dirname, basename, join } from "node:path";
import { timingSafeEqual } from "node:crypto";
import {
  CONFIG_PATH, NIGHTLY_DIR, NIGHTLY_LABEL, STATUS, STEPS, consoleState, nightlyFile, appSlug, factoryLogin, gh, jobDir, listContainers, loadConfig, modelFor,
  pickAgent, readJobFile, readJobJson, redact, usesOpenAI, type Config, type Phase,
} from "./main.ts";
import { FAMILIES, FAMILY_LABEL, configWarnings, keySpendThisMonth, openaiOf, parseModel, plusBlocked, plusLoginExists, readState } from "./openai.ts";
import { ICON_32, ICON_180 } from "./icon.ts";
import { PLAN_FILE, progress } from "./plan.ts";
import { estimateProgress, jobTasks, phaseDurations } from "./progress.ts";
import { ROLLOUT_AT, autoRolloutOff, nextRollout, validTime } from "./limits.ts";
import { AUTO_ROLES, MAX_RUNS_PER_DAY, automationOf, listed } from "./automation.ts";
import { autoMergeJobs, setAutoMergeJobs } from "./automerge.ts";
import { STUCK, nextUp, stageName, treeView, yourTurn, type Job } from "./planview.ts";
import { LEAD_NAME, leadActive } from "./lead.ts";
import { isMaintenanceText, maintenanceOf, maintenanceView, setMaintenance } from "./maintenance.ts";
import { flagsOf, setFlag, validDay } from "./schedule.ts";
import { stepBuilt, stepKey } from "./picks.ts";
import { suiteFile } from "./suite.ts";
import { PAGE } from "./page.ts";
import { TEAM } from "./team.ts";
import { history, median, mergedTasks, parseMetrics } from "./history.ts";
import { rollouts } from "./rollouts.ts";
import { applyReading, readEnergy, writeEnergy } from "./energy.ts";
import { readSignals, type Signals } from "./signals.ts";
import { lastReport } from "./improve.ts";
import { monthlyTokens } from "./usage.ts";
import { ACTIVITY_MAX_BYTES, activityView, applyReport, readActivities, writeActivities } from "./activity.ts";
import { hostsView, workerJobs } from "./workers.ts";
import type { ConsoleIssue, NightlyIssue, PlanInfo } from "./main.ts";

export const ROLES: { key: Phase | "improve"; name: string; person: string; what: string }[] = [
  { key: "spec", name: "Spec", person: TEAM.spec, what: "Schreibt requirements.md für ausgewählte Plan-Schritte ohne Issue" },
  { key: "check", name: "Prüfung", person: TEAM.check, what: "Liest requirements.md, stellt Rückfragen, schreibt Testszenarien" },
  { key: "design", name: "Design", person: TEAM.design, what: "Schreibt design.md und tasks.md" },
  { key: "build", name: "Umsetzung", person: TEAM.build, what: "Arbeitet tasks.md ab, schreibt Code und Tests" },
  { key: "accept", name: "Abnahme", person: TEAM.accept, what: "Prüft unabhängig jedes Kriterium" },
  { key: "improve", name: "Verbesserung", person: TEAM.improve, what: "Wertet täglich die Zahlen aus und schlägt Verbesserungen an der Factory vor" },
];
export const MODEL_CHOICES: { value: string; label: string }[] = [
  { value: "claude-opus-5-6", label: "Opus 5.6" },
  { value: "claude-fable-5-2", label: "Fable 5.2" },
  { value: "claude-sonnet-5-6", label: "Sonnet 5.6" },
  { value: "claude-haiku-5-5", label: "Haiku 5.5" },
];
// OpenAI über Codex CLI: immer die neueste Version der Familie (siehe openai.ts)
export const OPENAI_CHOICES: { value: string; label: string }[] = FAMILIES.map((f) => ({ value: `openai:${f}`, label: `OpenAI ${FAMILY_LABEL[f]}` }));
// Kurznamen ohne feste Version: weiter gültig, in der Auswahl nur sichtbar, solange sie eingestellt sind
export const MODEL_ALIASES: { value: string; label: string }[] = [
  { value: "opus", label: "Opus (neueste)" },
  { value: "sonnet", label: "Sonnet (neueste)" },
  { value: "haiku", label: "Haiku (neueste)" },
];

// ---------- Einstellungen prüfen und schreiben ----------

const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9.\-_\[\]]{1,63}$/;
/** Claude-Name oder openai:<familie>/openai:gpt-… ; Unbekanntes mit openai: wird abgelehnt statt still auf Claude zu fallen */
const validModel = (m: string) => (m.toLowerCase().startsWith("openai:") ? parseModel(m).provider === "openai" : MODEL_RE.test(m));
const int = (v: unknown, min: number, max: number) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

/** Übernimmt nur erlaubte Felder aus `update` in eine Kopie von `current`. Liefert Fehler statt zu raten. */
export function applyConfigUpdate(current: Record<string, any>, update: Record<string, any>): { config: Record<string, any>; errors: string[] } {
  const next = structuredClone(current);
  const errors: string[] = [];
  const known = new Set(["model", "models", "designPhase", "designGate", "maxParallel", "jobTimeoutMinutes", "containerMemory", "pollSeconds", "maxReworks", "rolloutAt", "improveAt", "automation", "leads", "workers"]);
  for (const k of Object.keys(update)) if (!known.has(k)) errors.push(`Feld ${k} kann hier nicht geändert werden`);

  if ("model" in update) {
    if (typeof update.model === "string" && validModel(update.model)) next.model = update.model;
    else errors.push("Standardmodell: ungültiger Name");
  }
  if ("models" in update) {
    if (typeof update.models !== "object" || update.models === null) errors.push("Modelle pro Rolle: ungültig");
    else {
      next.models = { ...(next.models ?? {}) };
      for (const [role, m] of Object.entries(update.models)) {
        if (!ROLES.some((r) => r.key === role)) { errors.push(`Unbekannte Rolle ${role}`); continue; }
        if (m === "" || m === null) delete next.models[role];
        else if (typeof m === "string" && validModel(m)) next.models[role] = m;
        else errors.push(`Modell für ${role}: ungültiger Name`);
      }
    }
  }
  if ("designPhase" in update) {
    if (typeof update.designPhase === "boolean") next.designPhase = update.designPhase; else errors.push("Design als eigener Lauf: ja oder nein");
  }
  if ("designGate" in update) {
    if (["spec", "always", "never"].includes(update.designGate)) next.designGate = update.designGate; else errors.push("Design-Freigabe: spec, always oder never");
  }
  const ints: [string, number, number, string][] = [
    ["maxParallel", 1, 8, "Gleichzeitige Läufe"], ["jobTimeoutMinutes", 10, 480, "Zeitlimit pro Lauf (Minuten)"],
    ["pollSeconds", 15, 600, "Abfrage-Intervall (Sekunden)"], ["maxReworks", 0, 5, "Rückgaben aus der Abnahme"],
  ];
  for (const [k, min, max, label] of ints) {
    if (k in update) { if (int(update[k], min, max)) next[k] = update[k]; else errors.push(`${label}: ganze Zahl von ${min} bis ${max}`); }
  }
  if ("automation" in update) {
    const u = update.automation;
    if (typeof u !== "object" || u === null || Array.isArray(u)) errors.push("Automatik: ungültig");
    else {
      const a: Record<string, any> = { ...(next.automation ?? {}) };
      const allowed = new Set(["mode", "roles", "merge", "maxRunsPerDay", "maxCostPerDay", "paused", "leadRepos", "mergeRepos"]);
      for (const k of Object.keys(u)) if (!allowed.has(k)) errors.push(`Automatik: Feld ${k} unbekannt`);
      if ("mode" in u) { if (["auto", "individual"].includes(u.mode)) a.mode = u.mode; else errors.push("Automatik: Modus auto oder individual"); }
      if ("roles" in u) {
        if (typeof u.roles !== "object" || u.roles === null) errors.push("Automatik pro Rolle: ungültig");
        else {
          a.roles = { ...(a.roles ?? {}) };
          for (const [role, v] of Object.entries(u.roles)) {
            if (!AUTO_ROLES.includes(role as any)) errors.push(`Automatik: unbekannte Rolle ${role}`);
            else if (v === "auto" || v === "approve") a.roles[role] = v;
            else errors.push(`Automatik für ${role}: auto oder approve`);
          }
        }
      }
      if ("merge" in u) { if (["auto", "approve"].includes(u.merge)) a.merge = u.merge; else errors.push("Merge: auto oder approve"); }
      if ("maxRunsPerDay" in u) { if (int(u.maxRunsPerDay, 1, MAX_RUNS_PER_DAY)) a.maxRunsPerDay = u.maxRunsPerDay; else errors.push(`Läufe in 24 Stunden: ganze Zahl von 1 bis ${MAX_RUNS_PER_DAY}`); }
      if ("maxCostPerDay" in u) {
        if (typeof u.maxCostPerDay === "number" && Number.isFinite(u.maxCostPerDay) && u.maxCostPerDay >= 1 && u.maxCostPerDay <= 1000) a.maxCostPerDay = u.maxCostPerDay;
        else errors.push("Kostenbremse in 24 Stunden: Zahl von 1 bis 1000");
      }
      if ("paused" in u) { if (typeof u.paused === "boolean") a.paused = u.paused; else errors.push("Not-Aus: an oder aus"); }
      for (const [k, label] of [["leadRepos", "Projektleiter"], ["mergeRepos", "Automerge-Vorgabe"]]) {
        if (!(k in u)) continue;
        if (Array.isArray(u[k]) && u[k].every((r: unknown) => typeof r === "string" && listed(next.repos, r))) a[k] = [...new Set(u[k])];
        else errors.push(`${label}: nur angebundene Projekte`);
      }
      // Namen aus der Zeit des Nachtbetriebs, haben keine Wirkung mehr
      delete a.maxRunsPerNight; delete a.maxCostPerNight; delete a.scope; delete a.window;
      next.automation = a;
    }
  }
  if ("leads" in update) {
    if (typeof update.leads !== "object" || update.leads === null || Array.isArray(update.leads)) errors.push("Projektleiter: ungültig");
    else {
      next.leads = { ...(next.leads ?? {}) };
      for (const [repo, l] of Object.entries(update.leads as Record<string, any>)) {
        if (!listed(next.repos, repo)) { errors.push(`Projektleiter: ${repo} ist nicht angebunden`); continue; }
        if (l?.provider !== "claude") { errors.push("Projektleiter: Eingerichtet ist bisher nur Claude"); continue; }
        const chatUrl = typeof l.chatUrl === "string" ? l.chatUrl.trim() : "";
        if (chatUrl && !/^https:\/\/[^\s"'<>]{3,500}$/.test(chatUrl)) { errors.push("Link zum Chat: muss mit https:// beginnen"); continue; }
        next.leads[repo] = { provider: "claude", ...(chatUrl ? { chatUrl } : {}) };
      }
    }
  }
  if ("workers" in update) {
    // Anlegen, Adresse und Projekte nur auf dem Server (docs/zuarbeiter.md), hier nur An- und Abmelden und die Plätze
    if (typeof update.workers !== "object" || update.workers === null || Array.isArray(update.workers)) errors.push("Zuarbeiter: ungültig");
    else for (const [name, u] of Object.entries(update.workers as Record<string, any>)) {
      const w = (Array.isArray(next.workers) ? next.workers : []).find((x: any) => x?.name === name);
      if (!w) { errors.push(`Zuarbeiter ${name} ist nicht eingerichtet`); continue; }
      if (typeof u?.enabled === "boolean") w.enabled = u.enabled; else errors.push(`${name}: Aufträge annehmen ja oder nein`);
      if (int(u?.slots, 0, 8)) w.slots = u.slots; else errors.push(`Plätze auf ${name}: ganze Zahl von 0 bis 8`);
    }
  }
  if ("rolloutAt" in update) {
    if (validTime(update.rolloutAt)) next.rolloutAt = update.rolloutAt; else errors.push("Updates der Factory: Uhrzeit wie 07:00");
  }
  if ("improveAt" in update) {
    if (update.improveAt === "" || validTime(update.improveAt)) next.improve = { ...(next.improve ?? {}), at: update.improveAt };
    else errors.push("Tägliche Auswertung: Uhrzeit wie 05:00, leer = aus");
  }
  if ("containerMemory" in update) {
    if (typeof update.containerMemory === "string" && /^\d{1,3}(m|g)$/.test(update.containerMemory)) next.containerMemory = update.containerMemory;
    else errors.push("Speicher pro Lauf: z. B. 3g oder 2048m");
  }
  return { config: next, errors };
}

/** Schreibt die Config atomar mit Rechten 600 und hält die letzten 10 Sicherungen. */
export function writeConfig(path: string, config: Record<string, any>, now = new Date()) {
  const dir = dirname(path), base = basename(path);
  const backup = join(dir, `${base}.bak-${now.toISOString().replace(/[:.]/g, "-")}`);
  writeFileSync(backup, readFileSync(path)); chmodSync(backup, 0o600);
  const tmp = join(dir, `.${base}.tmp`);
  writeFileSync(tmp, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, path);
  const backups = readdirSync(dir).filter((f) => f.startsWith(`${base}.bak-`)).sort();
  for (const old of backups.slice(0, Math.max(0, backups.length - 10))) rmSync(join(dir, old));
}

/** Config ohne Passwörter, für die Anzeige */
export function publicConfig(c: Record<string, any>) {
  const out = structuredClone(c);
  if (out.preview?.password) out.preview.password = "***";
  if (out.console?.password) out.console.password = "***";
  if (out.console?.statusToken) out.console.statusToken = "***";
  if (out.console?.activityToken) out.console.activityToken = "***";
  return out;
}

// ---------- Kennzahlen ----------

export function weekStats(metrics: string, now = Date.now()) {
  const cutoff = now - 7 * 86400_000;
  const runs = metrics.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter((r) => r && r.phase !== "done" && Date.parse(r.t) >= cutoff);
  const accepts = runs.filter((r) => r.phase === "accept");
  const builds = runs.filter((r) => r.phase === "build" && r.status === "accepting" && r.seconds);
  return {
    runs: runs.length,
    toReview: accepts.filter((r) => r.status === "review").length,
    acceptPassed: accepts.filter((r) => r.status === "review").length,
    acceptTotal: accepts.length,
    questions: runs.filter((r) => r.status === "question").length,
    failed: runs.filter((r) => r.status === "failed").length,
    buildMinutesAvg: builds.length ? Math.round(builds.reduce((a, r) => a + r.seconds, 0) / builds.length / 60) : null,
    costUsd: Math.round(runs.reduce((a, r) => a + (r.costUsd ?? 0), 0) * 100) / 100,
  };
}

/**
 * Fluss-Kennzahlen je Aufgabe (Repo + Issue) über `days` Tage, gezählt ab dem Merge (Zeile phase "done" in metrics.jsonl):
 * Durchlaufzeit vom Start des ersten Laufs bis zum Merge, Anteil der Aufgaben, deren erste Abnahme bestand,
 * Rückfragen je Aufgabe und rechnerische Kosten je gemergter Aufgabe. Grundlage, um Änderungen an Playbook oder Modell zu bewerten.
 */
export function flowStats(metrics: string, now = Date.now(), days = 30, merges: Signals["merges"] = []) {
  const cutoff = now - days * 86400_000;
  const merged = mergedTasks(parseMetrics(metrics), merges).filter((m) => m.done >= cutoff && m.done <= now);
  const hours = merged.flatMap((m) => m.hours ?? []);
  const withAccept = merged.filter((m) => m.firstPass !== null).length, firstPass = merged.filter((m) => m.firstPass).length;
  const questions = merged.reduce((a, m) => a + m.questions, 0), costs = merged.flatMap((m) => m.cost ?? []);
  const lead = median(hours);
  return {
    days, merged: merged.length,
    leadHoursMedian: lead === null ? null : Math.round(lead * 10) / 10,
    firstPass, withAccept,
    questionsPerTask: merged.length ? Math.round((questions / merged.length) * 10) / 10 : null,
    costPerMerge: costs.length ? Math.round((costs.reduce((a, c) => a + c, 0) / costs.length) * 100) / 100 : null,
  };
}

/** Was ein laufender Job zuletzt getan hat, aus seinem claude.jsonl (stream-json von Claude Code). Neueste Schritte zuerst. */
export function jobActivity(stream: string, n = 15) {
  const steps: { kind: "tool" | "note"; tool?: string; text: string }[] = [];
  const edited = new Set<string>();
  let toolCalls = 0;
  for (const line of stream.split("\n")) {
    let ev: any;
    try { ev = JSON.parse(line); } catch { continue; }
    if (ev?.type !== "assistant" || !Array.isArray(ev.message?.content)) continue;
    for (const c of ev.message.content) {
      if (c?.type === "tool_use") {
        toolCalls++;
        const i = c.input ?? {};
        if (["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(c.name) && typeof i.file_path === "string") edited.add(i.file_path);
        const target = i.command ?? i.file_path ?? i.pattern ?? i.url ?? i.description ?? i.prompt ?? "";
        steps.push({ kind: "tool", tool: String(c.name ?? "?"), text: redact(String(target).replace(/\s+/g, " ").trim().slice(0, 160)) });
      } else if (c?.type === "text" && typeof c.text === "string" && c.text.trim()) {
        steps.push({ kind: "note", text: redact(c.text.replace(/\s+/g, " ").trim().slice(0, 200)) });
      }
    }
  }
  return { toolCalls, edited: edited.size, steps: steps.slice(-n).reverse() };
}

// ---------- Lange Testreihen ----------

/** Älter als das ist der letzte Start eines täglichen Laufs verdächtig (Cron aus, Server war aus). */
export const NIGHTLY_STALE_HOURS = 26;

/**
 * Letzte lange Testreihe je Repo: von der Factory selbst (suite.ts), sonst aus der Status-Datei eines Cronjobs.
 * Dazu die offenen Issues mit Label "nightly". Ein Repo ohne beides erscheint nicht.
 */
export function nightlyView(dir: string, repos: string[], issues: Map<string, NightlyIssue[]>, now = Date.now(), dataDir = "") {
  const out = [];
  for (const repo of repos) {
    const raw = (dataDir ? readJobFile(suiteFile(dataDir, repo), 20_000) : null) ?? readJobFile(nightlyFile(dir, repo), 20_000);
    if (raw === null) continue;
    let s: any = null;
    try { s = JSON.parse(raw); } catch {}
    const repoUrl = `https://github.com/${repo}`;
    const open = (issues.get(repo) ?? []).map((i) => ({ number: Number(i.number) || 0, title: String(i.title ?? ""), url: String(i.url ?? "") }));
    const base = { repo, openIssues: open, issuesUrl: `${repoUrl}/issues?q=${encodeURIComponent(`is:issue is:open label:${NIGHTLY_LABEL}`)}` };
    if (!s || typeof s !== "object") { out.push({ ...base, name: "Nightly", state: "unknown", startedAt: "", finishedAt: "", exitCode: null, summary: "Status-Datei nicht lesbar", issueUrl: "", log: "", stale: false }); continue; }
    const str = (v: unknown) => typeof v === "string" ? v : "";
    const startedAt = Number.isFinite(Date.parse(str(s.startedAt))) ? str(s.startedAt) : "";
    const finishedAt = Number.isFinite(Date.parse(str(s.finishedAt))) ? str(s.finishedAt) : "";
    const state = ["running", "passed", "failed", "lost"].includes(s.state) ? s.state : "unknown";
    const issueUrl = /^https:\/\/github\.com\//.test(str(s.issueUrl)) ? str(s.issueUrl) : "";
    out.push({
      ...base, name: str(s.name).slice(0, 80) || "Nightly", state, startedAt, finishedAt,
      exitCode: Number.isInteger(s.exitCode) ? s.exitCode : null, summary: redact(str(s.summary).slice(0, 200)),
      issueUrl, log: str(s.log).slice(0, 200),
      stale: !s.onDemand && (!startedAt || now - Date.parse(startedAt) > NIGHTLY_STALE_HOURS * 3600_000),
    });
  }
  return out;
}

// ---------- Zugriff ----------

export function authorized(header: string | null, password: string): boolean {
  if (!header?.startsWith("Basic ") || !password) return false;
  let decoded = "";
  try { decoded = atob(header.slice(6)); } catch { return false; }
  const want = Buffer.from(`factory:${password}`), got = Buffer.from(decoded);
  return want.length === got.length && timingSafeEqual(want, got);
}

/** Zugriff mit eigenem Token als Bearer (Status für Dashboards, Meldungen von außen), damit das Konsolen-Passwort dort nicht liegen muss. */
export function tokenAuthorized(header: string | null, token: unknown): boolean {
  // Zahl statt Text in config.json soll nicht zum Absturz führen
  const t = typeof token === "string" || typeof token === "number" ? String(token) : "";
  if (!header?.startsWith("Bearer ") || !t) return false;
  const want = Buffer.from(t), got = Buffer.from(header.slice(7).trim());
  return want.length === got.length && timingSafeEqual(want, got);
}

// ---------- Kachel-Status (Heimdall & Co.) ----------

type TileProject = { repo: string; name: string; phase: string | null; done: number; total: number; phaseDone: number; phaseTotal: number };
export type TileStatus = {
  at: string; slots: { used: number; total: number; text: string };
  running: { repo: string; issue: number }[];
  projects: TileProject[];
  week: { runs: number; failed: number; questions: number };
};

/** Schlanker Status für Dashboard-Kacheln. Kein Titel, kein Link, keine Konfiguration. */
export function tileStatus(repos: string[], plans: Map<string, PlanInfo>, running: { repo: string; issue: number }[], maxParallel: number, metrics: string, now = Date.now()): TileStatus {
  const projects: TileProject[] = [];
  for (const repo of repos) {
    const info = plans.get(repo);
    if (!info || info.state !== "ok" || !info.plan) continue;
    const phase = info.plan.phases.find((p) => p.current) ?? null;
    const all = progress(info.plan.phases.flatMap((p) => p.steps));
    const cur = phase ? progress(phase.steps) : all;
    projects.push({ repo, name: repo.split("/")[1] ?? repo, phase: phase?.title ?? null, done: all.done, total: all.total, phaseDone: cur.done, phaseTotal: cur.total });
  }
  const w = weekStats(metrics, now);
  return {
    at: new Date(now).toISOString(),
    slots: { used: running.length, total: maxParallel, text: `${running.length}/${maxParallel}` },
    running: running.map((r) => ({ repo: r.repo, issue: r.issue })),
    projects, week: { runs: w.runs, failed: w.failed, questions: w.questions },
  };
}

/**
 * Ein Wert als kurzer Text für eine Kachel. Schlüssel (Groß/klein egal):
 * plaetze, laufend, laeufe, fehler, rueckfragen, schritt[:repo], phase[:repo], plan[:repo].
 * schritt = "fertig/gesamt" der aktuellen Phase, plan = über alle Phasen. Ohne :repo zählt das erste Repo mit Plan.
 */
export function tileValue(key: string, s: TileStatus): string {
  // Leere Felder in Heimdall schicken die Vorgaben von Home Assistant: erstes Feld -> Plätze, zweites -> Schritt
  if (/states\.light/.test(key)) key = /selectattr/.test(key) ? "schritt" : "plaetze";
  if (!key.trim()) key = "plaetze";
  const [k, sel] = key.trim().toLowerCase().replace(/ä/g, "ae").replace(/ü/g, "ue").split(":", 2) as [string, string?];
  const p = sel ? s.projects.find((x) => x.repo.toLowerCase() === sel || x.name.toLowerCase() === sel) : s.projects[0];
  switch (k) {
    case "plaetze": case "slots": return s.slots.text;
    case "laufend": case "running": return String(s.slots.used);
    case "laeufe": case "runs": return String(s.week.runs);
    case "fehler": case "failed": return String(s.week.failed);
    case "rueckfragen": case "questions": return String(s.week.questions);
    case "schritt": case "step": return p ? `${p.phaseDone}/${p.phaseTotal}` : "–";
    case "plan": return p ? `${p.done}/${p.total}` : "–";
    case "phase": return p?.phase ?? "–";
    default: return "?";
  }
}

const escHtml = (v: string) => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// ---------- Server ----------

/** Plätze, die gerade zur Verfügung stehen, dazu belegte auf einem Rechner, der ausläuft oder weg ist */
export const totalSlots = (hosts: { state: string; slots: number; used: number }[]) => hosts.reduce((a, h) => a + (h.state === "ready" ? h.slots : h.used), 0);

async function tile(cfg: Config): Promise<TileStatus> {
  let jobs: Awaited<ReturnType<typeof listContainers>> = [];
  try { jobs = (await listContainers()).filter((c) => c.running); } catch {}
  jobs.push(...workerJobs(cfg));
  const metrics = readJobFile(join(cfg.dataDir, "metrics.jsonl"), 5_000_000) ?? "";
  return tileStatus(cfg.repos, consoleState.plans, jobs, totalSlots(hostsView(cfg, 0, "")), metrics);
}

/** Ein laufender Job mit letzten Schritten und geschätztem Fortschritt */
function runningJob(cfg: Config, j: Awaited<ReturnType<typeof listContainers>>[number], issue: ConsoleIssue | undefined, stats: ReturnType<typeof phaseDurations>) {
  const dir = jobDir(cfg, j.repo, j.issue);
  const stream = readJobFile(join(dir, "claude.jsonl"), 5_000_000) ?? "";
  const tasks = j.phase === "build" ? jobTasks(dir, j.issue, stream) : null;
  let lastActivityAt = "";
  try { lastActivityAt = statSync(join(dir, "claude.jsonl")).mtime.toISOString(); } catch {}
  return {
    repo: j.repo, issue: j.issue, host: j.host ?? "", away: !!j.away, title: issue?.title ?? "", url: issue?.url ?? "",
    phase: j.phase, mode: j.mode, model: j.model ?? modelFor(cfg, j.phase), agent: j.agent ?? "claude", auth: j.auth ?? "claude",
    step: STEPS[readJobJson(join(dir, "status.json"), 10_000)?.step ?? ""] ?? "",
    startedAt: j.startedAt,
    minutes: Math.max(0, Math.round((Date.now() - Date.parse(j.startedAt)) / 60000)),
    lastActivityAt, activity: jobActivity(stream),
    progress: estimateProgress({
      phase: j.phase, mode: j.mode, elapsedSeconds: (Date.now() - Date.parse(j.startedAt)) / 1000 || 0, stats,
      designPhase: cfg.designPhase !== false, tasks: tasks?.tasks, tasksFile: tasks?.file,
    }),
  };
}

async function state(cfg: Config) {
  let jobs: Awaited<ReturnType<typeof listContainers>> = [];
  let dockerError = "";
  try { jobs = (await listContainers()).filter((c) => c.running); } catch (e) { dockerError = String(e).slice(0, 200); }
  const onMaster = jobs.length + consoleState.suites;
  jobs.push(...workerJobs(cfg));
  const issues = [...consoleState.issues.values()].flat();
  const title = (repo: string, n: number) => issues.find((i) => i.repo === repo && i.number === n);
  const busy = new Set(jobs.map((j) => `${j.repo}#${j.issue}`));
  const metrics = readJobFile(join(cfg.dataDir, "metrics.jsonl"), 5_000_000) ?? "", machines = hostsView(cfg, onMaster, metrics);
  const durations = phaseDurations(metrics), signals = readSignals(cfg.dataDir, cfg.repos);
  const a = automationOf(cfg), mergeJobs = autoMergeJobs(cfg.dataDir, a.mergeRepos);
  const running = jobs.map((j) => runningJob(cfg, j, title(j.repo, j.issue), durations));
  const short: Job[] = running.map((j) => ({ repo: j.repo, issue: j.issue, phase: j.phase, percent: j.progress?.percent }));
  const projects = cfg.repos.map((repo) => {
    const dispatch = consoleState.dispatch.get(repo);
    const c = {
      repo, info: consoleState.plans.get(repo), issues: consoleState.issues.get(repo) ?? [], jobs: short.filter((j) => j.repo === repo), open: consoleState.openIssues.get(repo),
      flags: flagsOf(cfg.dataDir, repo), dispatch, mergeJobs, label: cfg.label,
    };
    const lead = leadActive(a, repo);
    return { ...treeView(c), next: nextUp(c), ...yourTurn({ ...c, lead, mergeOn: a.merge === "auto" }), lead,
      dispatch: dispatch ? { url: dispatch.url, updatedAt: dispatch.updatedAt, sections: dispatch.sections } : null, chatUrl: cfg.leads?.[repo]?.chatUrl ?? "" };
  });
  return {
    leadName: LEAD_NAME, projects,
    at: new Date().toISOString(),
    lastTickAt: consoleState.lastTickAt, lastError: consoleState.lastError || dockerError,
    slots: { total: totalSlots(machines), used: jobs.length + consoleState.suites },
    hosts: machines,
    running,
    issues: issues.filter((i) => !busy.has(`${i.repo}#${i.number}`))
      .map((i) => ({ ...i, stageName: stageName(i), human: STUCK.has(i.stage) })),
    repos: cfg.repos,
    // Nach dem Aufheben steht der alte Satz noch bis zum nächsten Durchlauf im Speicher
    automation: { ...a, night: { ...consoleState.night, blocked: isMaintenanceText(consoleState.night.blocked) ? "" : consoleState.night.blocked } },
    maintenance: maintenanceView(cfg.dataDir),
    nightly: nightlyView(NIGHTLY_DIR, cfg.repos, consoleState.nightlyIssues, Date.now(), cfg.dataDir),
    rolloutNext: nextRollout(cfg.dataDir),
    activities: { ...activityView(readActivities(cfg.dataDir)), enabled: !!cfg.console?.activityToken },
    stats: weekStats(metrics), flow: flowStats(metrics, Date.now(), 30, signals?.merges), history: history(metrics, Date.now(), { signals, rollouts: rollouts(), energy: readEnergy(cfg.dataDir) }), report: lastReport(cfg.dataDir),
    access: {
      claude: !!process.env.CLAUDE_CODE_OAUTH_TOKEN ? "Abo-Token gesetzt" : process.env.ANTHROPIC_API_KEY ? "API-Schlüssel gesetzt" : "fehlt",
      github: appSlug() ? `App ${appSlug()}, Board über ${factoryLogin()}` : factoryLogin() || "unbekannt",
      preview: cfg.preview ? "an" : "aus",
      activity: cfg.console?.activityToken ? "an" : "aus",
      openai: openaiAccess(cfg, metrics),
      rolloutAt: autoRolloutOff() ? "ausgeschaltet" : `täglich ab ${validTime(cfg.rolloutAt) ? cfg.rolloutAt : ROLLOUT_AT} Uhr`,
      rollout: autoRolloutText(cfg.dataDir),
    },
  };
}

/** Letzter automatischer Rollout (scripts/auto-rollout.sh schreibt autorollout.json) */
export function autoRolloutText(dataDir: string): string {
  const raw = readJobFile(join(dataDir, "autorollout.json"), 100_000);
  if (!raw) return "noch keiner";
  try {
    const r = JSON.parse(raw);
    const at = new Date(r.at).toLocaleString("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
    const label = r.result === "ok" ? "ok" : r.result === "failed" ? "zurückgesprungen" : "ausgesetzt";
    return `${label}, ${at}: ${r.result === "ok" ? r.title || r.to?.slice(0, 7) : r.message}`;
  } catch { return "unlesbar"; }
}

/** Zeile „OpenAI“ unter Zugänge: Plus-Anmeldung, Schlüssel-Budget, Warnungen. Leer, solange keine Rolle OpenAI nutzt und nichts eingerichtet ist. */
export function openaiAccess(cfg: Config, metrics: string, now = new Date(), plus = plusLoginExists(), key = !!process.env.OPENAI_API_KEY): string {
  if (!usesOpenAI(cfg) && !plus && !key) return "";
  const s = readState(cfg.dataDir), o = openaiOf(cfg.openai);
  const parts = [plus ? (plusBlocked(s, now.getTime()) ? `Plus pausiert bis ${new Date(s.plusBlockedUntil!).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Berlin" })} (${s.plusBlockedReason})` : "Plus angemeldet") : "Plus nicht angemeldet"];
  if (key && o.fallbackKey !== false) parts.push(`Schlüssel ${keySpendThisMonth(metrics, now).toFixed(2).replace(".", ",")} $ von ${o.keyBudgetUsdPerMonth} $ im Monat`);
  else parts.push("kein Schlüssel");
  const warn = configWarnings({ ...cfg.models, model: cfg.model }, cfg.openai);
  if (s.maintainError) warn.push(`Katalog: ${s.maintainError}`);
  return parts.join(" · ") + (warn.length ? ` · Hinweis: ${warn.join("; ")}` : "");
}

/** Fahne „zeitlich wichtig“ an einem Plan-Schritt setzen, mit oder ohne Wunschtermin, oder entfernen */
function flagStep(cfg: Config, body: any): { status: number; data: unknown } {
  const { repo, step, on, due = "" } = body ?? {};
  if (typeof repo !== "string" || !cfg.repos.includes(repo) || typeof step !== "string" || typeof on !== "boolean") return { status: 400, data: { errors: ["Ungültige Auswahl"] } };
  if (typeof due !== "string" || (due && !validDay(due))) return { status: 400, data: { errors: ["Wunschtermin: kein gültiges Datum"] } };
  const plan = consoleState.plans.get(repo)?.plan, found = plan?.phases.flatMap((p) => p.steps).find((s) => stepKey(s) === step);
  // Wegnehmen geht immer, auch wenn der Schritt inzwischen fertig oder umbenannt ist
  if (on && !plan) return { status: 409, data: { errors: ["Der Plan ist gerade nicht lesbar, bitte gleich noch einmal versuchen"] } };
  if (on && (!found || stepBuilt(plan!, found, consoleState.openIssues.get(repo) ?? []))) return { status: 409, data: { errors: [`${step} ist fertig oder steht nicht mehr in PLAN.md`] } };
  setFlag(cfg.dataDir, repo, step, on, due || undefined);
  console.log(JSON.stringify({ t: new Date().toISOString(), event: "console:flag", repo, step, on, due: due || undefined }));
  return { status: 200, data: { ok: true, message: on ? `${step} ist dir zeitlich wichtig${due ? `, Wunschtermin ${due.split("-").reverse().join(".")}` : ""}. Das gilt ab dem nächsten freien Platz.` : `${step} ist nicht mehr als wichtig markiert.` } };
}

/** Merge-Auswahl je Aufgabe: Auto oder manuelles Review. Wirkt nur, wenn auch der Merge im Betrieb auf Automatik steht. */
function chooseMerge(cfg: Config, body: any): { status: number; data: unknown } {
  const { repo, issues, auto } = body ?? {};
  if (typeof repo !== "string" || !cfg.repos.includes(repo) || typeof auto !== "boolean"
    || !Array.isArray(issues) || !issues.length || issues.length > 50 || !issues.every((n) => Number.isInteger(n) && n > 0)) return { status: 400, data: { errors: ["Ungültige Auswahl"] } };
  const known = consoleState.issues.get(repo) ?? [];
  const missing = issues.find((n) => !known.some((i) => i.number === n));
  if (missing) return { status: 409, data: { errors: [`#${missing} ist gerade keine Aufgabe der Factory`] } };
  setAutoMergeJobs(cfg.dataDir, repo, issues, auto);
  console.log(JSON.stringify({ t: new Date().toISOString(), event: "console:merge-choice", repo, issues, auto }));
  const names = issues.map((n) => `#${n}`).join(", "), on = automationOf(cfg).merge === "auto";
  return { status: 200, data: { ok: true, message: !auto ? `${names}: manuelles Review, du mergst selbst.`
    : on ? `${names}: Auto, wird nach bestandener Abnahme gemergt.` : `${names}: Auto gemerkt. Im Reiter Betrieb steht der Merge aber auf Freigabe, deshalb bleibt es beim manuellen Review.` } };
}

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
});

export function handler(path = CONFIG_PATH) {
  const inner = handle(path);
  return async (req: Request): Promise<Response> => {
    try { return await inner(req); } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.log(JSON.stringify({ t: new Date().toISOString(), event: "console:error", path: new URL(req.url).pathname, error: msg.slice(0, 300) }));
      const hint = e instanceof SyntaxError ? `config.json ist kein gültiges JSON (${msg.slice(0, 120)})` : "Interner Fehler, Details im Log (journalctl -u software-factory)";
      return new Response(hint, { status: 500, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
    }
  };
}

function handle(path: string) {
  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    if (url.pathname === "/healthz") return new Response("ok");
    // Icons ohne Anmeldung: Browser holen sie teils ohne Zugangsdaten, und sie verraten nichts
    const icon = { "/favicon.ico": ICON_32, "/favicon.png": ICON_32, "/apple-touch-icon.png": ICON_180, "/logo.png": ICON_180 }[url.pathname];
    if (req.method === "GET" && icon) return new Response(Buffer.from(icon, "base64"), {
      headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff" },
    });
    const cfg = loadConfig(path);
    // Lesende Status-Schnittstelle für Dashboards: Token (Bearer) oder Konsolen-Login.
    // /api/ und POST /api/template sprechen das Protokoll von Home Assistant, damit Heimdall die
    // Kachel mit seiner Enhanced App "HomeAssistant" füllen kann, ohne eigene App.
    const isStatus = (req.method === "GET" && (url.pathname === "/api/status" || url.pathname === "/api/"))
      || (req.method === "POST" && url.pathname === "/api/template");
    if (isStatus) {
      const h = req.headers.get("authorization");
      if (!tokenAuthorized(h, cfg.console?.statusToken ?? "") && !authorized(h, cfg.console?.password ?? "")) {
        return json({ message: "Token fehlt oder falsch" }, 401);
      }
      if (url.pathname === "/api/") return json({ message: "API running." });
      const s = await tile(cfg);
      if (url.pathname === "/api/status") return json(s);
      let body: any = {};
      try { body = await req.json(); } catch {}
      const text = tileValue(typeof body?.template === "string" ? body.template.slice(0, 100) : "", s);
      // Heimdall setzt den Text ungefiltert ins HTML
      return new Response(escHtml(text), { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
    }
    // Meldungen von anderen Rechnern: eigenes Token, das sonst nichts öffnet. Ohne Token in der Config aus.
    if (req.method === "POST" && (url.pathname === "/api/activity" || url.pathname === "/api/energy")) {
      if (!tokenAuthorized(req.headers.get("authorization"), cfg.console?.activityToken ?? "")) return json({ errors: ["Token fehlt oder falsch"] }, 401);
      if (Number(req.headers.get("content-length") ?? 0) > ACTIVITY_MAX_BYTES) return json({ errors: ["Meldung zu groß"] }, 413);
      const text = await req.text();
      if (Buffer.byteLength(text) > ACTIVITY_MAX_BYTES) return json({ errors: ["Meldung zu groß"] }, 413);
      let report: unknown;
      try { report = JSON.parse(text); } catch { return json({ errors: ["Kein gültiges JSON"] }, 400); }
      // {"ping": true} prüft nur Adresse und Token
      if ((report as any)?.ping === true) return json({ ok: true });
      // Ab hier ohne await, damit sich gleichzeitige Meldungen nicht überschreiben
      if (url.pathname === "/api/energy") {
        const { energy, error } = applyReading(readEnergy(cfg.dataDir), report);
        if (!energy) return json({ errors: [error] }, 400);
        writeEnergy(cfg.dataDir, energy);
        return json({ ok: true });
      }
      const { list, error, status } = applyReport(readActivities(cfg.dataDir), report);
      if (error) return json({ errors: [error] }, status);
      writeActivities(cfg.dataDir, list);
      return json({ ok: true });
    }
    if (!authorized(req.headers.get("authorization"), cfg.console?.password ?? "")) {
      return new Response("Anmeldung erforderlich", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="Factory-Konsole", charset="UTF-8"' } });
    }
    if (req.method === "GET" && url.pathname === "/") {
      return new Response(PAGE, { headers: {
        "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
        "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'",
        "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
      } });
    }
    if (req.method === "GET" && url.pathname === "/api/state") return json(await state(cfg));
    if (req.method === "GET" && url.pathname === "/api/config") {
      const raw = JSON.parse(readFileSync(path, "utf8"));
      return json({ config: publicConfig(raw), roles: ROLES, choices: MODEL_CHOICES, openai: OPENAI_CHOICES, aliases: MODEL_ALIASES,
        usage: monthlyTokens(readJobFile(join(cfg.dataDir, "metrics.jsonl"), 5_000_000) ?? ""),
        effective: Object.fromEntries(ROLES.map((r) => [r.key, modelFor(cfg, r.key)])),
        // Was beim nächsten Start tatsächlich läuft: aufgelöste OpenAI-Version, Plus oder Schlüssel, Rückfall auf Claude
        resolved: Object.fromEntries(ROLES.map((r) => [r.key, pickAgent(cfg, r.key)])) });
    }
    if (req.method === "POST" && url.pathname === "/api/config") {
      // Schutz vor Formularen fremder Seiten: nur eigene Aufrufe setzen diesen Kopf
      if (req.headers.get("x-factory-console") !== "1") return json({ errors: ["Aufruf nicht erlaubt"] }, 403);
      let update: Record<string, any>;
      try { update = await req.json(); } catch { return json({ errors: ["Kein gültiges JSON"] }, 400); }
      const raw = JSON.parse(readFileSync(path, "utf8"));
      const { config, errors } = applyConfigUpdate(raw, update);
      if (errors.length) return json({ errors }, 400);
      writeConfig(path, config);
      console.log(JSON.stringify({ t: new Date().toISOString(), event: "console:config", fields: Object.keys(update) }));
      return json({ ok: true, config: publicConfig(config) });
    }
    if (req.method === "POST" && url.pathname === "/api/maintenance") {
      if (req.headers.get("x-factory-console") !== "1") return json({ errors: ["Aufruf nicht erlaubt"] }, 403);
      let body: any;
      try { body = await req.json(); } catch { return json({ errors: ["Kein gültiges JSON"] }, 400); }
      if (typeof body?.on !== "boolean") return json({ errors: ["Wartungsstopp: an oder aus"] }, 400);
      const was = maintenanceOf(cfg.dataDir);
      setMaintenance(cfg.dataDir, body.on, "Konsole");
      console.log(JSON.stringify({ t: new Date().toISOString(), event: "console:maintenance", on: body.on, was }));
      return json({ ok: true, message: body.on ? "Wartungsstopp gesetzt. Laufendes wird noch fertig." : "Wartungsstopp aufgehoben. Die Factory arbeitet beim nächsten Durchlauf weiter." });
    }
    if (req.method === "POST" && url.pathname === "/api/plan/flag") {
      if (req.headers.get("x-factory-console") !== "1") return json({ errors: ["Aufruf nicht erlaubt"] }, 403);
      let body: unknown;
      try { body = await req.json(); } catch { return json({ errors: ["Kein gültiges JSON"] }, 400); }
      const { status, data } = flagStep(cfg, body);
      return json(data, status);
    }
    if (req.method === "POST" && url.pathname === "/api/plan/merge") {
      if (req.headers.get("x-factory-console") !== "1") return json({ errors: ["Aufruf nicht erlaubt"] }, 403);
      let body: unknown;
      try { body = await req.json(); } catch { return json({ errors: ["Kein gültiges JSON"] }, 400); }
      const { status, data } = chooseMerge(cfg, body);
      return json(data, status);
    }
    return new Response("Nicht gefunden", { status: 404 });
  };
}

export function startConsole(path = CONFIG_PATH) {
  const cfg = loadConfig(path);
  const port = cfg.console?.port ?? 8088;
  Bun.serve({ port, hostname: "0.0.0.0", fetch: handler(path) });
  console.log(JSON.stringify({ t: new Date().toISOString(), event: "console:started", port }));
}
