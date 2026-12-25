// Software Factory – Konsole
// Kleine Weboberfläche im Heimnetz: Übersicht, Rollen und Modelle, Betrieb, Zugänge.
// Schreibt nur /etc/software-factory/config.json (mit Sicherung). Der Runner liest die Datei
// bei jedem Durchlauf neu, ein Neustart ist nicht nötig.
// Login per HTTP Basic Auth: Nutzer "factory", Passwort aus config.console.password.

import { readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { dirname, basename, join } from "node:path";
import { timingSafeEqual } from "node:crypto";
import {
  CONFIG_PATH, NIGHTLY_DIR, NIGHTLY_LABEL, STATUS, STEPS, consoleState, nightlyFile, appSlug, factoryLogin, gh, jobDir, listContainers, loadConfig, modelFor,
  readJobFile, readJobJson, redact, type Config, type Phase,
} from "./main.ts";
import { ICON_32, ICON_180 } from "./icon.ts";
import { PLAN_FILE, progress } from "./plan.ts";
import { estimateProgress, jobTasks, phaseDurations } from "./progress.ts";
import { AUTO_LABEL, AUTO_ROLES, TIME_RE, automationOf, listed, onNightList } from "./automation.ts";
import { autoMergeJobs, isAutoMergeJob, setAutoMergeJobs } from "./automerge.ts";
import { SPEC_TAG, setPick, stepIssues, stepPick, waitsFor, type OpenIssue } from "./picks.ts";
import { ACTIVITY_MAX_BYTES, activityView, applyReport, readActivities, writeActivities } from "./activity.ts";
import { controlToken, socketRequest, terminalApi, vendorFile, websocket } from "./terminal.ts";
import type { ConsoleIssue, NightlyIssue, PlanInfo } from "./main.ts";

export const ROLES: { key: Phase | "improve"; name: string; what: string }[] = [
  { key: "spec", name: "Spec", what: "Schreibt requirements.md für ausgewählte Plan-Schritte ohne Issue" },
  { key: "check", name: "Prüfung", what: "Liest requirements.md, stellt Rückfragen, schreibt Testszenarien" },
  { key: "design", name: "Design", what: "Schreibt design.md und tasks.md" },
  { key: "build", name: "Umsetzung", what: "Arbeitet tasks.md ab, schreibt Code und Tests" },
  { key: "accept", name: "Abnahme", what: "Prüft unabhängig jedes Kriterium" },
  { key: "improve", name: "Verbesserung", what: "Schlägt Verbesserungen an der Factory vor" },
];
export const MODEL_CHOICES: { value: string; label: string }[] = [
  { value: "claude-opus-5-6", label: "Opus 5.6" },
  { value: "claude-fable-5-2", label: "Fable 5.2" },
  { value: "claude-sonnet-5-6", label: "Sonnet 5.6" },
  { value: "claude-haiku-5-5", label: "Haiku 5.5" },
];
// Kurznamen ohne feste Version: weiter gültig, in der Auswahl nur sichtbar, solange sie eingestellt sind
export const MODEL_ALIASES: { value: string; label: string }[] = [
  { value: "opus", label: "Opus (neueste)" },
  { value: "sonnet", label: "Sonnet (neueste)" },
  { value: "haiku", label: "Haiku (neueste)" },
];

// ---------- Einstellungen prüfen und schreiben ----------

const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9.\-_\[\]]{1,63}$/;
const int = (v: unknown, min: number, max: number) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

/** Übernimmt nur erlaubte Felder aus `update` in eine Kopie von `current`. Liefert Fehler statt zu raten. */
export function applyConfigUpdate(current: Record<string, any>, update: Record<string, any>): { config: Record<string, any>; errors: string[] } {
  const next = structuredClone(current);
  const errors: string[] = [];
  const known = new Set(["model", "models", "designPhase", "designGate", "maxParallel", "jobTimeoutMinutes", "containerMemory", "pollSeconds", "maxReworks", "automation"]);
  for (const k of Object.keys(update)) if (!known.has(k)) errors.push(`Feld ${k} kann hier nicht geändert werden`);

  if ("model" in update) {
    if (typeof update.model === "string" && MODEL_RE.test(update.model)) next.model = update.model;
    else errors.push("Standardmodell: ungültiger Name");
  }
  if ("models" in update) {
    if (typeof update.models !== "object" || update.models === null) errors.push("Modelle pro Rolle: ungültig");
    else {
      next.models = { ...(next.models ?? {}) };
      for (const [role, m] of Object.entries(update.models)) {
        if (!ROLES.some((r) => r.key === role)) { errors.push(`Unbekannte Rolle ${role}`); continue; }
        if (m === "" || m === null) delete next.models[role];
        else if (typeof m === "string" && MODEL_RE.test(m)) next.models[role] = m;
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
      const allowed = new Set(["mode", "roles", "merge", "scope", "window", "maxRunsPerNight", "maxCostPerNight", "paused", "leadRepos", "mergeRepos"]);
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
      if ("scope" in u) { if (["label", "all"].includes(u.scope)) a.scope = u.scope; else errors.push("Automatik gilt für: label oder all"); }
      if ("window" in u) {
        const w = u.window;
        if (w === null) a.window = null;
        else if (typeof w === "object" && TIME_RE.test(w.from) && TIME_RE.test(w.to) && w.from !== w.to) a.window = { from: w.from, to: w.to };
        else errors.push("Zeitfenster: Uhrzeiten wie 22:00 und 06:00, Beginn und Ende verschieden");
      }
      if ("maxRunsPerNight" in u) { if (int(u.maxRunsPerNight, 1, 50)) a.maxRunsPerNight = u.maxRunsPerNight; else errors.push("Läufe pro Nacht: ganze Zahl von 1 bis 50"); }
      if ("maxCostPerNight" in u) {
        if (typeof u.maxCostPerNight === "number" && Number.isFinite(u.maxCostPerNight) && u.maxCostPerNight >= 1 && u.maxCostPerNight <= 1000) a.maxCostPerNight = u.maxCostPerNight;
        else errors.push("Kostenbremse pro Nacht: Zahl von 1 bis 1000");
      }
      if ("paused" in u) { if (typeof u.paused === "boolean") a.paused = u.paused; else errors.push("Not-Aus: an oder aus"); }
      for (const [k, label] of [["leadRepos", "Projektleiter"], ["mergeRepos", "Automerge-Vorgabe"]]) {
        if (!(k in u)) continue;
        if (Array.isArray(u[k]) && u[k].every((r: unknown) => typeof r === "string" && listed(next.repos, r))) a[k] = [...new Set(u[k])];
        else errors.push(`${label}: nur angebundene Projekte`);
      }
      next.automation = a;
    }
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
  if (out.console?.terminalPassword) out.console.terminalPassword = "***";
  return out;
}

// ---------- Kennzahlen ----------

export function weekStats(metrics: string, now = Date.now()) {
  const cutoff = now - 7 * 86400_000;
  const runs = metrics.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter((r) => r && Date.parse(r.t) >= cutoff);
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

// ---------- Nächtliche Testläufe ----------

/** Älter als das ist der letzte Start eines täglichen Laufs verdächtig (Cron aus, Server war aus). */
export const NIGHTLY_STALE_HOURS = 26;

/**
 * Letzter nächtlicher Lauf je Repo aus der Status-Datei des Cronjobs, dazu die offenen Issues mit Label "nightly".
 * Ein Repo ohne Status-Datei hat keinen Nightly und erscheint nicht.
 */
export function nightlyView(dir: string, repos: string[], issues: Map<string, NightlyIssue[]>, now = Date.now()) {
  const out = [];
  for (const repo of repos) {
    const raw = readJobFile(nightlyFile(dir, repo), 20_000);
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
    const state = ["running", "passed", "failed"].includes(s.state) ? s.state : "unknown";
    const issueUrl = /^https:\/\/github\.com\//.test(str(s.issueUrl)) ? str(s.issueUrl) : "";
    out.push({
      ...base, name: str(s.name).slice(0, 80) || "Nightly", state, startedAt, finishedAt,
      exitCode: Number.isInteger(s.exitCode) ? s.exitCode : null, summary: redact(str(s.summary).slice(0, 200)),
      issueUrl, log: str(s.log).slice(0, 200),
      stale: !startedAt || now - Date.parse(startedAt) > NIGHTLY_STALE_HOURS * 3600_000,
    });
  }
  return out;
}

// ---------- Abarbeitungsplan ----------

/** Ein frisch ausgewählter Schritt steht kurz auf „Neu“, bis der Runner mit der Spec anfängt */
const stageName = (i: ConsoleIssue) => i.stage === "new" && i.needsSpec ? "Spec folgt" : STATUS[i.stage]?.name ?? i.stage;

/**
 * Plan eines Repos für die Konsole: Phasen mit Fortschritt, je Schritt Link aufs Issue und, solange die Factory
 * das Issue bearbeitet, dessen aktueller Status. Der Status aus PLAN.md bleibt maßgeblich für fertig/offen.
 */
export function projectView(repo: string, info: PlanInfo | undefined, issues: ConsoleIssue[], running: Set<string>, open?: OpenIssue[], mergeJobs = new Set<string>()) {
  const repoUrl = `https://github.com/${repo}`;
  if (!info || info.state !== "ok" || !info.plan) {
    return { repo, repoUrl, state: info?.state ?? "error", error: info?.error ?? "", planUrl: "", title: "", phases: [], current: null, done: 0, total: 0 };
  }
  const plan = info.plan;
  const phases = plan.phases.map((p) => ({
    title: p.title, current: p.current, ...progress(p.steps),
    steps: p.steps.map((s) => {
      const refs = stepIssues(plan, s, s.status === "done" ? [] : open);
      const live = refs.map((n) => issues.find((i) => i.repo === repo && i.number === n)).find(Boolean);
      const busy = refs.some((n) => running.has(`${repo}#${n}`));
      // Für die Automatik freigegeben: ein verknüpftes, offenes Factory-Issue trägt das Label "auto"
      const auto = s.status !== "done" && refs.some((n) => issues.some((i) => i.repo === repo && i.number === n && i.auto));
      // Merge-Auswahl für die Nachtjobs dieses Schritts: Auto nur, wenn alle auf Auto stehen
      const jobs = s.status === "done" ? [] : refs.filter((n) => issues.some((i) => i.repo === repo && i.number === n && i.auto && i.stage !== "done"));
      return {
        ...s, auto, mergeJobs: jobs, mergeAuto: jobs.length > 0 && jobs.every((n) => isAutoMergeJob(mergeJobs, repo, n)), pick: stepPick(plan, s, open, (n) => running.has(`${repo}#${n}`)), refs: refs.map((n) => ({ number: n, url: `${repoUrl}/issues/${n}` })), issueUrl: s.issue ? `${repoUrl}/issues/${s.issue}` : "",
        live: busy ? "Läuft" : live ? stageName(live) : "",
        liveHuman: !!live && HUMAN.has(live.stage),
      };
    }),
  }));
  const current = phases.find((p) => p.current) ?? null;
  const all = progress(info.plan.phases.flatMap((p) => p.steps));
  return { repo, repoUrl, state: "ok", error: "", planUrl: info.url ?? `${repoUrl}/blob/HEAD/${PLAN_FILE}`, title: info.plan.title, phases, current: current?.title ?? null, ...all };
}

// ---------- Nachtliste ----------

/** Issues mit Label "auto" je Repo, mit dem Plan-Schritt, der in PLAN.md auf sie verweist */
export function nightList(issues: ConsoleIssue[], plans: Map<string, PlanInfo>, running: Set<string>, open = new Map<string, OpenIssue[]>(), label = "factory", mergeJobs = new Set<string>()) {
  return issues.filter((i) => i.auto).map((i) => {
    const plan = plans.get(i.repo)?.plan, others = open.get(i.repo);
    const step = plan?.phases.flatMap((p) => p.steps).find((s) => stepIssues(plan, s, others).includes(i.number));
    const live = running.has(`${i.repo}#${i.number}`);
    return {
      repo: i.repo, number: i.number, title: i.title, url: i.url, stage: i.stage,
      stageName: live ? "Läuft" : stageName(i), running: live, human: !live && HUMAN.has(i.stage),
      // Die Spec entsteht sofort, alles andere wartet aufs Nachtfenster
      now: i.stage === "spec" || (i.stage === "new" && !!i.needsSpec),
      waitsFor: i.stage === "new" ? waitsFor(plan, i.number, others, label) ?? null : null,
      step: step ? { id: step.id, text: step.text } : null,
      mergeAuto: isAutoMergeJob(mergeJobs, i.repo, i.number), mergeNote: i.mergeNote ?? "",
    };
  });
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

const HUMAN = new Set(["question", "spec_review", "rejected", "design_review", "review", "failed"]);

async function tile(cfg: Config): Promise<TileStatus> {
  let jobs: Awaited<ReturnType<typeof listContainers>> = [];
  try { jobs = (await listContainers()).filter((c) => c.running); } catch {}
  const metrics = readJobFile(join(cfg.dataDir, "metrics.jsonl"), 5_000_000) ?? "";
  return tileStatus(cfg.repos, consoleState.plans, jobs, cfg.maxParallel, metrics);
}

async function state(cfg: Config) {
  let jobs: Awaited<ReturnType<typeof listContainers>> = [];
  let dockerError = "";
  try { jobs = (await listContainers()).filter((c) => c.running); } catch (e) { dockerError = String(e).slice(0, 200); }
  const issues = [...consoleState.issues.values()].flat();
  const title = (repo: string, n: number) => issues.find((i) => i.repo === repo && i.number === n);
  const busy = new Set(jobs.map((j) => `${j.repo}#${j.issue}`));
  const metrics = readJobFile(join(cfg.dataDir, "metrics.jsonl"), 5_000_000) ?? "";
  const durations = phaseDurations(metrics);
  const mergeJobs = autoMergeJobs(cfg.dataDir, automationOf(cfg).mergeRepos);
  return {
    at: new Date().toISOString(),
    lastTickAt: consoleState.lastTickAt, lastError: consoleState.lastError || dockerError,
    slots: { total: cfg.maxParallel, used: jobs.length },
    running: jobs.map((j) => {
      const dir = jobDir(cfg, j.repo, j.issue);
      const stream = readJobFile(join(dir, "claude.jsonl"), 5_000_000) ?? "";
      const tasks = j.phase === "build" ? jobTasks(dir, j.issue, stream) : null;
      let lastActivityAt = "";
      try { lastActivityAt = statSync(join(dir, "claude.jsonl")).mtime.toISOString(); } catch {}
      return {
      repo: j.repo, issue: j.issue, title: title(j.repo, j.issue)?.title ?? "", url: title(j.repo, j.issue)?.url ?? "",
      phase: j.phase, mode: j.mode, model: j.model ?? modelFor(cfg, j.phase),
      step: STEPS[readJobJson(join(dir, "status.json"), 10_000)?.step ?? ""] ?? "",
      startedAt: j.startedAt,
      minutes: Math.max(0, Math.round((Date.now() - Date.parse(j.startedAt)) / 60000)),
      lastActivityAt, activity: jobActivity(stream),
      progress: estimateProgress({
        phase: j.phase, mode: j.mode, elapsedSeconds: (Date.now() - Date.parse(j.startedAt)) / 1000 || 0, stats: durations,
        designPhase: cfg.designPhase !== false, tasks: tasks?.tasks, tasksFile: tasks?.file,
      }),
    }; }),
    issues: issues.filter((i) => !busy.has(`${i.repo}#${i.number}`))
      .map((i) => ({ ...i, stageName: stageName(i), human: HUMAN.has(i.stage) })),
    repos: cfg.repos,
    automation: { ...automationOf(cfg), night: consoleState.night, label: AUTO_LABEL },
    nightList: nightList(issues, consoleState.plans, busy, consoleState.openIssues, cfg.label, mergeJobs),
    projects: cfg.repos.map((r) => projectView(r, consoleState.plans.get(r), issues, busy, consoleState.openIssues.get(r), mergeJobs)),
    nightly: nightlyView(NIGHTLY_DIR, cfg.repos, consoleState.nightlyIssues), nightlyDir: NIGHTLY_DIR,
    activities: { ...activityView(readActivities(cfg.dataDir)), enabled: !!cfg.console?.activityToken },
    stats: weekStats(metrics),
    access: {
      claude: !!process.env.CLAUDE_CODE_OAUTH_TOKEN ? "Abo-Token gesetzt" : process.env.ANTHROPIC_API_KEY ? "API-Schlüssel gesetzt" : "fehlt",
      github: appSlug() ? `App ${appSlug()}, Board über ${factoryLogin()}` : factoryLogin() || "unbekannt",
      preview: cfg.preview ? "an" : "aus",
      activity: cfg.console?.activityToken ? "an" : "aus",
      terminal: cfg.console?.terminalPassword ? "an" : "aus",
    },
  };
}

// Ein Haken nach dem anderen, damit ein Doppelklick kein zweites Issue anlegt
let picking: Promise<unknown> = Promise.resolve();

/** Haken an einem Plan-Schritt setzen oder entfernen (siehe picks.ts) */
async function pickStep(cfg: Config, body: any): Promise<{ status: number; data: unknown }> {
  const { repo, step, on } = body ?? {};
  if (typeof repo !== "string" || !cfg.repos.includes(repo) || typeof step !== "string" || typeof on !== "boolean") return { status: 400, data: { errors: ["Ungültige Auswahl"] } };
  const plan = consoleState.plans.get(repo)?.plan;
  if (!plan) return { status: 409, data: { errors: ["Der Plan ist gerade nicht lesbar, bitte gleich noch einmal versuchen"] } };
  try {
    const running = new Set((await listContainers()).filter((c) => c.running && c.repo === repo).map((c) => c.issue));
    const r = await setPick(repo, plan, step, on, { gh, label: cfg.label, isRunning: (n) => running.has(n) });
    if ("error" in r) return { status: 409, data: { errors: [r.error] } };
    // Anzeige sofort nachziehen, der nächste Durchlauf bestätigt sie
    const before = consoleState.issues.get(repo) ?? [];
    consoleState.openIssues.set(repo, r.open);
    consoleState.issues.set(repo, r.open.filter((i) => i.labels.some((l) => l.name.toLowerCase() === cfg.label.toLowerCase())).map((i) => {
      const stage = i.labels.find((l) => l.name.startsWith("factory:"))?.name.slice("factory:".length) ?? "new";
      const known = before.find((b) => b.number === i.number);
      return { repo, number: i.number, title: i.title, url: i.url, stage, auto: onNightList(i), needsSpec: known ? known.needsSpec : i.body.includes(SPEC_TAG) };
    }).sort((a, b) => a.number - b.number));
    // Von der Nachtliste genommen: Beim nächsten Haken gilt wieder die Vorgabe des Projekts
    setAutoMergeJobs(cfg.dataDir, repo, r.open.filter((i) => !onNightList(i)).map((i) => i.number), null);
    console.log(JSON.stringify({ t: new Date().toISOString(), event: "console:pick", repo, step, on }));
    return { status: 200, data: { ok: true, message: r.message } };
  } catch (e) {
    console.log(JSON.stringify({ t: new Date().toISOString(), event: "console:pick-error", repo, step, error: String(e).slice(0, 300) }));
    return { status: 502, data: { errors: [`GitHub hat die Änderung nicht angenommen: ${redact(String(e)).slice(0, 200)}`] } };
  }
}

/** Merge-Auswahl für Nachtjobs: Auto oder manuelles Review. Wirkt nur, wenn auch der Merge im Betrieb auf Automatik steht. */
function chooseMerge(cfg: Config, body: any): { status: number; data: unknown } {
  const { repo, issues, auto } = body ?? {};
  if (typeof repo !== "string" || !cfg.repos.includes(repo) || typeof auto !== "boolean"
    || !Array.isArray(issues) || !issues.length || issues.length > 50 || !issues.every((n) => Number.isInteger(n) && n > 0)) return { status: 400, data: { errors: ["Ungültige Auswahl"] } };
  const known = consoleState.issues.get(repo) ?? [];
  const missing = issues.find((n) => !known.some((i) => i.number === n && i.auto));
  if (missing) return { status: 409, data: { errors: [`#${missing} steht nicht auf der Nachtliste`] } };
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
    if (req.method === "POST" && url.pathname === "/api/activity") {
      if (!tokenAuthorized(req.headers.get("authorization"), cfg.console?.activityToken ?? "")) return json({ errors: ["Token fehlt oder falsch"] }, 401);
      if (Number(req.headers.get("content-length") ?? 0) > ACTIVITY_MAX_BYTES) return json({ errors: ["Meldung zu groß"] }, 413);
      const text = await req.text();
      if (Buffer.byteLength(text) > ACTIVITY_MAX_BYTES) return json({ errors: ["Meldung zu groß"] }, 413);
      let report: unknown;
      try { report = JSON.parse(text); } catch { return json({ errors: ["Kein gültiges JSON"] }, 400); }
      // {"ping": true} prüft nur Adresse und Token
      if ((report as any)?.ping === true) return json({ ok: true });
      // Ab hier ohne await, damit sich gleichzeitige Meldungen nicht überschreiben
      const { list, error, status } = applyReport(readActivities(cfg.dataDir), report);
      if (error) return json({ errors: [error] }, status);
      writeActivities(cfg.dataDir, list);
      return json({ ok: true });
    }
    // Der Befehl `factory` im Claude-Terminal darf mit eigenem Token genau zwei Dinge: Status lesen, Einstellungen ändern.
    // Ob Claude vorher fragen muss, entscheidet der Autopilot (image/terminal/guard.py).
    const viaTerminal = ((req.method === "GET" && url.pathname === "/api/state") || (req.method === "POST" && url.pathname === "/api/config"))
      && !!cfg.console?.terminalPassword && tokenAuthorized(req.headers.get("authorization"), controlToken(cfg));
    if (!viaTerminal && !authorized(req.headers.get("authorization"), cfg.console?.password ?? "")) {
      return new Response("Anmeldung erforderlich", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="Factory-Konsole", charset="UTF-8"' } });
    }
    if (req.method === "GET" && url.pathname === "/") {
      return new Response(PAGE, { headers: {
        "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
        "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'",
        "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
      } });
    }
    if (url.pathname === "/api/terminal" || url.pathname.startsWith("/api/terminal/")) return terminalApi(cfg, req, url.pathname);
    const vendor = req.method === "GET" && url.pathname.startsWith("/vendor/") ? vendorFile(url.pathname) : null;
    if (vendor) return vendor;
    if (req.method === "GET" && url.pathname === "/api/state") return json(await state(cfg));
    if (req.method === "GET" && url.pathname === "/api/config") {
      const raw = JSON.parse(readFileSync(path, "utf8"));
      return json({ config: publicConfig(raw), roles: ROLES, choices: MODEL_CHOICES, aliases: MODEL_ALIASES, effective: Object.fromEntries(ROLES.map((r) => [r.key, modelFor(cfg, r.key)])) });
    }
    if (req.method === "POST" && url.pathname === "/api/config") {
      // Schutz vor Formularen fremder Seiten: nur eigene Aufrufe setzen diesen Kopf
      if (req.headers.get("x-factory-console") !== "1") return json({ errors: ["Aufruf nicht erlaubt"] }, 403);
      let update: Record<string, any>;
      try { update = await req.json(); } catch { return json({ errors: ["Kein gültiges JSON"] }, 400); }
      const raw = JSON.parse(readFileSync(path, "utf8"));
      const { config, errors } = applyConfigUpdate(raw, update);
      // Im Claude-Terminal ist Mergen immer gesperrt, also auch das Einschalten von Automerge
      if (viaTerminal && update?.automation?.merge === "auto") errors.push("Automerge schaltet nur der Mensch in der Konsole ein");
      if (viaTerminal && (update?.automation?.leadRepos || update?.automation?.mergeRepos)) errors.push("Projektleiter und Automerge-Vorgabe stellt nur der Mensch in der Konsole ein");
      if (errors.length) return json({ errors }, 400);
      writeConfig(path, config);
      console.log(JSON.stringify({ t: new Date().toISOString(), event: "console:config", fields: Object.keys(update), ...(viaTerminal ? { via: "terminal" } : {}) }));
      return json({ ok: true, config: publicConfig(config) });
    }
    if (req.method === "POST" && url.pathname === "/api/plan/merge") {
      if (req.headers.get("x-factory-console") !== "1") return json({ errors: ["Aufruf nicht erlaubt"] }, 403);
      let body: unknown;
      try { body = await req.json(); } catch { return json({ errors: ["Kein gültiges JSON"] }, 400); }
      const { status, data } = chooseMerge(cfg, body);
      return json(data, status);
    }
    if (req.method === "POST" && url.pathname === "/api/plan/pick") {
      if (req.headers.get("x-factory-console") !== "1") return json({ errors: ["Aufruf nicht erlaubt"] }, 403);
      let body: unknown;
      try { body = await req.json(); } catch { return json({ errors: ["Kein gültiges JSON"] }, 400); }
      const run = picking.then(() => pickStep(cfg, body));
      picking = run.catch(() => {});
      const { status, data } = await run;
      return json(data, status);
    }
    return new Response("Nicht gefunden", { status: 404 });
  };
}

export function startConsole(path = CONFIG_PATH) {
  const cfg = loadConfig(path);
  const port = cfg.console?.port ?? 8088;
  const http = handler(path);
  Bun.serve({
    port, hostname: "0.0.0.0", websocket,
    fetch(req: Request, server: any) {
      if (new URL(req.url).pathname !== "/api/terminal/ws") return http(req);
      const data = socketRequest(loadConfig(path), req);
      if (data instanceof Response) return data;
      return server.upgrade(req, { data }) ? undefined : new Response("WebSocket erwartet", { status: 426 });
    },
  });
  console.log(JSON.stringify({ t: new Date().toISOString(), event: "console:started", port }));
}

// ---------- Seite (ORRYX Design System: Tiefblau, Cyber-Gelb als einziger Akzent, Eyebrows, 8-px-Raster) ----------

export const PAGE = /* html */ `<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Factory · Konsole</title>
<link rel="icon" type="image/png" sizes="32x32" href="/favicon.png"><link rel="apple-touch-icon" href="/apple-touch-icon.png">
<style>
:root{--tiefblau:#0A1949;--tiefblau-invert:#9BB3E5;--cyber-gelb:#FFC700;--signalrot:#C81E2D;--signalrot-invert:#FF6B6B;--taktikgruen:#37503C;--taktikgruen-invert:#89A487;--stahlgrau:#555A64;
--bg:#FFFFFF;--bg-elevated:#F7F7F2;--bg-sunken:#ECEDEE;--surface:#FFFFFF;--surface-2:#F4F5F7;--fg1:#0A1949;--fg2:#2A2F3A;--fg3:#555A64;--fg4:#8892A4;--border-1:#DDE3ED;--border-2:#C7CFDD;--border-strong:#0A1949;
--accent:#0A1949;--accent-fg:#FFFFFF;--accent-hover:#142363;--signal:#C81E2D;--success:#37503C;--focus:#FFC700;
--font-sans:"Aptos",-apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;--font-mono:"Aptos Mono","JetBrains Mono",ui-monospace,"SF Mono",Menlo,Consolas,monospace;
--radius-sm:4px;--radius-md:6px;--radius-pill:999px}
@media (prefers-color-scheme:dark){:root{--bg:#0A1949;--bg-elevated:#0E1F5A;--bg-sunken:#07103A;--surface:#0E1F5A;--surface-2:#14266B;--fg1:#FFFFFF;--fg2:#E0E6F4;--fg3:#9BB3E5;--fg4:#6577A7;--border-1:rgba(155,179,229,.18);--border-2:rgba(155,179,229,.32);--border-strong:#9BB3E5;--accent:#FFC700;--accent-fg:#0A1949;--accent-hover:#FFD636;--signal:#FF6B6B;--success:#89A487}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg2);font:15px/1.5 var(--font-sans)}
header{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;padding:32px 48px 16px;border-bottom:1px solid var(--border-1)}
.brand{display:flex;align-items:center;gap:16px}.brand img{display:block;width:56px;height:56px}
.eyebrow{font-size:11px;font-weight:700;letter-spacing:.18em;text-transform:uppercase;color:var(--fg3);margin:0 0 8px}
h1{font-size:32px;line-height:1.2;font-weight:700;letter-spacing:-.02em;color:var(--fg1);margin:0}
h2{font-size:20px;line-height:1.2;font-weight:600;color:var(--fg1);margin:0 0 16px}
nav{display:flex;gap:4px;padding:0 48px;border-bottom:1px solid var(--border-1)}
nav button{background:none;border:0;border-bottom:2px solid transparent;color:var(--fg3);font:inherit;font-weight:600;padding:12px 16px;cursor:pointer;transition:opacity .15s ease-out}
nav button:hover{opacity:.7}nav button[aria-selected=true]{color:var(--fg1);border-bottom-color:var(--cyber-gelb)}
main{padding:32px 48px 64px;max-width:1200px}
section[hidden]{display:none}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:16px;margin-bottom:32px}
.tile{background:var(--surface);border:1px solid var(--border-1);border-radius:var(--radius-md);padding:16px}
.tile .v{font-size:32px;font-weight:700;color:var(--fg1);letter-spacing:-.02em;font-variant-numeric:tabular-nums}
.tile .l{font-size:11px;font-weight:700;letter-spacing:.18em;text-transform:uppercase;color:var(--fg3)}
.tile .s{font-size:13px;color:var(--fg3)}
.card{background:var(--surface);border:1px solid var(--border-1);border-radius:var(--radius-md);padding:24px;margin-bottom:24px}
table{width:100%;border-collapse:collapse}th{text-align:left;font-size:11px;font-weight:700;letter-spacing:.18em;text-transform:uppercase;color:var(--fg3);padding:8px 12px;border-bottom:1px solid var(--border-2)}
td{padding:12px;border-bottom:1px solid var(--border-1);vertical-align:middle}tr:last-child td{border-bottom:0}
.mono{font-family:var(--font-mono);font-size:.92em}.muted{color:var(--fg3)}.empty{color:var(--fg3);padding:12px}
a{color:var(--fg1);text-underline-offset:3px}
.pill{display:inline-flex;align-items:center;gap:6px;font-size:11px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;padding:3px 10px;border-radius:var(--radius-pill);border:1px solid var(--border-2);color:var(--fg2)}
.dot{width:8px;height:8px;border-radius:50%;background:var(--fg4)}.dot.run{background:var(--success)}.dot.you{background:var(--cyber-gelb)}.dot.err{background:var(--signal)}
.bar{height:3px;background:var(--bg-sunken);overflow:hidden;border-radius:2px}.bar i{display:block;height:100%;background:var(--cyber-gelb)}
label.f{display:block;font-size:13px;font-weight:600;color:var(--fg1);margin-bottom:4px}
.hint{font-size:13px;color:var(--fg3);margin:4px 0 0}
select,input[type=text],input[type=password],input[type=number]{font:inherit;color:var(--fg1);background:var(--bg);border:1px solid var(--border-2);border-radius:var(--radius-md);padding:8px 10px;min-width:160px}
select:focus,input:focus,button:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:24px}
.btn{font:inherit;font-weight:600;border-radius:var(--radius-md);padding:10px 20px;cursor:pointer;border:1px solid var(--accent);background:var(--accent);color:var(--accent-fg);transition:transform .08s ease-out,background .15s ease-out}
.btn:hover{background:var(--accent-hover)}.btn:active{transform:scale(.98)}.btn[disabled]{opacity:.5;cursor:default}
.actions{display:flex;align-items:center;gap:16px;margin-top:24px}
.msg{font-size:13px}.msg.ok{color:var(--success)}.msg.err{color:var(--signal)}
details.fold>summary{display:flex;align-items:baseline;gap:16px;cursor:pointer;list-style:none}details.fold>summary::-webkit-details-marker{display:none}
details.fold>summary::before{content:"▸";color:var(--fg3);transition:transform .15s ease-out}details.fold[open]>summary::before{transform:rotate(90deg)}
details.fold>summary .eyebrow{margin:0}details.fold[open]>summary{margin-bottom:8px}
tr.sub td{padding-top:0}#t-run tr:has(+tr.sub) td{border-bottom:0}
.warn{color:var(--signal)}ol.steps{list-style:none;margin:0;padding:0;max-height:360px;overflow:auto}
ol.steps li{padding:4px 0;border-bottom:1px solid var(--border-1);font-size:13px;overflow-wrap:anywhere}ol.steps li:first-child{font-weight:600}
ol.steps .tool{display:inline-block;min-width:72px;color:var(--fg3)}ol.steps li.note{color:var(--fg3);font-style:italic}
td.prog{min-width:240px;width:30%}#t-run td.mono,#t-run .nw{white-space:nowrap}.prog .pct{font-size:22px;font-weight:700;color:var(--fg1);font-variant-numeric:tabular-nums;letter-spacing:-.02em}
.prog .eta{font-size:13px;color:var(--fg3);margin-left:10px}.prog .eta.late{color:var(--cyber-gelb)}
.pbar{display:flex;gap:3px;height:8px;margin:2px 0 6px}.pbar span{position:relative;background:var(--bg-sunken);border-radius:2px;overflow:hidden}
.pbar span i{position:absolute;inset:0 auto 0 0;background:var(--cyber-gelb)}.pbar span.cur{outline:1px solid rgba(255,199,0,.5)}
.plabels{display:flex;gap:3px;font-size:10px;letter-spacing:.08em;text-transform:uppercase;color:var(--fg4);white-space:nowrap}.plabels span{overflow:hidden;text-overflow:ellipsis}.plabels span.cur{color:var(--fg1);font-weight:700}
ul.tasks{list-style:none;margin:8px 0 0;padding:0;font-size:13px;max-height:360px;overflow:auto}ul.tasks li{padding:3px 0;color:var(--fg3)}
ul.tasks li.done{color:var(--fg2)}ul.tasks li.now{color:var(--fg1);font-weight:600}ul.tasks b{display:inline-block;width:20px;color:var(--success)}ul.tasks li.now b{color:var(--cyber-gelb)}
ul.plan{list-style:none;margin:0 0 8px;padding:0}ul.plan li{display:flex;align-items:baseline;gap:10px;padding:6px 0;border-bottom:1px solid var(--border-1);font-size:14px}ul.plan li:last-child{border-bottom:0}
ul.plan .st{flex:0 0 18px;text-align:center;font-weight:700;color:var(--fg4)}ul.plan .done .st{color:var(--success)}ul.plan .doing .st{color:var(--fg1)}ul.plan .blocked .st{color:var(--signal)}
ul.plan .pill.auto{border-color:var(--cyber-gelb);color:var(--fg1);white-space:nowrap}ul.plan li.isauto .st{color:var(--cyber-gelb)}
ul.plan .pk{flex:0 0 18px;align-self:center;display:flex}ul.plan .pk input{width:18px;height:18px;margin:0;accent-color:var(--accent);cursor:pointer}ul.plan .pk input:disabled{cursor:default;opacity:.45}
ul.plan label.tx{cursor:pointer}@media (max-width:700px){ul.plan li{flex-wrap:wrap}ul.plan .tx{flex:1 1 calc(100% - 60px)}ul.plan .pk{align-self:flex-start;margin-top:2px}}ul.plan .done .tx{color:var(--fg3)}ul.plan .doing .tx{font-weight:600;color:var(--fg1)}ul.plan .tx{flex:1}ul.plan .ref{white-space:nowrap}
.proj{border-top:1px solid var(--border-1);padding:12px 0}.proj:first-of-type{border-top:0;padding-top:0}
.proj>summary{flex-wrap:wrap}.proj .pname{font-weight:700;color:var(--fg1)}.proj .pbar{flex:0 0 120px;align-self:center}
.phase{margin:8px 0 0 26px}.phase>summary{font-size:13px;font-weight:600;color:var(--fg2)}.phase .eyebrow{color:var(--fg1)}
.stamp{font-size:13px;color:var(--fg3);text-align:right}
.seg{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px}.seg label{display:block;border:1px solid var(--border-2);border-radius:var(--radius-md);padding:12px 16px;cursor:pointer}
.seg label:has(input:checked){border:2px solid var(--border-strong);background:var(--bg-elevated)}.seg b{color:var(--fg1)}.seg span{display:block;font-size:13px;color:var(--fg3);margin-left:24px}
.tg{display:inline-flex;border:1px solid var(--border-2);border-radius:var(--radius-pill);overflow:hidden;font-size:13px;white-space:nowrap}.tg label{padding:4px 12px;color:var(--fg3);cursor:pointer}
.tg input{position:absolute;opacity:0;pointer-events:none}.tg label:has(input:checked){background:var(--accent);color:var(--accent-fg);font-weight:600}.tg label:has(input:focus-visible){outline:2px solid var(--focus)}
.tg.sm{font-size:12px}.tg.sm label{padding:2px 8px}
.tg.off{opacity:.6}.tg.off label{cursor:default}
.btn.stop{background:none;color:var(--signal);border-color:var(--signal)}.btn.stop.on{background:var(--signal);color:#fff}
.banner{border:1px solid var(--signal);color:var(--signal);border-radius:var(--radius-md);padding:8px 12px;margin-bottom:16px;font-weight:600}
.times{display:flex;gap:8px;align-items:center;margin-top:8px}.times input{min-width:0;width:110px}
main:has(#claude:not([hidden])){max-width:none;padding-top:16px;padding-bottom:16px}
.cbar{display:flex;flex-wrap:wrap;align-items:center;gap:12px 24px;margin-bottom:12px}.cbar .sp{flex:1}
.switch{display:inline-flex;align-items:center;gap:10px;font-weight:600;color:var(--fg1);cursor:pointer}
.switch input{appearance:none;position:relative;width:44px;height:24px;margin:0;border-radius:var(--radius-pill);background:var(--border-2);cursor:pointer;transition:background .15s ease-out}
.switch input::after{content:"";position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:50%;background:#fff;transition:transform .15s ease-out}
.switch input:checked{background:var(--cyber-gelb)}.switch input:checked::after{transform:translateX(20px);background:#0A1949}
.btn.small{padding:6px 14px;font-size:13px;background:none;color:var(--fg1);border-color:var(--border-2)}.btn.small:hover{background:var(--surface-2)}
#term{height:calc(100dvh - 330px);min-height:320px;background:#07103A;border-radius:var(--radius-md);padding:12px;overflow:hidden}#term.auto{box-shadow:0 0 0 2px var(--cyber-gelb)}
.keys{display:none;flex-wrap:wrap;gap:8px;margin-top:8px}@media (pointer:coarse){.keys{display:flex}}
@media (max-width:700px){header,nav,main{padding-left:16px;padding-right:16px}nav{overflow-x:auto}}
</style></head>
<body>
<header><div class="brand"><img src="/logo.png" alt="" width="56" height="56"><div><p class="eyebrow">ORRYX · Software Factory</p><h1>Konsole</h1></div></div><div class="stamp" id="stamp">Lade …</div></header>
<nav role="tablist">
<button role="tab" aria-selected="true" data-tab="uebersicht">Übersicht</button>
<button role="tab" aria-selected="false" data-tab="claude">Claude</button>
<button role="tab" aria-selected="false" data-tab="rollen">Rollen</button>
<button role="tab" aria-selected="false" data-tab="betrieb">Betrieb</button>
<button role="tab" aria-selected="false" data-tab="zugaenge">Zugänge</button>
</nav>
<main>
<section id="uebersicht">
  <div class="tiles">
    <div class="tile"><div class="l">Plätze</div><div class="v" id="k-slots">–</div><div class="bar"><i id="k-bar" style="width:0"></i></div></div>
    <div class="tile"><div class="l">Läufe · 7 Tage</div><div class="v" id="k-runs">–</div><div class="s" id="k-fail"></div></div>
    <div class="tile"><div class="l">Abnahme bestanden</div><div class="v" id="k-acc">–</div><div class="s" id="k-dur"></div></div>
    <div class="tile"><div class="l">API-Kosten · 7 Tage</div><div class="v" id="k-cost">–</div><div class="s">rechnerisch, beim Abo nicht berechnet</div></div>
  </div>
  <div id="night-banner"></div>
  <div class="card"><p class="eyebrow">Projekte · Abarbeitungsplan</p><p class="msg" id="m-plan" role="status" style="margin:0 0 8px"></p><div id="projects"><p class="empty">Lade …</p></div>
  <p class="hint">Haken = die Factory arbeitet den Schritt nachts ab. Hat er noch kein Issue, schreibt sie zuerst die Spec als Pull Request, und du gibst sie mit dem Merge frei. Mehrere Issues eines Schritts laufen nacheinander, jeweils nach dem Merge des vorigen. <b>Review</b> = du mergst selbst, <b>Auto</b> = die Factory mergt nach bestandener Abnahme, sofern im Reiter Betrieb auch der Merge auf Automatik steht. Grau = gerade nichts auszuwählen: läuft schon, wartet auf dein Review, ist blockiert, oder alle Issues sind geschlossen.</p>
  <p class="hint">Quelle ist <span class="mono">PLAN.md</span> im jeweiligen Repo. ✓ fertig · ● in Arbeit · ○ offen · ! blockiert · ☾ Automatik = für die automatische Umsetzung freigegeben (Issue mit Label <span class="mono">auto</span>). Bearbeitet die Factory gerade ein verknüpftes Issue, steht sein Status daneben.</p></div>
  <div class="card" id="c-night"><p class="eyebrow">Nachtliste</p><p class="msg" id="m-night" role="status" style="margin:0 0 8px"></p><table><thead><tr><th>Projekt</th><th>Plan-Schritt</th><th>Issue</th><th>Merge</th><th>Stand</th></tr></thead><tbody id="t-night"></tbody></table>
  <p class="hint" id="night-sum"></p>
  <p class="hint" id="night-merge"></p>
  <p class="hint">Auswählen kannst du oben im Abarbeitungsplan: Haken setzen oder entfernen. Auf der Liste steht jedes Issue mit den Labels <span class="mono">factory</span> und <span class="mono">auto</span>.</p></div>
  <div class="card"><p class="eyebrow">Läuft gerade</p><table><thead><tr><th>Issue</th><th>Phase</th><th>Fortschritt</th><th>Modell</th><th>Seit</th></tr></thead><tbody id="t-run"></tbody></table></div>
  <div class="card" id="c-act" style="overflow-x:auto"><p class="eyebrow">Außerhalb der Factory</p><table><thead><tr><th>Projekt</th><th>Schritt</th><th>Stand</th><th>Dauer</th></tr></thead><tbody id="t-act"></tbody></table>
  <p class="hint">Rollouts und andere Arbeiten, die sich von anderen Rechnern melden. Beendete bleiben 24 Stunden stehen.</p></div>
  <div class="card"><p class="eyebrow">Du bist dran</p><table><tbody id="t-you"></tbody></table></div>
  <div class="card"><p class="eyebrow">Wartet</p><table><tbody id="t-wait"></tbody></table></div>
  <div class="card" id="c-nightly"><p class="eyebrow">Nightly-Tests</p><table><thead><tr><th>Projekt</th><th>Ergebnis</th><th>Letzter Lauf</th><th>Offene Fehler-Issues</th></tr></thead><tbody id="t-nightly"></tbody></table>
  <p class="hint">Nächtliche Testläufe per Cron auf diesem Server. Schlägt ein Lauf fehl, legt er ein Issue mit Label <span class="mono">nightly</span> an. Rot markierte Zeit: seit über 26 Stunden kein Start mehr.</p></div>
</section>
<section id="claude" hidden>
  <div class="card" id="c-off" hidden><h2>Claude-Terminal einrichten</h2><p>Einmal auf dem Factory-Server ausführen: <span class="mono">sudo ./scripts/terminal-password.sh</span> (im Ordner <span class="mono">/opt/software-factory</span>).</p>
  <p class="hint">Das Skript legt ein eigenes Passwort für das Terminal an und zeigt es. Danach diesen Reiter neu öffnen.</p></div>
  <form class="card" id="c-login" hidden><h2>Terminal entsperren</h2>
    <label class="f" for="c-pw">Terminal-Passwort</label><input type="password" id="c-pw" autocomplete="current-password">
    <div class="actions"><button class="btn">Entsperren</button><span class="msg" id="m-login" role="status"></span></div>
    <p class="hint">Eigenes Passwort, nicht das der Konsole. Gilt 12 Stunden in diesem Browser.</p></form>
  <div id="c-on" hidden>
    <div class="cbar">
      <select id="c-repo" aria-label="Projekt"></select>
      <label class="switch"><input type="checkbox" role="switch" id="c-auto"> Autopilot</label>
      <span class="muted" id="c-hint"></span><span class="sp"></span>
      <span class="msg" id="m-term" role="status"></span>
      <button class="btn small" id="c-again" hidden>Verbinden</button>
      <button class="btn small" id="c-restart">Neu starten</button>
      <button class="btn small" id="c-out">Sperren</button>
    </div>
    <div id="term"></div>
    <div class="keys" id="c-keys"><button class="btn small" data-k="esc">Esc</button><button class="btn small" data-k="tab">Tab</button><button class="btn small" data-k="stab">⇧ Tab</button><button class="btn small" data-k="up">↑</button><button class="btn small" data-k="down">↓</button><button class="btn small" data-k="int">Strg+C</button><button class="btn small" data-k="enter">Enter</button></div>
    <p class="hint">Der Autopilot gilt nur für Claude in diesem Terminal. Wie selbstständig die Factory nachts arbeitet, stellst du unter Betrieb mit „Automatik“ ein. Claude mergt hier nie, auch nicht bei eingeschaltetem Automerge. Mit der Maus markierter Text ist kopiert.</p>
  </div>
</section>
<section id="rollen" hidden>
  <div class="card">
    <h2>Modell pro Rolle</h2>
    <table><thead><tr><th>Rolle</th><th>Aufgabe</th><th>Modell</th></tr></thead><tbody id="t-roles"></tbody></table>
    <p class="hint">„Standard“ nimmt das Standardmodell. Eigene Namen, etwa eine feste Modellversion, über „Eigener Wert“.</p>
  </div>
  <div class="card grid2">
    <div><label class="f" for="f-model">Standardmodell</label><select id="f-model"></select><p class="hint">Gilt für jede Rolle ohne eigenes Modell.</p></div>
    <div><label class="f" for="f-gate">Design-Freigabe</label><select id="f-gate"><option value="spec">Wie in requirements.md</option><option value="always">Immer anhalten</option><option value="never">Nie anhalten</option></select><p class="hint">Halt nach design.md und tasks.md, weiter mit Label design-ok.</p></div>
    <div><label class="f" for="f-dphase">Design als eigener Lauf</label><select id="f-dphase"><option value="true">Ja</option><option value="false">Nein, mit der Umsetzung zusammen</option></select></div>
  </div>
  <div class="actions"><button class="btn" id="save-roles">Speichern</button><span class="msg" id="m-roles" role="status"></span></div>
</section>
<section id="betrieb" hidden>
  <div class="card" id="c-auto">
    <p class="eyebrow">Freigaben · Automatik</p>
    <div id="auto-banner"></div>
    <div class="seg" role="radiogroup" aria-label="Freigaben">
      <label><input type="radio" name="a-mode" value="auto"> <b>Automatik</b><span>macht alles ohne Rückfrage, innerhalb der festen Grenzen unten; den Merge stellst du in der Tabelle extra ein</span></label>
      <label><input type="radio" name="a-mode" value="individual"> <b>Individuell pro Rolle</b><span>je Rolle Automatik oder Freigabe durch dich</span></label>
    </div>
    <table style="margin-top:16px"><thead><tr><th>Rolle</th><th>Wo die Factory sonst anhält</th><th>Einstellung</th></tr></thead><tbody id="t-auto"></tbody></table>
    <div class="grid2" style="margin-top:24px">
      <div><label class="f" for="a-scope">Gilt für</label><select id="a-scope"><option value="label">Nur Issues der Nachtliste (Label auto)</option><option value="all">Alle Factory-Issues</option></select></div>
      <div><label class="f" for="a-win">Zeitfenster</label><select id="a-win"><option value="night">Nur im Nachtfenster</option><option value="always">Rund um die Uhr</option></select>
        <div class="times" id="a-times"><input type="time" id="a-from" aria-label="Beginn"> bis <input type="time" id="a-to" aria-label="Ende"></div>
        <p class="hint">Ortszeit des Servers. Die Nachtliste startet nur im Fenster.</p></div>
      <div><label class="f" for="a-runs">Höchstens Läufe pro Nacht</label><input type="number" id="a-runs" min="1" max="50"></div>
      <div><label class="f" for="a-cost">Kostenbremse pro Nacht ($, rechnerisch)</label><input type="number" id="a-cost" min="1" max="1000" step="1"><p class="hint">Danach startet nichts Neues, Laufendes wird fertig.</p></div>
    </div>
    <p class="hint" id="auto-night" style="margin-top:16px"></p>
    <p class="hint">🔒 Fest, nicht abschaltbar: Specs gibst du frei oder dein Projektleiter, nie die Factory selbst. Die Factory deployt nie, auch nicht über einen Merge, und hat keinen Zugriff auf Vault oder Produktion. Rückgaben aus der Abnahme und Zeitlimit gelten weiter. Nach einem Fehlschlag startet die Automatik höchstens einen neuen Versuch.</p>
    <div class="actions"><button class="btn" id="save-auto">Speichern</button><button class="btn stop" id="a-stop">Not-Aus</button><span class="msg" id="m-auto" role="status"></span></div>
  </div>
  <div class="card grid2">
    <div><label class="f" for="f-par">Gleichzeitige Läufe</label><input type="number" id="f-par" min="1" max="8"><p class="hint">Über alle Projekte und Phasen. VM 130 verträgt 1–2.</p></div>
    <div><label class="f" for="f-timeout">Zeitlimit pro Lauf (Minuten)</label><input type="number" id="f-timeout" min="10" max="480"></div>
    <div><label class="f" for="f-mem">Speicher pro Lauf</label><input type="text" id="f-mem" placeholder="3g"></div>
    <div><label class="f" for="f-poll">Abfrage-Intervall (Sekunden)</label><input type="number" id="f-poll" min="15" max="600"></div>
    <div><label class="f" for="f-rework">Rückgaben aus der Abnahme</label><input type="number" id="f-rework" min="0" max="5"><p class="hint">Danach entscheidest du.</p></div>
  </div>
  <div class="actions"><button class="btn" id="save-ops">Speichern</button><span class="msg" id="m-ops" role="status"></span></div>
  <div class="card" style="margin-top:32px"><p class="eyebrow">Projekte</p><table><tbody id="t-repos"></tbody></table>
  <p class="hint">Neues Projekt anbinden: <span class="mono">sudo ./scripts/add-repo.sh &lt;owner/repo&gt;</span> auf VM 130. Update: <span class="mono">sudo factory-rollout</span>.</p></div>
</section>
<section id="zugaenge" hidden>
  <div class="card"><table><tbody id="t-access"></tbody></table>
  <p class="hint">Die Konsole zeigt nur, ob ein Zugang gesetzt ist, nie den Inhalt.</p></div>
</section>
</main>
<script>
const $=(s)=>document.querySelector(s);
const esc=(t)=>String(t??"").replace(/[&<>"']/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const PHASE={spec:"Spec",check:"Prüfung",design:"Design",build:"Umsetzung",accept:"Abnahme"};
const PSHORT={spec:"Spec",check:"Prüfung",design:"Design",build:"Umsetzung",accept:"Abnahme"};
function prog(p){if(!p)return '<span class="muted">–</span>';
  const eta=p.overdue?'<span class="eta late">länger als üblich (sonst ~'+p.usualMinutes+' min)</span>':p.remainingMinutes!=null?'<span class="eta">noch ca. '+p.remainingMinutes+' min</span>':'<span class="eta">Restzeit noch unbekannt</span>';
  const how=p.basis==="tasks"?"Anteil abgehakter Aufgaben in tasks.md":"Laufzeit im Vergleich zur üblichen Dauer dieser Phase";
  return '<div title="Schätzung: '+esc(how)+'"><span class="pct">'+p.percent+' %</span>'+eta+'</div>'
    +'<div class="pbar">'+p.phases.map((x)=>'<span'+(x.current?' class="cur"':'')+' style="flex:'+x.weight+'"><i style="width:'+Math.round(x.fill*100)+'%"></i></span>').join("")+'</div>'
    +'<div class="plabels">'+p.phases.map((x)=>'<span'+(x.current?' class="cur"':'')+' style="flex:'+x.weight+'">'+esc(PSHORT[x.key]||x.key)+'</span>').join("")+'</div>';}
function taskList(key,p,openRuns){const t=p&&p.tasks;if(!t||!t.items.length)return "";const k="t:"+key;let cur=false;
  return '<details class="fold steps" data-key="'+esc(k)+'"'+(openRuns.has(k)?" open":"")+'><summary><span class="eyebrow">Aufgaben</span><span class="muted">'+t.done+' von '+t.total+' abgehakt · '+esc(t.file)+'</span></summary><ul class="tasks">'
    +t.items.map((x)=>{let c="",b="○";if(x.done){c="done";b="✓";}else if(!x.human&&!cur){cur=true;c="now";b="▸";}
      return '<li class="'+c+'" style="padding-left:'+(x.level*16)+'px"><b>'+b+'</b>'+esc(x.text)+'</li>';}).join("")+'</ul></details>';}
const clock=(t)=>{const d=new Date(t),today=new Date().toDateString()===d.toDateString();return (today?"":d.toLocaleDateString("de-DE",{day:"2-digit",month:"2-digit"})+" ")+d.toLocaleTimeString("de-DE",{hour:"2-digit",minute:"2-digit"});};
const dur=(s)=>s==null?"–":s<90?s+" s":Math.round(s/60)+" min";
const link=(i)=>i.url?'<a href="'+esc(i.url)+'" target="_blank" rel="noopener">'+esc(i.repo.split("/")[1])+' #'+i.issue+'</a>':esc(i.repo)+' #'+i.issue;
document.querySelectorAll("nav button").forEach((b)=>b.addEventListener("click",()=>{
  document.querySelectorAll("nav button").forEach((x)=>x.setAttribute("aria-selected",String(x===b)));
  document.querySelectorAll("main section").forEach((s)=>s.hidden=s.id!==b.dataset.tab);
  if(b.dataset.tab==="claude")openClaude();
}));
async function api(path,opts){const r=await fetch(path,opts);const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error((d.errors||[r.statusText]).join(" · "));return d;}
const PICKING=new Map(); // Haken, die gerade gespeichert werden
$("#projects").addEventListener("change",async(ev)=>{const c=ev.target;if(!c.dataset.step)return;
  const on=c.checked,m=$("#m-plan");PICKING.set(c.id,on);c.disabled=true;m.className="msg";m.textContent="Speichere …";
  try{const d=await api("/api/plan/pick",{method:"POST",headers:{"Content-Type":"application/json","X-Factory-Console":"1"},body:JSON.stringify({repo:c.dataset.repo,step:c.dataset.step,on})});m.className="msg ok";m.textContent=d.message;}
  catch(e){m.className="msg err";m.textContent=e.message;}
  PICKING.delete(c.id);await loadState();document.getElementById(c.id)?.focus();});
async function loadState(){
  try{
    const s=await api("/api/state");
    $("#k-slots").textContent=s.slots.used+" / "+s.slots.total;
    $("#k-bar").style.width=Math.min(100,100*s.slots.used/Math.max(1,s.slots.total))+"%";
    $("#k-runs").textContent=s.stats.runs;
    $("#k-fail").textContent=s.stats.failed+" fehlgeschlagen · "+s.stats.questions+" Rückfragen";
    $("#k-acc").textContent=s.stats.acceptTotal?s.stats.acceptPassed+" / "+s.stats.acceptTotal:"–";
    $("#k-dur").textContent=s.stats.buildMinutesAvg!=null?"Umsetzung im Schnitt "+s.stats.buildMinutesAvg+" min":"";
    $("#k-cost").textContent=s.stats.costUsd.toFixed(2)+" $";
    const ago=(t)=>{if(!t)return "–";const a=Math.max(0,Math.round((Date.now()-Date.parse(t))/1000));return a<90?a+" s":Math.round(a/60)+" min";};
    const openRuns=new Set([...document.querySelectorAll("#t-run details[open]")].map((d)=>d.dataset.key));
    $("#t-run").innerHTML=s.running.length?s.running.map((j)=>{const key=j.repo+"#"+j.issue,a=j.activity||{steps:[]},idle=j.lastActivityAt?(Date.now()-Date.parse(j.lastActivityAt))/60000:0;
      return '<tr><td><span class="dot run" style="display:inline-block;margin-right:8px"></span>'+link(j)+'<div class="muted">'+esc(j.title)+'</div></td><td>'+esc(PHASE[j.phase]||j.phase)+(j.progress&&j.progress.tasks&&j.progress.tasks.total?' <span class="muted nw">· Aufgabe '+Math.min(j.progress.tasks.done+1,j.progress.tasks.total)+' von '+j.progress.tasks.total+'</span>':j.step?' <span class="muted">· '+esc(j.step)+'</span>':'')+'</td><td class="prog">'+prog(j.progress)+'</td><td class="mono">'+esc(j.model)+'</td><td class="mono" title="Start '+esc(clock(j.startedAt))+'">'+j.minutes+' min</td></tr>'
      +'<tr class="sub"><td colspan="5">'+taskList(key,j.progress,openRuns)+'<details class="fold steps" data-key="'+esc(key)+'"'+(openRuns.has(key)?" open":"")+'><summary><span class="eyebrow">Schritte</span><span class="muted'+(idle>=10?" warn":"")+'">Letzte Aktion vor '+ago(j.lastActivityAt)+' · '+(a.toolCalls||0)+' Aktionen · '+(a.edited||0)+' Dateien geändert</span></summary>'
      +(a.steps.length?'<ol class="steps">'+a.steps.map((x)=>x.kind==="tool"?'<li><span class="tool mono">'+esc(x.tool)+'</span> <span class="mono">'+esc(x.text)+'</span></li>':'<li class="note">'+esc(x.text)+'</li>').join("")+'</ol>':'<p class="empty">Noch keine Schritte.</p>')
      +'</details></td></tr>';}).join(""):'<tr><td class="empty">Kein Lauf aktiv.</td></tr>';
    const row=(i,cls)=>'<tr><td><span class="dot '+cls+'" style="display:inline-block;margin-right:8px"></span>'+link({...i,issue:i.number})+' <span class="muted">'+esc(i.title)+'</span></td><td style="text-align:right"><span class="pill">'+esc(i.stageName)+'</span></td></tr>';
    const you=s.issues.filter((i)=>i.human),wait=s.issues.filter((i)=>!i.human);
    $("#t-you").innerHTML=you.length?you.map((i)=>row(i,i.stage==="failed"?"err":"you")).join(""):'<tr><td class="empty">Nichts offen.</td></tr>';
    $("#t-wait").innerHTML=wait.length?wait.map((i)=>row(i,"")).join(""):'<tr><td class="empty">Keine Warteschlange.</td></tr>';
    renderNight(s);
    const ACT={running:["Läuft","run"],ok:["Fertig","run"],failed:["Fehlgeschlagen","err"],cancelled:["Abgebrochen","err"],lost:["Ohne Abschluss",""]};
    const act=(a)=>{const [label,cls]=a.stale?["Keine Meldung","you"]:ACT[a.state]||["Unbekannt",""],live=a.state==="running";
      return '<tr><td><span class="dot '+cls+'" style="display:inline-block;margin-right:8px"></span><strong style="color:var(--fg1)">'+esc(a.project)+'</strong><div class="muted">'+esc(a.title)+'</div></td>'
        +'<td>'+esc((live?a.step:a.summary||a.step)||"–")+'</td>'
        +'<td><span class="pill">'+esc(label)+'</span>'+(a.stale?'<div class="warn">seit '+ago(a.updatedAt)+'</div>':'')+'</td>'
        +'<td class="mono" title="Start '+esc(clock(a.startedAt))+'">'+(live?ago(a.startedAt):dur(Math.round((Date.parse(a.finishedAt||a.updatedAt)-Date.parse(a.startedAt))/1000))+'<div class="muted">'+esc(clock(a.finishedAt||a.updatedAt))+'</div>')+'</td></tr>';};
    const acts=[...s.activities.running,...s.activities.recent];
    $("#t-act").innerHTML=acts.length?acts.map(act).join(""):'<tr><td class="empty" colspan="4">'+(s.activities.enabled?'Gerade nichts gemeldet.':'Noch nicht eingerichtet: <span class="mono">sudo ./scripts/activity-token.sh</span> auf diesem Server.')+'</td></tr>';
    const NRES={passed:["Bestanden","run"],failed:["Fehlgeschlagen","err"],running:["Läuft","you"],unknown:["Unbekannt",""]};
    $("#t-nightly").innerHTML=(s.nightly||[]).map((n)=>{const [label,cls]=NRES[n.state]||NRES.unknown,dauer=n.startedAt&&n.finishedAt?dur(Math.round((Date.parse(n.finishedAt)-Date.parse(n.startedAt))/1000)):"";
      return '<tr><td><span class="dot '+cls+'" style="display:inline-block;margin-right:8px"></span><strong style="color:var(--fg1)">'+esc(n.repo.split("/")[1])+'</strong><div class="muted">'+esc(n.name)+'</div></td>'
        +'<td><span class="pill">'+esc(label)+'</span>'+(n.summary?'<div class="muted mono" style="font-size:13px">'+esc(n.summary)+'</div>':'')+(n.issueUrl?'<div><a href="'+esc(n.issueUrl)+'" target="_blank" rel="noopener">Issue dieses Laufs</a></div>':'')+'</td>'
        +'<td class="mono'+(n.stale?" warn":"")+'" title="'+esc(n.log?"Log: "+n.log:"")+'">'+(n.startedAt?esc(clock(n.finishedAt||n.startedAt)):"–")+(dauer?'<div class="muted">'+dauer+'</div>':'')+(n.stale?'<div>überfällig</div>':'')+'</td>'
        +'<td>'+(n.openIssues.length?n.openIssues.map((i)=>'<div><a class="mono" href="'+esc(i.url)+'" target="_blank" rel="noopener">#'+i.number+'</a> <span class="muted">'+esc(i.title)+'</span></div>').join("")+'<div><a class="muted" href="'+esc(n.issuesUrl)+'" target="_blank" rel="noopener">alle anzeigen</a></div>':'<span class="muted">keine</span>')+'</td></tr>';}).join("")||'<tr><td class="empty" colspan="4">Noch kein Lauf erfasst. Der Cronjob schreibt seinen Stand nach <span class="mono">'+esc(s.nightlyDir||"")+'/&lt;owner&gt;_&lt;repo&gt;.json</span>, sobald er mit dem aktuellen Skript läuft.</td></tr>';
    const openProj=new Set([...document.querySelectorAll("#projects details[open]")].map((d)=>d.dataset.key));
    const firstLoad=!$("#projects details");
    const SYM={done:"✓",doing:"●",open:"○",blocked:"!"};
    const step=(r,x)=>{const k=x.id||x.text,pid="pk-"+r.repo+"|"+k,p=x.pick,busy=PICKING.get(pid);
      return '<li class="'+x.status+(x.auto?" isauto":"")+'"><span class="pk">'+(p?'<input type="checkbox" id="'+esc(pid)+'" data-repo="'+esc(r.repo)+'" data-step="'+esc(k)+'" title="'+esc(p.hint)+'"'+((busy===undefined?p.checked:busy)?" checked":"")+(p.enabled&&busy===undefined?"":" disabled")+'>':'')+'</span><span class="st">'+SYM[x.status]+'</span>'
      +(p&&p.enabled?'<label class="tx" for="'+esc(pid)+'" title="'+esc(p.hint)+'">'+esc(x.text)+'</label>':'<span class="tx"'+(p?' title="'+esc(p.hint)+'"':'')+'>'+esc(x.text)+'</span>')
      +(x.live?'<span class="pill"><span class="dot '+(x.liveHuman?"you":"run")+'"></span>'+esc(x.live)+'</span>':'')
      +(x.auto?'<span class="pill auto" title="Für die automatische Umsetzung freigegeben (Label auto, Nachtliste)">☾ Automatik</span>':'')
      +((x.mergeJobs||[]).length?'<span class="muted" style="font-size:13px">Merge</span>'+mergeToggle("pl",r.repo,x.mergeJobs,x.mergeAuto,s.automation.merge==="auto"):'')
      +(x.refs||[]).map((r)=>'<a class="ref mono" href="'+esc(r.url)+'" target="_blank" rel="noopener">#'+r.number+'</a>').join(" ")+'</li>';};
    const phase=(r,p)=>{const key=r.repo+"|"+p.title,open=firstLoad?p.current:openProj.has(key);
      return '<details class="fold phase" data-key="'+esc(key)+'"'+(open?" open":"")+'><summary><span class="eyebrow">'+esc(p.title||"Schritte")+(p.current?" · aktuell":"")+'</span><span class="muted">'+p.done+' von '+p.total+' fertig</span></summary>'
        +(p.steps.length?'<ul class="plan">'+p.steps.map((x)=>step(r,x)).join("")+'</ul>':'<p class="empty">Noch keine Schritte.</p>')+'</details>';};
    const focused=document.activeElement&&document.activeElement.dataset.step?document.activeElement.id:"";
    $("#projects").innerHTML=s.projects.length?s.projects.map((r)=>{const name=r.repo.split("/")[1],key=r.repo,open=firstLoad||openProj.has(key);
      if(r.state!=="ok")return '<div class="proj"><span class="dot '+(r.state==="missing"?"err":"")+'" style="display:inline-block;margin-right:8px"></span><a class="pname" href="'+esc(r.repoUrl)+'" target="_blank" rel="noopener">'+esc(name)+'</a> '
        +(r.state==="missing"?'<span class="warn">Kein PLAN.md im Repo. Die Factory nimmt hier keine neuen Issues an.</span>':'<span class="muted">Plan gerade nicht lesbar'+(r.error?": "+esc(r.error):"")+'</span>')+'</div>';
      const cur=r.phases.find((p)=>p.current);
      return '<details class="fold proj" data-key="'+esc(key)+'"'+(open?" open":"")+'><summary><a class="pname" href="'+esc(r.repoUrl)+'" target="_blank" rel="noopener">'+esc(name)+'</a>'
        +'<span>'+(cur?'Phase <strong style="color:var(--fg1)">'+esc(cur.title)+'</strong> · '+cur.done+' von '+cur.total+' Schritten fertig':'Alle Schritte fertig')+'</span>'
        +'<span class="pbar bar"><i style="width:'+(cur&&cur.total?Math.round(100*cur.done/cur.total):100)+'%"></i></span>'
        +'<a class="muted" href="'+esc(r.planUrl)+'" target="_blank" rel="noopener">PLAN.md</a></summary>'
        +r.phases.map((p)=>phase(r,p)).join("")+'</details>';}).join(""):'<p class="empty">Kein Projekt angebunden.</p>';
    if(focused)document.getElementById(focused)?.focus();
    $("#t-repos").innerHTML=s.repos.map((r)=>'<tr><td class="mono">'+esc(r)+'</td><td class="muted" style="text-align:right">'+s.issues.filter((i)=>i.repo===r).length+' offene Issues</td></tr>').join("")||'<tr><td class="empty">Kein Projekt angebunden.</td></tr>';
    $("#t-access").innerHTML=[["Claude",s.access.claude],["GitHub-Login",s.access.github],["PR-Vorschau",s.access.preview],["Meldungen von außen",s.access.activity],["Claude-Terminal",s.access.terminal]].map(([k,v])=>'<tr><td>'+k+'</td><td class="mono" style="text-align:right">'+esc(v)+'</td></tr>').join("");
    const age=s.lastTickAt?Math.round((Date.now()-Date.parse(s.lastTickAt))/1000):null;
    $("#stamp").innerHTML=(s.lastError?'<span style="color:var(--signal)">Letzter Durchlauf mit Fehler</span><br>':'')+(age==null?"Runner startet …":"Letzter Durchlauf vor "+(age<90?age+" s":Math.round(age/60)+" min"));
  }catch(e){$("#stamp").textContent="Keine Verbindung: "+e.message;}
}
const AROLES=[["check","Prüfung","Rückfrage bei unklarer Spec, Fehlschlag","trifft Annahmen und schreibt sie ins Issue"],
  ["design","Design","Design-Review (Label design-ok), Fehlschlag","hält nur an, wenn die Spec „Design-Freigabe: ja“ verlangt"],
  ["build","Umsetzung","Rückfrage, Fehlschlag","Annahmen statt Rückfrage"],
  ["accept","Abnahme","Rückfrage, Fehlschlag","Annahmen statt Rückfrage, Rückgaben-Grenze bleibt"]];
const MERGING=new Map();
function mergeToggle(where,repo,nums,auto,allowed){const key=repo+"#"+nums.join(","),busy=MERGING.get(key),on=busy===undefined?auto:busy,name="mg-"+where+"-"+key;
  const opt=(v,t)=>'<label><input type="radio" name="'+esc(name)+'" value="'+(v?1:0)+'" data-merge="'+esc(nums.join(","))+'" data-repo="'+esc(repo)+'"'+(on===v?" checked":"")+(busy===undefined?"":" disabled")+'>'+t+'</label>';
  return '<span class="tg sm" role="radiogroup" aria-label="Merge für #'+esc(nums.join(", #"))+'" title="'+(on&&!allowed?"Steht auf Auto, aber im Reiter Betrieb ist der Merge auf Freigabe. Das hat Vorrang.":on?"Die Factory mergt nach bestandener Abnahme selbst":"Du prüfst und mergst selbst")+'">'+opt(true,"Auto")+opt(false,"Review")+'</span>'
    +(on&&!allowed?' <span class="warn" style="font-size:13px;white-space:nowrap">Betrieb: Freigabe</span>':'');}
document.addEventListener("change",async(ev)=>{const c=ev.target;if(!c.dataset||!c.dataset.merge)return;
  const repo=c.dataset.repo,key=repo+"#"+c.dataset.merge,auto=c.value==="1",m=$("#m-plan"),n=$("#m-night");
  const say=(cls,t)=>{for(const x of [m,n]){x.className="msg "+cls;x.textContent="";}const x=c.name.startsWith("mg-nl-")?n:m;x.textContent=t;};
  MERGING.set(key,auto);say("","Speichere …");
  try{const d=await api("/api/plan/merge",{method:"POST",headers:{"Content-Type":"application/json","X-Factory-Console":"1"},body:JSON.stringify({repo,issues:c.dataset.merge.split(",").map(Number),auto})});say("ok",d.message);}
  catch(e){say("err",e.message);}
  MERGING.delete(key);loadState();});
function nightSummary(a){const n=a.night||{};if(!n.start)return "Noch kein Durchlauf seit dem Start.";
  const win=a.window?(n.inside?"Nachtfenster offen":"Nachtfenster zu, öffnet um "+a.window.from):"Rund um die Uhr";
  return win+" · "+(a.window?(n.inside?"diese Nacht":"letzte Nacht"):"letzte 24 Stunden")+": "+n.runs+" von "+a.maxRunsPerNight+" Läufen"+(n.running?" (+"+n.running+" laufend)":"")+" · "+(n.costUsd||0).toFixed(2)+" $ von "+a.maxCostPerNight+" $"+(n.blocked?" · <span class=warn>"+esc(n.blocked)+"</span>":"");}
function renderNight(s){const a=s.automation;if(!a)return;
  const ban=a.paused?'<div class="banner">Not-Aus aktiv: Die Factory startet nichts. Fortsetzen unter Betrieb.</div>':"";
  $("#night-banner").innerHTML=ban;$("#auto-banner").innerHTML=ban;
  $("#night-sum").innerHTML=nightSummary(a);$("#auto-night").innerHTML=nightSummary(a);
  const stop=$("#a-stop");stop.textContent=a.paused?"Fortsetzen":"Not-Aus";stop.classList.toggle("on",!!a.paused);stop.dataset.paused=a.paused?"1":"";
  $("#night-merge").innerHTML=a.merge==="auto"?"Merge im Betrieb: <b>Automatik</b>. Jobs auf Auto mergt die Factory selbst, alle anderen du.":"Merge im Betrieb: <b>Freigabe</b>. Das hat Vorrang, du mergst alles selbst, auch Jobs auf Auto.";
  const list=s.nightList||[];
  $("#t-night").innerHTML=list.length?list.map((i)=>'<tr><td>'+esc(i.repo.split("/")[1])+'</td><td>'+(i.step?'<strong style="color:var(--fg1)">'+esc(i.step.id)+'</strong> '+esc(i.step.id?i.step.text.replace(i.step.id,"").trim():i.step.text)+(i.title!==i.step.text?'<div class="muted">'+esc(i.title)+'</div>':''):'<span class="muted">'+esc(i.title)+'</span>')+'</td>'
    +'<td><a class="mono" href="'+esc(i.url)+'" target="_blank" rel="noopener">#'+i.number+'</a></td>'
    +'<td>'+mergeToggle("nl",i.repo,[i.number],i.mergeAuto,a.merge==="auto")+(i.mergeNote&&i.mergeAuto&&a.merge==="auto"?'<div class="warn" style="font-size:13px">Wartet: '+esc(i.mergeNote.replace(/\x60/g,""))+'</div>':'')+'</td>'
    +'<td><span class="pill"><span class="dot '+(i.running?"run":i.human?(i.stage==="failed"?"err":"you"):"")+'"></span>'+esc(i.waitsFor?"Wartet auf Merge von #"+i.waitsFor:!i.running&&!i.human&&!i.now&&a.window&&!a.night.inside&&i.stage!=="done"?"Wartet aufs Fenster":i.stageName)+'</span></td></tr>').join("")
    :'<tr><td class="empty" colspan="5">Nichts auf der Nachtliste.</td></tr>';}
let CFG=null,CHOICES=[],ALIASES=[];
const has=(list,r)=>(list||[]).some((x)=>x.toLowerCase()===r.toLowerCase());
function modelName(v){return (CHOICES.concat(ALIASES).find((m)=>m.value===v)||{label:v}).label;}
function modelSelect(id,value,allowDefault){
  const opts=(allowDefault?['<option value="">Standard</option>']:[]).concat(CHOICES.concat(ALIASES.filter((m)=>m.value===value)).map((m)=>'<option value="'+esc(m.value)+'"'+(m.value===value?" selected":"")+'>'+esc(m.label)+'</option>'));
  const custom=value&&!CHOICES.concat(ALIASES).some((m)=>m.value===value);
  opts.push('<option value="__custom"'+(custom?" selected":"")+'>Eigener Wert …</option>');
  return '<select id="'+id+'" data-custom="'+esc(custom?value:"")+'">'+opts.join("")+'</select>';
}
function readModel(sel){if(sel.value!=="__custom")return sel.value;const v=prompt("Modellname",sel.dataset.custom||"");return v===null?null:v.trim();}
async function loadConfig(){
  const d=await api("/api/config");CFG=d.config;CHOICES=d.choices;ALIASES=d.aliases;
  $("#t-roles").innerHTML=d.roles.map((r)=>'<tr><td><strong style="color:var(--fg1)">'+esc(r.name)+'</strong></td><td class="muted">'+esc(r.what)+'</td><td>'+modelSelect("r-"+r.key,(CFG.models||{})[r.key]||"",true)+' <span class="muted mono" title="'+esc(d.effective[r.key])+'">→ '+esc(modelName(d.effective[r.key]))+'</span></td></tr>').join("");
  $("#f-model").outerHTML=modelSelect("f-model",CFG.model||"opus",false);
  $("#f-gate").value=CFG.designGate||"spec";$("#f-dphase").value=String(CFG.designPhase!==false);
  const A=Object.assign({mode:"individual",roles:{},scope:"label",window:{from:"22:00",to:"06:00"},maxRunsPerNight:10,maxCostPerNight:25},CFG.automation||{});
  document.querySelectorAll('input[name="a-mode"]').forEach((r)=>r.checked=r.value===A.mode);
  $("#t-auto").innerHTML=AROLES.map(([k,n,stop,auto])=>{const v=(A.roles||{})[k]==="auto"?"auto":"approve";
    return '<tr><td><strong style="color:var(--fg1)">'+n+'</strong></td><td class="muted">'+stop+'</td><td><span class="tg" data-role="'+k+'"><label><input type="radio" name="ar-'+k+'" value="auto"'+(v==="auto"?" checked":"")+'>Automatik</label><label><input type="radio" name="ar-'+k+'" value="approve"'+(v==="approve"?" checked":"")+'>Freigabe</label></span> <span class="muted" style="font-size:13px">'+auto+', 1 neuer Versuch nach Fehlschlag</span></td></tr>';}).join("")
    +'<tr><td><strong style="color:var(--fg1)">Merge</strong></td><td class="muted">PR wartet im Review</td><td><span class="tg" id="a-merge"><label><input type="radio" name="a-merge" value="auto"'+(A.merge==="auto"?" checked":"")+'>Automatik</label><label><input type="radio" name="a-merge" value="approve"'+(A.merge!=="auto"?" checked":"")+'>Freigabe</label></span> <span class="muted" style="font-size:13px">Automatik mergt nur Nachtjobs, die in der Nachtliste auch auf Auto stehen, nach bestandener Abnahme, mit grünen Checks und ohne Konflikt. Freigabe hat immer Vorrang.</span></td></tr>'
    +(CFG.repos||[]).map((r)=>'<tr><td><strong style="color:var(--fg1)">'+esc(r.split("/")[1])+'</strong></td><td class="muted">Projekt</td><td><label><input type="checkbox" data-lead="'+esc(r)+'"'+(has(A.leadRepos,r)?" checked":"")+'> Projektleiter darf freigeben</label> &nbsp; <label><input type="checkbox" data-mdef="'+esc(r)+'"'+(has(A.mergeRepos,r)?" checked":"")+'> Neue Nachtjobs auf Automerge</label></td></tr>').join("");
  $("#a-scope").value=A.scope;$("#a-win").value=A.window?"night":"always";$("#a-from").value=(A.window||{}).from||"22:00";$("#a-to").value=(A.window||{}).to||"06:00";
  $("#a-runs").value=A.maxRunsPerNight;$("#a-cost").value=A.maxCostPerNight;syncAuto();
  $("#f-par").value=CFG.maxParallel??2;$("#f-timeout").value=CFG.jobTimeoutMinutes??90;$("#f-mem").value=CFG.containerMemory??"3g";$("#f-poll").value=CFG.pollSeconds??60;$("#f-rework").value=CFG.maxReworks??2;
}
async function save(body,msg,btn){
  btn.disabled=true;msg.className="msg";msg.textContent="Speichere …";
  try{await api("/api/config",{method:"POST",headers:{"Content-Type":"application/json","X-Factory-Console":"1"},body:JSON.stringify(body)});
    msg.className="msg ok";msg.textContent="Gespeichert. Gilt ab dem nächsten Lauf.";await loadConfig();}
  catch(e){msg.className="msg err";msg.textContent=e.message;}
  btn.disabled=false;
}
$("#save-roles").addEventListener("click",(ev)=>{
  const models={};for(const r of ["spec","check","design","build","accept","improve"]){const v=readModel($("#r-"+r));if(v===null)return;models[r]=v;}
  const model=readModel($("#f-model"));if(model===null)return;
  save({model,models,designGate:$("#f-gate").value,designPhase:$("#f-dphase").value==="true"},$("#m-roles"),ev.currentTarget);
});
$("#save-ops").addEventListener("click",(ev)=>save({maxParallel:+$("#f-par").value,jobTimeoutMinutes:+$("#f-timeout").value,containerMemory:$("#f-mem").value.trim(),pollSeconds:+$("#f-poll").value,maxReworks:+$("#f-rework").value},$("#m-ops"),ev.currentTarget));
function syncAuto(){const all=$('input[name="a-mode"]:checked')?.value==="auto";
  document.querySelectorAll("#t-auto .tg[data-role]").forEach((t)=>{const ins=[...t.querySelectorAll("input")];
    if(all&&!t.classList.contains("off")){t.dataset.prev=ins.find((i)=>i.checked)?.value||"approve";ins.forEach((i)=>i.checked=i.value==="auto");}
    if(!all&&t.classList.contains("off")&&t.dataset.prev)ins.forEach((i)=>i.checked=i.value===t.dataset.prev);
    t.classList.toggle("off",all);ins.forEach((i)=>i.disabled=all);});
  $("#a-times").hidden=$("#a-win").value!=="night";}
document.querySelectorAll('input[name="a-mode"]').forEach((r)=>r.addEventListener("change",syncAuto));
$("#a-win").addEventListener("change",syncAuto);
$("#save-auto").addEventListener("click",(ev)=>{const mode=$('input[name="a-mode"]:checked')?.value||"individual",roles={};
  if(mode==="individual")for(const [k] of AROLES)roles[k]=$('input[name="ar-'+k+'"]:checked')?.value||"approve";
  const automation={mode,merge:$('input[name="a-merge"]:checked')?.value||"approve",scope:$("#a-scope").value,window:$("#a-win").value==="night"?{from:$("#a-from").value,to:$("#a-to").value}:null,maxRunsPerNight:+$("#a-runs").value,maxCostPerNight:+$("#a-cost").value};
  if(mode==="individual")automation.roles=roles;
  automation.leadRepos=[...document.querySelectorAll("[data-lead]:checked")].map((c)=>c.dataset.lead);automation.mergeRepos=[...document.querySelectorAll("[data-mdef]:checked")].map((c)=>c.dataset.mdef);
  save({automation},$("#m-auto"),ev.currentTarget).then(loadState);});
$("#a-stop").addEventListener("click",async(ev)=>{await save({automation:{paused:!ev.currentTarget.dataset.paused}},$("#m-auto"),ev.currentTarget);loadState();});
let TERM=null,FIT=null,WS=null;
const post=(path,body)=>api(path,{method:"POST",headers:{"Content-Type":"application/json","X-Factory-Console":"1"},body:JSON.stringify(body||{})});
const termMsg=(t,err)=>{const m=$("#m-term");m.className="msg"+(err?" err":"");m.textContent=t;};
function showAutopilot(on){$("#c-auto").checked=on;$("#term").classList.toggle("auto",on);
  $("#c-hint").textContent=on?"An: Claude steuert die Factory ohne Rückfrage":"Aus: Claude fragt vor jedem Eingriff in die Factory";}
async function openClaude(){
  let s;try{s=await api("/api/terminal");}catch(e){termMsg(e.message,true);return;}
  $("#c-off").hidden=s.enabled;$("#c-login").hidden=!s.enabled||s.loggedIn;$("#c-on").hidden=!s.loggedIn;
  if(!s.enabled)return;
  if(!s.loggedIn){$("#c-pw").focus();return;}
  showAutopilot(s.autopilot);
  const sel=$("#c-repo"),keep=sel.value||localStorage.getItem("claude-repo")||s.open[0];
  sel.innerHTML=s.repos.map((r)=>'<option value="'+esc(r)+'">'+esc(r.split("/")[1])+(s.open.includes(r)?" · offen":"")+'</option>').join("");
  if(s.repos.includes(keep))sel.value=keep;
  if(s.outdated)termMsg("Neue Version bereit, sie greift nach „Neu starten“.");
  if(!s.repos.length){termMsg("Kein Projekt angebunden.",true);return;}
  try{await loadTerm();}catch(e){termMsg("Terminal ließ sich nicht laden.",true);return;}
  if(!WS)connect();else FIT.fit();
  TERM.focus();
}
const script=(src)=>new Promise((ok,no)=>{const e=document.createElement("script");e.src=src;e.onload=ok;e.onerror=no;document.head.append(e);});
async function loadTerm(){
  if(TERM)return;
  const css=document.createElement("link");css.rel="stylesheet";css.href="/vendor/xterm.css";document.head.append(css);
  await script("/vendor/xterm.js");await script("/vendor/addon-fit.js");await script("/vendor/addon-web-links.js");
  TERM=new Terminal({fontFamily:getComputedStyle(document.body).getPropertyValue("--font-mono"),fontSize:14,scrollback:0,macOptionClickForcesSelection:true,
    theme:{background:"#07103A",foreground:"#E0E6F4",cursor:"#FFC700",selectionBackground:"#3A4F9A"}});
  FIT=new FitAddon.FitAddon();TERM.loadAddon(FIT);
  TERM.loadAddon(new WebLinksAddon.WebLinksAddon((ev,uri)=>window.open(uri,"_blank","noopener")));
  TERM.open($("#term"));FIT.fit();
  TERM.onData((d)=>send({t:"in",d}));
  TERM.onResize(({cols,rows})=>send({t:"size",cols,rows}));
  // tmux meldet markierten Text per OSC 52. Ohne HTTPS gibt es navigator.clipboard nicht, darum der Weg über ein Textfeld.
  TERM.parser.registerOscHandler(52,(data)=>{const b=data.slice(data.indexOf(";")+1);if(!b||b==="?")return true;
    let text;try{text=new TextDecoder().decode(Uint8Array.from(atob(b),(c)=>c.charCodeAt(0)));}catch{return true;}
    const t=document.createElement("textarea");t.value=text;t.style.cssText="position:fixed;opacity:0";document.body.append(t);t.select();
    if(document.execCommand("copy")){termMsg("Kopiert");setTimeout(()=>{if($("#m-term").textContent==="Kopiert")termMsg("");},1500);}
    t.remove();TERM.focus();return true;});
  new ResizeObserver(()=>{if(!$("#claude").hidden)FIT.fit();}).observe($("#term"));
}
function send(m){if(WS&&WS.readyState===1)WS.send(JSON.stringify(m));}
function connect(){
  const repo=$("#c-repo").value,old=WS;WS=null;if(old)old.close();
  localStorage.setItem("claude-repo",repo);TERM.reset();$("#c-again").hidden=true;termMsg("Verbinde …");
  const ws=WS=new WebSocket((location.protocol==="https:"?"wss://":"ws://")+location.host+"/api/terminal/ws?"+new URLSearchParams({repo,cols:TERM.cols,rows:TERM.rows}));
  ws.binaryType="arraybuffer";
  ws.onopen=()=>{if(WS===ws){termMsg("");send({t:"size",cols:TERM.cols,rows:TERM.rows});}};
  ws.onmessage=(ev)=>{if(WS===ws)TERM.write(new Uint8Array(ev.data));};
  ws.onclose=(ev)=>{if(WS!==ws)return;WS=null;$("#c-again").hidden=false;
    termMsg(ev.reason||"Verbindung getrennt, die Sitzung läuft weiter.",ev.code!==1000);};
}
$("#c-login").addEventListener("submit",async(ev)=>{ev.preventDefault();const m=$("#m-login");
  try{await post("/api/terminal/login",{password:$("#c-pw").value});m.textContent="";$("#c-pw").value="";await openClaude();}
  catch(e){m.className="msg err";m.textContent=e.message;$("#c-pw").select();}});
$("#c-repo").addEventListener("change",()=>{connect();TERM.focus();});
$("#c-again").addEventListener("click",async()=>{await openClaude();});
$("#c-auto").addEventListener("change",async(ev)=>{const on=ev.currentTarget.checked;
  try{await post("/api/terminal/autopilot",{on});showAutopilot(on);}catch(e){showAutopilot(!on);termMsg(e.message,true);}if(TERM)TERM.focus();});
$("#c-restart").addEventListener("click",async()=>{if(!confirm("Terminal neu starten? Das beendet, was Claude gerade tut, in allen Projekten. Gespräche und Dateien bleiben."))return;
  const old=WS;WS=null;if(old)old.close();termMsg("Starte neu …");
  try{await post("/api/terminal/restart");await openClaude();}catch(e){termMsg(e.message,true);}});
$("#c-out").addEventListener("click",async()=>{const old=WS;WS=null;if(old)old.close();if(TERM)TERM.reset();await post("/api/terminal/logout").catch(()=>{});openClaude();});
const KEYS={esc:"\\x1b",tab:"\\t",stab:"\\x1b[Z",up:"\\x1b[A",down:"\\x1b[B",int:"\\x03",enter:"\\r"};
$("#c-keys").addEventListener("click",(ev)=>{const k=KEYS[ev.target.dataset.k];if(k){send({t:"in",d:k});TERM.focus();}});
loadState();loadConfig().catch((e)=>{$("#m-roles").className="msg err";$("#m-roles").textContent=e.message;});
setInterval(loadState,15000);
</script>
</body></html>`;
