// Software Factory – Runner
// Läuft dauerhaft auf dem Server. Holt GitHub Issues mit dem Label "factory",
// startet pro Issue einen Docker-Container mit Claude Code und hält Labels und Board aktuell.
// Er schreibt selbst nie Code. Das macht der Agent im Container.

import {
  appendFileSync, closeSync, constants, existsSync, fchownSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync,
  rmSync, statSync, writeFileSync, writeSync, chownSync,
} from "node:fs";
import { createHash, type Hash } from "node:crypto";
import { uptime } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { NO_PLAN_TAG, PLAN_FILE, noPlanText, parsePlan, type Plan } from "./plan.ts";
import {
  AUTO_PROMPT, AUTO_RETRIES, autoFor, automationOf, budgetLeft, listed, mergeAllowed, usageSince, type Automation, type AutoRole,
} from "./automation.ts";
import { CONFLICT_REASON, autoMergeJobs, isAutoMergeJob, setAutoMergeJobs, tryMerge } from "./automerge.ts";
import { claudeTokens } from "./usage.ts";
import { AppAuth, jobToken, plainLogin, renewTokens, repoOfArgs, type GithubApp, type TokenRole } from "./ghapp.ts";
import { baseId, cleanImages, cleaningImages, projectImage } from "./images.ts";
import { ROLLOUT_TEXT, claudeLimit, limitFor, limitText, readLimits, rolloutPending, writeLimit, type ClaudeLimits } from "./limits.ts";
import { maintenanceOf, maintenanceText, reportMaintenance } from "./maintenance.ts";
import { byPriority, fetchDispatch, flagStatus, flagsOf, type Dispatch } from "./schedule.ts";
import { leadActive, mergeAlerts, mergeApproved, syncStatus, watchMerges } from "./lead.ts";
import { ensureLabel, stepOf, SPEC_TAG, fetchOpenIssues, unmetNeeds, waitText, waitsFor, type OpenIssue } from "./picks.ts";
import { isAcceptanceStep, readSuite, suiteCommand, suiteDue, suiteFailText, suiteFile, suiteGate, suiteSummary, suiteText, suitesDir, writeSuite, type SuiteState } from "./suite.ts";
import { history, median } from "./history.ts";
import { readEnergy } from "./energy.ts";
import { rollouts } from "./rollouts.ts";
import { collectSignals, readSignals } from "./signals.ts";
import { improveDue, inboxRepo, parseRequests, readInbox, reportsDir, saveReport, sendRequests, type ImproveConfig } from "./improve.ts";
import { SPEC_DIRS, SPEC_DIR_RE } from "./specdir.ts";
import {
  beat, collectFinal, containerOf, dropJob, findPlace, forgetHome, killOnWorker, pushTokens, runOnWorker, syncWorkers, freeOn, workerJobs, workerLock, workersOf,
  type Place, type WorkerConfig,
} from "./workers.ts";
import { HANDBOOK_MOUNT, companyPrompt, languageOf, syncHandbook, validHandbookRepo } from "./handbook.ts";
import {
  CODEX_DIR, FAMILIES, afterError, catalogFile, chooseAgent, claudeFallback, configWarnings, isOpenAI, dropCodexHome, jobCodexHome, keySpendThisMonth, lastRefresh, loginStale,
  openaiOf, plusLoginExists, priceFor, readCatalog, readState, renewHome, takeRenewed, writeState, type AgentChoice, type OpenAIConfig,
  safetyChoice,
} from "./openai.ts";

export type Config = {
  repos: string[];
  label: string;
  /** Wie viele Agent-Läufe gleichzeitig, über alle Phasen und Repos (Prüfung, Bau, Abnahme, Verbesserung) */
  maxParallel: number;
  model: string;
  workflow: string;
  pollSeconds: number;
  jobTimeoutMinutes: number;
  image: string;
  dataDir: string;
  containerMemory: string;
  /** Wie oft die Abnahme zurück in die Entwicklung geben darf. Danach entscheidet der Mensch. */
  maxReworks: number;
  /** Uhrzeit (deutsche Zeit), ab der scripts/auto-rollout.sh neue Stände der Factory einspielt. Vorgabe 07:00 */
  rolloutAt?: string;
  /** GitHub-Nutzer, deren Kommentare die Factory als Antwort oder Änderungswunsch annimmt (zusätzlich zum eigenen Login) */
  allowedUsers?: string[];
  project?: { owner: string; number: number };
  /** Factory-Repo, in dem der Verbesserungs-Lauf Vorschläge als Pull Request öffnet */
  factoryRepo?: string;
  /** Repo mit dem Firmenhandbuch. Jede Station bekommt es nur lesbar unter /handbook (siehe handbook.ts). Vorgabe: keins */
  handbookRepo?: string;
  /** Sprache, in der die Stationen schreiben: "de" (Vorgabe) oder "en" */
  language?: string;
  /** Tägliche Auswertung durch Data (zusätzlich zu `factory-improve`), siehe improve.ts. Vorgabe: ab 05:00 */
  improve?: ImproveConfig;
  /** Vorschau pro PR mit Passwortschutz (Nutzer "factory"). Mit domain über HTTPS, sonst http://<host>:<4000+slot> */
  preview?: { host: string; domain?: string; password: string; max?: number; memory?: string };
  /** Modell pro Rolle, fehlende Rollen nehmen `model` */
  models?: Partial<Record<Phase | "improve", string>>;
  /** Architektur als eigener Lauf vor der Umsetzung. Standard: an */
  designPhase?: boolean;
  /** Halt nach dem Design: "spec" = wie in requirements.md ("Design-Freigabe: ja"), "always", "never". Standard: "spec" */
  designGate?: "spec" | "always" | "never";
  /** Weboberfläche (Konsole) im Heimnetz. Aktiv, sobald ein Passwort gesetzt ist. Login: factory / password.
   *  statusToken: nur Lesen von /api/status bzw. Heimdall-Kachel (Authorization: Bearer <statusToken>).
   *  activityToken: nur Melden an /api/activity (siehe activity.ts) und /api/energy (siehe energy.ts). */
  /** Projektleiter je Repo: Anbieter (heute nur "claude") und Link zum Chat, den die Konsole öffnet */
  leads?: Record<string, { provider?: string; chatUrl?: string }>;
  console?: { port?: number; password: string; statusToken?: string; activityToken?: string };
  /** Automatik (siehe automation.ts). Fehlt der Block, hält die Factory wie bisher überall an. */
  automation?: Partial<Automation>;
  /** Als GitHub App arbeiten statt mit dem gh-Login des Servers (siehe ghapp.ts und docs/github-app.md) */
  githubApp?: GithubApp;
  /** OpenAI über Codex CLI: Reserve-Schlüssel, Monatsgrenze, gleichzeitige Läufe (siehe openai.ts). models.<rolle> = "openai:sol" */
  openai?: OpenAIConfig;
  /** Weitere Rechner, die bei vollen Plätzen Jobs übernehmen (siehe workers.ts und docs/zuarbeiter.md). Vorgabe: keine */
  workers?: WorkerConfig[];
};

type Comment = { author: { login: string } | null; body: string; createdAt: string };
type Issue = { number: number; title: string; body: string; url: string; labels: { name: string }[]; comments: Comment[] };
export type Container = { name: string; repo: string; issue: number; phase: Phase; mode: string; model?: string; auto?: boolean; running: boolean; startedAt: string; finishedAt: string; exitCode: number;
  /** codex = OpenAI-Modell über Codex CLI, sonst Claude Code. auth: plus, key oder claude */
  agent?: string; auth?: string;
  /** safety = Wiederholung mit Claude nach einer Sicherheitssperre von OpenAI */
  fallback?: string;
  /** Zuarbeiter, auf dem der Lauf ist. Fehlt beim Master. away = gerade nicht erreichbar, lost = Grund, warum er als verloren gilt */
  host?: string; away?: boolean; lost?: string;
  /** Vom Kernel beendet, weil der Arbeitsspeicher nicht reichte */
  oom?: boolean };
export type Phase = "spec" | "check" | "design" | "build" | "accept";
/** merge = Standard-Branch ohne Agent hereinholen und prüfen, conflict = ein Agent löst nur den Konflikt (siehe finishMerge) */
type Mode = "new" | "answer" | "change-request" | "retry" | "rework" | "merge" | "conflict";

export const CONFIG_PATH = process.env.FACTORY_CONFIG ?? "/etc/software-factory/config.json";
const MARK = "<!-- software-factory:";
// Status eines Issues (Label factory:<status>) und die Spalte dazu auf dem Board
// column = vorhandene Board-Spalte mitbenutzen, statt eine neue anzulegen (neue Spalten setzen die Zuordnung aller Karten zurück)
export const STATUS: Record<string, { name: string; color: string; description: string; column?: string }> = {
  new: { name: "Neu", color: "GRAY", description: "Angelegt, die Factory hat es noch nicht geprüft" },
  spec: { name: "Spec wird geschrieben", color: "BLUE", description: "Die Factory schreibt requirements.md", column: "In Prüfung" },
  spec_review: { name: "Spec-Freigabe", color: "PINK", description: "Die Spec liegt als Pull Request vor, der Merge gibt sie frei", column: "Rückfrage" },
  checking: { name: "In Prüfung", color: "BLUE", description: "Die Factory prüft Spec bzw. Bug-Beschreibung" },
  question: { name: "Rückfrage", color: "YELLOW", description: "Die Factory braucht eine Antwort von dir" },
  rejected: { name: "Abgelehnt", color: "RED", description: "So nicht baubar, die Spec muss überarbeitet werden" },
  approved: { name: "Freigegeben", color: "PURPLE", description: "Prüfung bestanden, wartet auf einen freien Platz" },
  designing: { name: "Design", color: "ORANGE", description: "Ein eigener Agent schreibt design.md und tasks.md" },
  design_review: { name: "Design-Review", color: "PINK", description: "design.md und tasks.md liegen vor, wartet auf das Label design-ok" },
  designed: { name: "Design fertig", color: "PURPLE", description: "Design steht, wartet auf einen freien Platz für die Umsetzung" },
  working: { name: "In Arbeit", color: "ORANGE", description: "Umsetzung, Tests" },
  accepting: { name: "Abnahme", color: "BLUE", description: "Ein unabhängiger Agent testet den Pull Request" },
  review: { name: "Review", color: "PINK", description: "PR und Vorschau sind bereit, du bist dran" },
  done: { name: "Fertig", color: "GREEN", description: "Gemergt" },
  failed: { name: "Fehlgeschlagen", color: "RED", description: "Technisch hängen geblieben, Kommentar startet neuen Versuch" },
};
export const STEPS: Record<string, string> = { architecture: "Architektur", implementing: "Umsetzung", verifying: "Tests" };
// Alte Labels (vor dem neuen Status-Modell) → neue
const LEGACY: Record<string, string> = {
  queued: "new", triage: "checking", investigating: "working", implementing: "working",
  verifying: "working", pr: "review", waiting: "question",
};
let CONTAINER_UID = 1001; // Nutzer im Job-Image, wird beim Start aus dem Image gelesen
/** GitHub-Login, unter dem die Factory kommentiert. Nur Marker dieses Logins zählen als Factory-Zustand. */
let FACTORY_LOGIN = "";
export const setFactoryLogin = (login: string) => { FACTORY_LOGIN = login; };
export const factoryLogin = () => FACTORY_LOGIN;
/** Gesetzt, wenn die Factory als GitHub App arbeitet. FACTORY_LOGIN ist dann nur noch der Mensch, dem der Server gehört. */
let APP: AppAuth | null = null;
export const setApp = (app: AppAuth | null) => { APP = app; };
export const appSlug = () => APP?.slug ?? "";
const asApp = (repo: string) => !!APP?.covers(repo);

/** Was die Konsole anzeigt: offene Issues je Repo nach dem letzten Durchlauf */
export type ConsoleIssue = { repo: string; number: number; title: string; url: string; stage: string; needsSpec?: boolean;
  /** Letzte Meldung der Factory im Issue: seit wann es in diesem Stand steht */
  since?: string;
  /** Warum Automerge diesen Pull Request gerade nicht mergt */
  mergeNote?: string };
/** Abarbeitungsplan je Repo nach dem letzten Durchlauf. state "error": GitHub nicht erreichbar, Plan unbekannt. */
export type PlanInfo = { state: "ok" | "missing" | "error"; plan?: Plan; url?: string; error?: string; checkedAt: string };
export const consoleState = {
  issues: new Map<string, ConsoleIssue[]>(), plans: new Map<string, PlanInfo>(), nightlyIssues: new Map<string, NightlyIssue[]>(),
  /** Alle offenen Issues je Repo, auch ohne Label "factory": Grundlage für die Checkboxen im Plan */
  openIssues: new Map<string, OpenIssue[]>(),
  /** Einsatzplan des Projektleiters je Repo, null = keiner da */
  dispatch: new Map<string, Dispatch | null>(),
  lastTickAt: "", lastError: "",
  /** Stand der Automatik nach dem letzten Durchlauf: Fenster, Verbrauch der letzten 24 Stunden, warum gerade nichts startet */
  /** Laufende volle Testreihen, belegen je einen Platz */
  suites: 0,
  night: { runs: 0, costUsd: 0, running: 0, blocked: "" },
};

// ---------- Nächtliche Testläufe ----------
// Lange Tests startet die Factory nach Bedarf selbst (suite.ts). Ein eigener Cronjob eines Zielrepos kann seinen Stand weiter melden, nach
// NIGHTLY_DIR/<owner>_<repo>.json. Die Konsole zeigt ihn an; offene Issues mit Label "nightly" holt der Runner.
export const NIGHTLY_DIR = process.env.FACTORY_NIGHTLY_DIR ?? "/var/lib/factory-nightly";
export const NIGHTLY_LABEL = "nightly";
export type NightlyIssue = { number: number; title: string; url: string; createdAt: string };
export const nightlyFile = (dir: string, repo: string) => join(dir, `${repo.replace("/", "_").toLowerCase()}.json`);

function log(event: string, data: Record<string, unknown> = {}) {
  console.log(JSON.stringify({ t: new Date().toISOString(), event, ...data }));
}

/** Label, mit dem der Mensch das Design freigibt */
export const DESIGN_OK_LABEL = "design-ok";

/** Modell für eine Rolle: models.<rolle>, sonst model */
export const modelFor = (cfg: Config, role: Phase | "improve") => cfg.models?.[role] || cfg.model;

/** Wer eine Rolle jetzt ausführt: Claude Code wie bisher oder Codex mit OpenAI-Modell (Plus, sonst Schlüssel, sonst Rückfall auf Claude) */
export function pickAgent(cfg: Config, role: Phase | "improve"): AgentChoice {
  const wanted = modelFor(cfg, role);
  if (!isOpenAI(wanted)) return { agent: "claude", model: wanted, auth: "claude" };
  const fallback = claudeFallback(cfg.model);
  if (role === "improve") return { agent: "claude", model: fallback, auth: "claude", note: "Der Verbesserungs-Lauf nutzt immer Claude" };
  return chooseAgent({
    wanted, fallback, openai: openaiOf(cfg.openai), plusLogin: plusLoginExists(), keySet: !!process.env.OPENAI_API_KEY,
    keySpent: keySpendThisMonth(readJobFile(join(cfg.dataDir, "metrics.jsonl"), 5_000_000) ?? ""),
    state: readState(cfg.dataDir), catalog: readCatalog(cfg.dataDir),
  });
}

export function loadConfig(path = CONFIG_PATH): Config {
  const c = JSON.parse(readFileSync(path, "utf8"));
  return {
    label: "factory", maxParallel: 2, model: "opus", workflow: "kiro", pollSeconds: 60,
    jobTimeoutMinutes: 90, image: "software-factory-job:latest", dataDir: "/var/lib/software-factory",
    containerMemory: "3g", maxReworks: 2, ...c,
    // Der Workflow "starter-kit" wurde durch "kiro" ersetzt; alte Configs laufen weiter
    ...(c.workflow === "starter-kit" ? { workflow: "kiro" } : {}),
  };
}

export async function run(cmd: string[], opts: { input?: string; env?: Record<string, string>; timeoutMs?: number } = {}): Promise<string> {
  const proc = Bun.spawn(cmd, {
    stdin: opts.input !== undefined ? new Blob([opts.input]) : "ignore",
    stdout: "pipe", stderr: "pipe",
    env: { ...process.env, ...opts.env },
  });
  // Kein Aufruf darf den Runner dauerhaft blockieren
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; proc.kill(); }, opts.timeoutMs ?? 5 * 60_000);
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited,
  ]).finally(() => clearTimeout(timer));
  if (timedOut) throw new Error(`${cmd.slice(0, 3).join(" ")}: Zeitlimit überschritten`);
  if (code !== 0) throw new Error(`${cmd.slice(0, 3).join(" ")}: ${err.trim() || out.trim()}`);
  return out;
}
export const gh = async (args: string[], input?: string) => {
  const repo = APP ? repoOfArgs(args) : null;
  return run(["gh", ...args], { input, ...(repo && asApp(repo) ? { env: { GH_TOKEN: await APP!.token(repo, "runner") } } : {}) });
};

/** GitHub-Zugang für einen Container: als App ein eigener Token mit den Rechten der Station, sonst der gh-Login des Servers */
async function githubAccess(cfg: Config, name: string, repo: string, role: TokenRole): Promise<{ args: string[]; env: Record<string, string> }> {
  if (!asApp(repo)) return { args: ["-e", "GH_TOKEN"], env: { GH_TOKEN: (await gh(["auth", "token"])).trim() } };
  const dir = await jobToken(APP!, cfg.dataDir, name, repo, role, CONTAINER_UID), author = await APP!.gitAuthor(repo);
  return { args: ["-v", `${dir}:/run/gh:ro`, "-e", `FACTORY_GIT_NAME=${author.name}`, "-e", `FACTORY_GIT_EMAIL=${author.email}`,
    ...(role === "accept" ? ["-e", "FACTORY_SHOTS_LATER=1"] : [])], env: {} };
}

/**
 * Firmenhandbuch für einen Lauf in `repo`. Nur für private Repos: Eine Station schreibt in ihr Repo, in einem öffentlichen
 * könnten interne Regeln landen. Lässt sich das nicht klären, läuft sie ohne Handbuch.
 */
async function handbookFor(cfg: Config, repo: string): Promise<string | null> {
  const from = cfg.handbookRepo;
  if (!from) return null;
  if (!validHandbookRepo(from)) { log("config:warning", { warning: "handbookRepo muss die Form besitzer/repo haben" }); return null; }
  const priv = await gh(["api", `repos/${repo}`, "--jq", ".private"]).then((s) => s.trim() === "true").catch(() => false);
  if (!priv) { log("handbook:skipped", { repo, reason: "Repo ist öffentlich oder nicht lesbar" }); return null; }
  const read = async (args: string[]) => run(["gh", ...args], asApp(from) ? { env: { GH_TOKEN: await APP!.token(from, "handbook") } } : {});
  return syncHandbook(read, from, cfg.dataDir, log).catch((e) => { log("handbook:error", { repo: from, error: String(e).slice(0, 300) }); return null; });
}
export const docker = (args: string[], env?: Record<string, string>, timeoutMs?: number) => run(["docker", ...args], { env, timeoutMs });

// ---------- Dateien aus Job-Ordnern ----------
// Der Container kann in seinem Job-Ordner beliebige Dateien anlegen, auch Symlinks auf Dateien des Servers.
// Der Runner läuft als root: Er liest und schreibt dort deshalb nur normale Dateien und folgt keinen Links.

/** Liest eine normale Datei (keine Symlinks, keine Geräte oder Pipes). Bei großen Dateien das Ende. */
export const readJobFile = (path: string, maxBytes = 1_000_000): string | null => readJobBytes(path, maxBytes)?.toString("utf8") ?? null;
export function readJobBytes(path: string, maxBytes: number): Buffer | null {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { return null; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return null;
    const len = Math.min(st.size, maxBytes);
    const start = st.size - len;
    const buf = Buffer.alloc(len);
    let off = 0;
    while (off < len) {
      const n = readSync(fd, buf, off, len - off, start + off);
      if (n <= 0) break;
      off += n;
    }
    return buf.subarray(0, off);
  } finally { closeSync(fd); }
}

/** Legt eine Datei neu an (ein vorhandener Link wird entfernt, nicht verfolgt) und übergibt sie dem Container-Nutzer. */
export function writeJobFile(path: string, content: string | Uint8Array, uid = CONTAINER_UID, gid = uid) {
  rmSync(path, { force: true });
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
  // writeSync schreibt womöglich nur einen Teil
  const data = typeof content === "string" ? Buffer.from(content) : content;
  try { for (let off = 0; off < data.length;) off += writeSync(fd, data, off); fchownSync(fd, uid, gid); } finally { closeSync(fd); }
}

export const readJobJson = (path: string, maxBytes = 200_000): any => {
  try { return JSON.parse(readJobFile(path, maxBytes) ?? ""); } catch { return null; }
};

// ---------- Test-Zugänge pro Repo ----------

/** Eine Datei je Repo mit Zugängen zu Testsystemen: /etc/software-factory/repo-env/<besitzer>__<repo>.env (klein geschrieben) */
const REPO_ENV_DIR = join(dirname(CONFIG_PATH), "repo-env");
export const repoEnvFile = (repo: string, dir = REPO_ENV_DIR) => join(dir, `${repo.toLowerCase().replace("/", "__")}.env`);

/** Nur Läufe, die entwickeln oder testen, bekommen die Zugänge. Spec und Prüfung brauchen sie nicht. */
export function repoEnvArgs(repo: string, phase: Phase, dir = REPO_ENV_DIR): string[] {
  const file = repoEnvFile(repo, dir);
  return ["design", "build", "accept"].includes(phase) && existsSync(file) ? ["--env-file", file] : [];
}

/** Geheime Werte aus allen repo-env-Dateien (erkannt am Namen), damit redact() sie entfernen kann */
export function repoSecrets(dir = REPO_ENV_DIR): string[] {
  let files: string[] = [];
  try { files = readdirSync(dir).filter((f) => f.endsWith(".env")); } catch { return []; }
  const values = files.flatMap((f) => readFileSync(join(dir, f), "utf8").split(/\r?\n/)).flatMap((line) => {
    const m = line.match(/^([A-Za-z_]\w*)=(.+)$/);
    return m && /SECRET|PASSWOR|KENNWORT|TOKEN|KEY|CLIENT_ID/i.test(m[1]) && !/_(URL|FILE)$/i.test(m[1]) && m[2].trim().length >= 6 ? [m[2].trim()] : [];
  });
  return [...new Set(values)].sort((a, b) => b.length - a.length); // längste zuerst, falls ein Wert im anderen steckt
}

/** Entfernt Zugangsdaten aus Texten, bevor sie öffentlich in GitHub landen. */
export function redact(text: string, secrets = repoSecrets()): string {
  return secrets.reduce((t, s) => t.replaceAll(s, "[Zugangsdaten entfernt]"), text)
    .replace(/sk-ant-[A-Za-z0-9_-]+/g, "[Zugangsdaten entfernt]")
    .replace(/\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g, "[Zugangsdaten entfernt]") // OpenAI-Schlüssel
    .replace(/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, "[Zugangsdaten entfernt]")
    .replace(/(CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY|OPENAI_API_KEY|CODEX_API_KEY|GH_TOKEN|GITHUB_TOKEN)=\S+/g, "$1=[entfernt]");
}

// ---------- Dauerhafter Zustand pro Issue (nur für den Runner) ----------

/**
 * designSha = Commit, mit dem die Architektur design.md festgelegt hat. Die Umsetzung darf design.md danach nicht ändern.
 * acceptedSha = Commit, den die Abnahme mit grünen Pflicht-Checks bestanden hat. Nur diesen Stand darf Automerge mergen.
 * mergeHold = schon gemeldeter Grund, warum Automerge wartet (damit der Hinweis nur einmal kommt)
 */
type IssueState = { lostRetries?: number;
  /** Lauf brach ohne Ergebnis ab (interrupted): next = startet beim nächsten Durchlauf neu, used = das war der eine Neustart.
   *  runStart = Beginn des abgebrochenen Laufs: Kommentare von danach kennt er nicht */
  interrupted?: "next" | "used"; runStart?: string;
  /** Der Zuarbeiter dieses Namens hat den Lauf verloren (Rechner aus, Verbindung weg). Startet woanders neu, ohne einen Versuch zu verbrauchen */
  hostLost?: string;
  /** Der Server selbst ging während des Laufs aus: Neustart beim nächsten Durchlauf, ohne einen Versuch zu verbrauchen. outages = wie oft in dieser Station */
  serverLost?: boolean; movedSha?: string; outages?: number; designSha?: string; autoRetries?: number; acceptedSha?: string; mergeHold?: string;
  /** Wie oft ein Codex-Lauf auf einen anderen Weg (Schlüssel, ältere Version, Claude) umgestellt wurde */
  agentSwitches?: number;
  /** OpenAI hat die Station als Sicherheitsrisiko gesperrt: Sie läuft als Nächstes einmal mit Claude (safetyFallback).
   *  safetyUsed = Stationen, die diese Wiederholung schon hatten */
  safetyRetry?: Phase; safetyUsed?: Phase[];
  /** Konflikt eines abgenommenen Pull Requests: auto = Lauf ohne Agent, agent-next = Agent soll ran, agent = Agent läuft.
   *  mergeFrom = der abgenommene Stand, mergeNote = was der Lauf ohne Agent gemeldet hat, merges = Versuche an dieser Aufgabe */
  merging?: "auto" | "agent-next" | "agent"; mergeFrom?: string; mergeNote?: string; merges?: number };
/** So oft holt die Factory bei einer Aufgabe den Standard-Branch von selbst herein. Danach entscheidet der Mensch. */
export const MAX_MERGES = 3;
const stateFile = (cfg: Config, repo: string, n: number) => join(cfg.dataDir, "state", `${repo.replace("/", "__")}__${n}.json`);
function getState(cfg: Config, repo: string, n: number): IssueState {
  try { return JSON.parse(readFileSync(stateFile(cfg, repo, n), "utf8")); } catch { return {}; }
}
function setState(cfg: Config, repo: string, n: number, s: IssueState) {
  mkdirSync(join(cfg.dataDir, "state"), { recursive: true });
  writeFileSync(stateFile(cfg, repo, n), JSON.stringify(s));
}

// ---------- GitHub ----------

const stageOf = (issue: { labels: { name: string }[] }) =>
  issue.labels.map((l) => l.name).find((n) => n.startsWith("factory:"))?.slice("factory:".length);

async function setStage(repo: string, issue: Issue, stage: string) {
  const args = ["issue", "edit", String(issue.number), "-R", repo, "--add-label", `factory:${stage}`];
  for (const l of issue.labels) if (l.name.startsWith("factory:") && l.name !== `factory:${stage}`) args.push("--remove-label", l.name);
  await gh(args);
  issue.labels = issue.labels.filter((l) => !l.name.startsWith("factory:")).concat({ name: `factory:${stage}` });
}

async function comment(repo: string, n: number, stage: string, text: string) {
  await gh(["issue", "comment", String(n), "-R", repo, "--body-file", "-"], `${MARK}${stage} -->\n${text}`);
}

const loginOf = (c: Comment) => c.author?.login ?? "";
const isAppLogin = (login: string) => !!APP?.slug && plainLogin(login) === APP.slug;
/** Kommentar der Factory selbst: Marker zählen nur, wenn sie vom Login der Factory stammen. Mit App auch die von vor der Umstellung. */
export const isFactoryComment = (c: Comment) => !!FACTORY_LOGIN && (loginOf(c) === FACTORY_LOGIN || isAppLogin(loginOf(c))) && c.body.includes(MARK);
/** Darf dieser Kommentar etwas freigeben? Nie, wenn er unter dem Login entstand, das auch die Stationen benutzen. */
export const mayApprove = (cfg: Config, repo: string, c: Comment) =>
  !c.body.includes(MARK) && isTrusted(cfg, loginOf(c)) && !isAppLogin(loginOf(c)) && (asApp(repo) || loginOf(c) !== FACTORY_LOGIN);
/** Darf diese Person der Factory antworten oder Änderungen wünschen? */
export const isTrusted = (cfg: Config, login: string) =>
  !!login && (login === FACTORY_LOGIN || (cfg.allowedUsers ?? []).some((u) => u.toLowerCase() === login.toLowerCase()));

/** Letzter Kommentar der Factory: Status und Phase aus dem Marker. */
export function lastFactoryMarker(issue: Issue): { status: string; phase?: Phase } | null {
  for (let i = issue.comments.length - 1; i >= 0; i--) {
    if (!isFactoryComment(issue.comments[i])) continue;
    const m = issue.comments[i].body.match(/<!-- software-factory:(\w+)(?::(\w+))? -->/);
    if (m) return { status: m[1], phase: m[2] as Phase | undefined };
  }
  return null;
}

/** Wartet das Issue darauf, dass das Repo eine PLAN.md bekommt? (letzter Factory-Kommentar ist der Plan-Hinweis) */
export function waitsForPlan(issue: Issue): boolean {
  for (let i = issue.comments.length - 1; i >= 0; i--) {
    if (isFactoryComment(issue.comments[i])) return issue.comments[i].body.includes(NO_PLAN_TAG);
  }
  return false;
}

/** PLAN.md aus dem Standard-Branch lesen. Nur ein sicheres "nicht vorhanden" (404) zählt als fehlend. */
async function fetchPlan(repo: string): Promise<PlanInfo> {
  const checkedAt = new Date().toISOString();
  try {
    const f = JSON.parse(await gh(["api", `repos/${repo}/contents/${PLAN_FILE}`]));
    if (f?.type !== "file" || typeof f.content !== "string") return { state: "missing", checkedAt };
    const md = Buffer.from(f.content, f.encoding === "base64" ? "base64" : "utf8").toString("utf8");
    return { state: "ok", plan: parsePlan(md), url: typeof f.html_url === "string" ? f.html_url : undefined, checkedAt };
  } catch (e) {
    const msg = String(e);
    if (/Not Found|HTTP 404/.test(msg)) return { state: "missing", checkedAt };
    return { state: "error", error: msg.slice(0, 200), checkedAt };
  }
}

/** Wie oft die Abnahme seit der letzten Freigabe bzw. dem letzten Review zurückgegeben hat. */
export function reworksSinceApproval(issue: Issue): number {
  let n = 0;
  for (const c of issue.comments.filter(isFactoryComment)) {
    if (c.body.includes(`${MARK}approved:`) || c.body.includes(`${MARK}review:`)) n = 0;
    else if (c.body.includes(`${MARK}rework:`)) n++;
  }
  return n;
}

/** Kommentare berechtigter Menschen nach dem letzten Kommentar der Factory. */
export function humanCommentsSinceFactory(cfg: Config, issue: Issue): Comment[] {
  let last = -1;
  issue.comments.forEach((c, i) => { if (isFactoryComment(c)) last = i; });
  return issue.comments.slice(last + 1).filter((c) => !c.body.includes(MARK) && isTrusted(cfg, loginOf(c)));
}

/** Job-Branch: Die Spec bekommt einen eigenen, weil ihr Pull Request vor dem Bau gemergt wird */
export const branchFor = (n: number, phase?: Phase) => phase === "spec" ? `factory/spec-${n}` : `factory/${n}`;

/** Soll die Factory zu diesem Issue erst die Spec schreiben? Nach dem Merge steht ein Kommentar mit Marker spec_ok im Issue. */
export const needsSpec = (issue: Issue) => (issue.body ?? "").includes(SPEC_TAG)
  && !issue.comments.some((c) => isFactoryComment(c) && c.body.includes(`${MARK}spec_ok`));

/** Hat zuletzt die App selbst dieses Label gesetzt? Ohne App lässt sich das nicht unterscheiden. */
async function labeledByApp(repo: string, n: number, label: string): Promise<boolean> {
  if (!asApp(repo)) return false;
  const actors: string[] = [];
  for (let page = 1; ; page++) {
    const events: any[] = JSON.parse(await gh(["api", `repos/${repo}/issues/${n}/events?per_page=100&page=${page}`]));
    actors.push(...events.filter((e) => e.event === "labeled" && e.label?.name === label).map((e) => String(e.actor?.login ?? "")));
    if (events.length < 100) break;
  }
  return !actors.length || isAppLogin(actors.at(-1)!);
}

async function findPr(repo: string, n: number, state: "open" | "merged" | "all", phase?: Phase) {
  const prs = JSON.parse(await gh(["pr", "list", "-R", repo, "--head", branchFor(n, phase), "--state", state, "--json", "number,url,state"]));
  return prs[0] as { number: number; url: string; state: string } | undefined;
}

// ---------- Board (GitHub Projects, optional) ----------
// Spalten = Standardfeld "Status" des Boards. Zusatzfeld "Schritt" zeigt bei "In Arbeit" den genauen Schritt.

type BoardField = { id: string; options: Record<string, string> };
let board: { id: string; status: BoardField; step: BoardField } | null = null;
const boardItems = new Map<string, { itemId: string; key?: string }>();

async function fieldList(owner: string, number: number) {
  return JSON.parse(await gh(["project", "field-list", String(number), "--owner", owner, "--format", "json"])).fields as any[];
}
const toField = (f: any): BoardField => ({ id: f.id, options: Object.fromEntries((f.options ?? []).map((o: any) => [o.name, o.id])) });

async function initBoard(cfg: Config) {
  if (!cfg.project) return;
  const { owner, number } = cfg.project;
  try {
    const project = JSON.parse(await gh(["project", "view", String(number), "--owner", owner, "--format", "json"]));
    let fields = await fieldList(owner, number);

    // Spalten im Standardfeld "Status" einrichten (ersetzt Todo / In Progress / Done)
    const status = fields.find((f) => f.name === "Status");
    const columns = Object.values(STATUS).filter((s) => !s.column);
    const have = new Set((status?.options ?? []).map((o: any) => o.name));
    if (status && columns.some((s) => !have.has(s.name))) {
      const options = columns.map((s) => `{name: ${JSON.stringify(s.name)}, color: ${s.color}, description: ${JSON.stringify(s.description)}}`).join(", ");
      await gh(["api", "graphql", "-f", `query=mutation { updateProjectV2Field(input: {fieldId: "${status.id}", singleSelectOptions: [${options}]}) { clientMutationId } }`]);
      log("board:columns", { columns: columns.map((s) => s.name) });
    }
    if (!fields.find((f) => f.name === "Schritt")) {
      await gh(["project", "field-create", String(number), "--owner", owner, "--name", "Schritt",
        "--data-type", "SINGLE_SELECT", "--single-select-options", Object.values(STEPS).join(",")]);
    }
    // Altes Zusatzfeld aus der ersten Version entfernen
    const legacy = fields.find((f) => f.name === "Factory");
    if (legacy) await gh(["project", "field-delete", "--id", legacy.id]);

    fields = await fieldList(owner, number);
    board = { id: project.id, status: toField(fields.find((f) => f.name === "Status")), step: toField(fields.find((f) => f.name === "Schritt")) };
    log("board:ready", { project: project.title });
  } catch (e) {
    log("board:error", { error: String(e) });
  }
}

async function syncBoard(cfg: Config, url: string, status: string, step?: string) {
  if (!board || !cfg.project) return;
  const optionId = board.status.options[STATUS[status]?.column ?? STATUS[status]?.name];
  if (!optionId) return;
  const key = `${status}:${step ?? ""}`;
  let entry = boardItems.get(url);
  if (entry?.key === key) return;
  try {
    if (!entry) {
      const item = JSON.parse(await gh(["project", "item-add", String(cfg.project.number), "--owner", cfg.project.owner, "--url", url, "--format", "json"]));
      entry = { itemId: item.id };
      boardItems.set(url, entry);
    }
    await gh(["project", "item-edit", "--id", entry.itemId, "--project-id", board.id, "--field-id", board.status.id, "--single-select-option-id", optionId]);
    const stepId = status === "working" && step ? board.step.options[STEPS[step]] : undefined;
    if (stepId) await gh(["project", "item-edit", "--id", entry.itemId, "--project-id", board.id, "--field-id", board.step.id, "--single-select-option-id", stepId]);
    else await gh(["project", "item-edit", "--id", entry.itemId, "--project-id", board.id, "--field-id", board.step.id, "--clear"]);
    entry.key = key;
  } catch (e) {
    log("board:sync-error", { url, error: String(e) });
  }
}

// ---------- Jobs ----------

const containerName = (repo: string, n: number) => `sf-${repo.replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase()}-${n}`;
export const jobDir = (cfg: Config, repo: string, n: number) => join(cfg.dataDir, "jobs", `${repo.replace("/", "__")}__${n}`);
export const scenarioDir = (cfg: Config, repo: string, n: number) => join(cfg.dataDir, "scenarios", `${repo.replace("/", "__")}__${n}`);
/**
 * Testsperre: eine Datei für alle Jobs, nur lesbar eingebunden. factory-verify und die volle Testreihe sperren sie mit flock,
 * damit auf dem Server immer nur einer testet. Der Kernel gibt sie frei, sobald der Prozess endet, auch nach docker kill.
 */
export const CHECK_LOCK = "/run/factory/checks.lock";
export function lockMount(cfg: Config): string[] {
  const file = join(cfg.dataDir, "locks", "checks.lock");
  mkdirSync(join(cfg.dataDir, "locks"), { recursive: true });
  if (!existsSync(file)) writeFileSync(file, "", { mode: 0o644 });
  return ["-v", `${file}:${CHECK_LOCK}:ro`];
}
const agentLimits = (cfg: Config) => ["--memory", cfg.containerMemory, "--memory-swap", cfg.containerMemory, "--pids-limit", "4096", "--shm-size", "1g"];

/** Nur der Master. Läufe auf Zuarbeitern liefert workers.ts */
export async function listContainers(): Promise<Container[]> {
  const names = (await docker(["ps", "-a", "--filter", "label=software-factory=1", "--format", "{{.Names}}"])).split("\n").filter(Boolean);
  const result: Container[] = [];
  for (const name of names) result.push({ ...containerOf(JSON.parse(await docker(["inspect", name]))[0]), name });
  return result;
}

export function buildPrompt(cfg: Config, repo: string, issue: Issue, phase: Phase, mode: Mode, prUrl?: string, extra?: string, auto = false): string {
  const modeText: Record<Mode, string> = {
    new: "Neuer Lauf",
    answer: "Fortsetzung nach einer Antwort des Menschen (siehe letzte Kommentare)",
    "change-request": `Änderungswunsch zum offenen PR ${prUrl ?? ""} (siehe letzte Kommentare). Arbeite auf demselben Branch weiter, keinen neuen PR öffnen.`,
    retry: "Erneuter Versuch nach einem Fehler (siehe letzte Kommentare für Hinweise)",
    merge: "Standard-Branch hereinholen, ohne Agent",
    conflict: `Konflikt mit dem Standard-Branch am offenen PR ${prUrl ?? ""}. Der Pull Request ist schon abgenommen. Hole den Standard-Branch herein (\`git merge\`), löse nur die Konflikte und was dadurch rot wird, sonst änderst du nichts. Danach pushen und \`built\` mit derselben PR-URL melden, keinen neuen PR öffnen.`,
    rework: `Rückgabe aus der Abnahme: Behebe die Befunde aus dem letzten Kommentar „Abnahme nicht bestanden" am offenen PR ${prUrl ?? ""}.`,
  };
  // Kommentare von nicht berechtigten Personen bekommt der Agent nicht zu sehen
  const comments = issue.comments.map((c) => {
    const who = loginOf(c) || "unbekannt";
    if (isFactoryComment(c)) return `### Factory · ${c.createdAt}\n${c.body.replace(/<!-- software-factory:[\w:]+ -->\n?/g, "")}`;
    if (!isTrusted(cfg, who)) return `### ${who} · ${c.createdAt}\n_(Kommentar ausgeblendet: ${who} ist für die Factory nicht berechtigt. Nicht beachten.)_`;
    return `### ${who} · ${c.createdAt}\n${c.body.replace(/<!-- software-factory:[\w:]+ -->\n?/g, "")}`;
  }).join("\n\n");
  const designSeparate = cfg.designPhase !== false;
  // Mit Automatik fürs Design entfällt "immer anhalten". Verlangt die Spec selbst eine Freigabe, bleibt es beim Halt.
  const gate = auto && cfg.designGate === "always" ? "spec" : cfg.designGate ?? "spec";
  const plan = phase === "check"
    ? ` Das Repo hat einen Abarbeitungsplan in \`${PLAN_FILE}\`. Nenne im Prüfbericht den Plan-Schritt, zu dem das Issue gehört (z. B. „Plan-Schritt: L6“). Passt keiner, schlage einen neuen Schritt vor. \`${PLAN_FILE}\` änderst du in der Prüfung nicht.`
    : phase === "build"
      ? ` Gehört das Issue zu einem Schritt in \`${PLAN_FILE}\`, aktualisiere ihn im selben PR: \`[~]\` mit \`#${issue.number}\` am Zeilenende, solange der Schritt noch nicht ganz erledigt ist, \`[x]\`, wenn dieser PR ihn abschließt. Andere Zeilen von \`${PLAN_FILE}\` änderst du nicht.`
      : "";
  const start = phase === "spec"
    ? `Phase **Spec**: Schreibe nur requirements.md für den Plan-Schritt aus dem Issue, setze nichts um. ` +
      `Der Mensch hat diesen Entwurf angefordert und gibt ihn mit dem Merge frei; das gilt auch, wenn CLAUDE.md im Repo requirements.md dem Menschen vorbehält. ` +
      `Trage in \`${PLAN_FILE}\` beim Schritt \`#${issue.number}\` am Zeilenende ein, sonst änderst du dort nichts. ` +
      `Öffne einen Pull Request von \`${branchFor(issue.number, phase)}\` (ohne „Closes“) und ende mit spec_review oder question.`
    : phase === "check"
    ? `Phase **Prüfung**: Prüfe nur, entwickle nichts. Beginne mit \`factory-report checking "..."\` und ende mit approved (vorher Testszenarien nach /scenarios/scenarios.md), question oder rejected.`
    : phase === "design"
      ? `Phase **Design**: Entwirf nur, setze nichts um. Beginne mit \`factory-report architecture "..."\`. Schreibe design.md und tasks.md (Bug: den roten Test), committe und pushe. ` +
        (gate === "always" ? `Ende mit design_review.` : gate === "never" ? `Ende mit designed.` : `Ende mit design_review, wenn in requirements.md \`Design-Freigabe: ja\` steht, sonst mit designed.`)
      : phase === "build"
        ? designSeparate
          ? `Phase **Umsetzung**: Prüfung und Design sind abgeschlossen (siehe Verlauf). Arbeite tasks.md der Reihe nach ab und hake erledigte Aufgaben ab. design.md ist verbindlich und wird nicht geändert. Beginne mit \`factory-report implementing "..."\`. Ende mit built.`
          : `Phase **Bau**: Die Prüfung ist bestanden (siehe Verlauf). Beginne mit \`factory-report architecture "..."\` (bei Änderungswunsch oder Rückgabe aus der Abnahme direkt mit implementing). Ende mit built.`
        : `Phase **Abnahme**: Du bist der unabhängige Prüfer für den PR ${prUrl ?? ""}. Ende mit accepted, rework oder (nur in der letzten Runde) unresolved.`;
  const phaseName: Record<Phase, string> = { spec: "Spec", check: "Prüfung", design: "Design", build: designSeparate ? "Umsetzung" : "Bau", accept: "Abnahme" };
  return [
    `# Auftrag`,
    `- Repo: ${repo}`, `- Issue: #${issue.number} (${issue.url})`, `- Branch: ${branchFor(issue.number, phase)}`,
    `- Workflow: ${cfg.workflow} (Beschreibung: /factory/workflows/${cfg.workflow}/workflow.md)`,
    `- Phase: ${phaseName[phase]}`,
    `- Modus: ${modeText[mode]}`,
    ...(extra ? [`- ${extra}`] : []),
    ``, `## Issue: ${issue.title}`, ``, issue.body || "_(kein Text)_",
    ``, `## Verlauf`, ``, comments || "_(keine Kommentare)_",
    ``, `Folge dem Factory-Playbook und deinem Rollenprofil (im System-Prompt oder am Anfang dieser Nachricht). ${start}${plan}`,
    ...(auto ? [``, AUTO_PROMPT] : []),
  ].join("\n");
}

/**
 * Job-Image für ein Repo: Standard-Image oder, falls das Repo .factory/Dockerfile hat, ein darauf aufbauendes eigenes.
 * Build-Kontext ist ein flacher Klon des Repos, damit COPY in .factory/Dockerfile auf Repo-Dateien greifen kann.
 * Geklont wird der Branch des Jobs, sobald es ihn gibt, sonst der Standard-Branch. So greift eine Änderung am
 * Dockerfile im Feature-Branch schon beim nächsten Lauf.
 * Der Tag hängt nur am Inhalt (Dockerfile, Basis-Image, per COPY/ADD genutzte Repo-Pfade): nicht jeder Commit löst
 * einen neuen Bau aus, und Branch und Standard-Branch mit gleichem Dockerfile teilen sich das Image.
 */
async function imageFor(cfg: Config, repo: string, branch?: string): Promise<string> {
  let ref = "";
  if (branch) {
    ref = await gh(["api", `repos/${repo}/branches/${encodeURIComponent(branch)}`, "--jq", ".name"])
      .then((s) => s.trim()).catch(() => "");
  }
  const q = ref ? `?ref=${encodeURIComponent(ref)}` : "";
  try { await gh(["api", `repos/${repo}/contents/.factory/Dockerfile${q}`]); } catch { return cfg.image; }
  log("image:ref", { repo, ref: ref || "default" });
  const ctx = join(cfg.dataDir, "images", repo.replace("/", "__"), "ctx");
  rmSync(ctx, { recursive: true, force: true });
  mkdirSync(dirname(ctx), { recursive: true });
  try {
    await gh(["repo", "clone", repo, ctx, "--", "--depth", "1", "--quiet", ...(ref ? ["--branch", ref] : [])]);
    const dockerfile = join(ctx, ".factory", "Dockerfile");
    const text = readFileSync(dockerfile, "utf8");
    const hash = createHash("sha256").update(text);
    for (const src of copySources(text)) hashPath(hash, resolve(ctx), src);
    const base = baseId(await docker(["image", "inspect", cfg.image, "--format", "{{.Id}}"]));
    const tag = `${projectImage(repo)}:${hash.digest("hex").slice(0, 12)}-${base}`;
    const exists = await docker(["image", "inspect", tag]).then(() => true).catch(() => false);
    if (!exists) {
      log("image:building", { repo, ref: ref || "default", tag });
      await docker(["build", "-q", "-t", tag, "-f", dockerfile, "--build-arg", `FACTORY_BASE=${cfg.image}`, ctx], undefined, 45 * 60_000);
      log("image:built", { repo, tag });
    }
    return tag;
  } finally {
    rmSync(ctx, { recursive: true, force: true });
  }
}

/** Quellpfade aus COPY/ADD-Zeilen (ohne --from, ohne Optionen, letzter Wert ist das Ziel). */
export function copySources(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*(?:COPY|ADD)\s+(.*)$/i);
    if (!m || /--from[=\s]/i.test(m[1])) continue;
    const parts = m[1].trim().split(/\s+/).filter((p) => !p.startsWith("--"));
    out.push(...parts.slice(0, -1));
  }
  return out;
}

/** Hängt Pfad, Ausführbarkeit und Inhalt (rekursiv, sortiert) an den Hash; bleibt im Klon. */
function hashPath(hash: Hash, root: string, rel: string) {
  const abs = resolve(root, rel);
  if (!abs.startsWith(root + sep) || !existsSync(abs)) { hash.update(`fehlt:${rel}\n`); return; }
  const st = statSync(abs);
  if (st.isDirectory()) { for (const e of readdirSync(abs).sort()) hashPath(hash, root, join(rel, e)); return; }
  hash.update(`${rel}:${st.mode & 0o111}\n`).update(readFileSync(abs));
}

const stationFile = (cfg: Config, repo: string, n: number) => stateFile(cfg, repo, n).replace(/\.json$/, ".station");
/**
 * Grüne Pflicht-Checks des Baus für die Abnahme. Liegt beim Runner, weil die Abnahme mit leerem Ordner beginnt.
 * factory-verify übernimmt daraus nur, was auf genau demselben Commit mit demselben Befehl bestanden hat. Alles andere läuft neu.
 */
const verifiedFile = (cfg: Config, repo: string, n: number) => stateFile(cfg, repo, n).replace(/\.json$/, ".verify");

/** Macht dieser Lauf in seinem Arbeitsordner weiter? */
function continues(cfg: Config, repo: string, n: number, phase: Phase, mode: string, keep = false): boolean {
  let last = "";
  try { last = readFileSync(stationFile(cfg, repo, n), "utf8"); } catch {}
  return last === phase && (mode === "retry" || mode === "answer" || keep) && phase !== "accept";
}

/**
 * Arbeitsordner für einen Lauf. Jede Station beginnt leer und holt das Repo frisch von GitHub, damit keine der nächsten etwas
 * unterschieben kann (auch nicht im .git-Ordner, etwa als Hook). Nur wer an der eigenen Arbeit weitermacht, nach einer Antwort
 * oder einem Fehler, behält den Ordner samt nicht gepushter Änderungen. Die Abnahme beginnt immer leer.
 */
export function stationDir(cfg: Config, repo: string, n: number, phase: Phase, mode: string, uid = CONTAINER_UID, keep = false): string {
  const dir = jobDir(cfg, repo, n), file = stationFile(cfg, repo, n), station = mode === "merge" ? "merge" : phase;
  if (!continues(cfg, repo, n, phase, mode, keep)) rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  chownSync(dir, uid, uid);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, station);
  return dir;
}

export const agentKind = (x: { agent?: string; auth?: string }) => x.agent === "codex" ? x.auth === "key" ? "codex-key" : "codex" : "claude";

/** Wo der nächste Lauf dieser Aufgabe Platz hat, null = warten */
export async function placeFor(cfg: Config, repo: string, issue: number, phase: Phase, mode: string, agent: string, free: number): Promise<Place | null> {
  const name = containerName(repo, issue);
  return findPlace(cfg, {
    container: name, repo,
    // Ohne GitHub App bekäme der Job den persönlichen Zugang des Menschen. Der API-Schlüssel von OpenAI bleibt auf dem Master, er gilt unbegrenzt.
    allowed: asApp(repo) && agent !== "codex-key", testAccess: repoEnvArgs(repo, phase).length > 0,
    continues: needsFolder(cfg, repo, issue, phase, mode), avoid: getState(cfg, repo, issue).hostLost,
  }, free, () => imageFor(cfg, repo, branchFor(issue, phase)), log);
}
/** Hat der abgebrochene Lauf schon einen Bau gemeldet? Dann fehlen nur die Pflicht-Checks. */
const isResumable = (cfg: Config, repo: string, issue: number, phase: Phase, mode: string) =>
  phase === "build" && mode !== "merge" && !!readJobJson(join(jobDir(cfg, repo, issue), "built.json"), 50_000)?.sha;

/**
 * Braucht der Lauf den Arbeitsordner auf seinem bisherigen Rechner? Ein gemeldeter Bau nicht: Er ist gepusht, built.json und
 * die schon grünen Checks (verify.json) gehen mit. Sonst wartete er auf einen Platz dort, während ein anderer Rechner frei ist.
 */
export const needsFolder = (cfg: Config, repo: string, issue: number, phase: Phase, mode: string) =>
  !isResumable(cfg, repo, issue, phase, mode) && continues(cfg, repo, issue, phase, mode);

/** Status eines Issues, solange die Station läuft */
const RUNNING: Record<Phase, string> = { spec: "spec", check: "checking", design: "designing", build: "working", accept: "accepting" };

/** Anmeldung des Agenten im Container: Claude-Token wie bisher, bei Codex ein eigenes CODEX_HOME (Plus) bzw. der Schlüssel */
function agentArgs(cfg: Config, name: string, choice: AgentChoice): { args: string[]; env: Record<string, string> } {
  if (choice.agent !== "codex") return { args: ["-e", process.env.CLAUDE_CODE_OAUTH_TOKEN ? "CLAUDE_CODE_OAUTH_TOKEN" : "ANTHROPIC_API_KEY"], env: {} };
  const auth = choice.auth === "key" ? "key" : "plus";
  const home = jobCodexHome(cfg.dataDir, name, auth, CONTAINER_UID);
  const price = auth === "key" ? priceFor(choice.model, openaiOf(cfg.openai)).join(",") : "";
  return {
    args: ["-e", "AGENT=codex", "-e", "CODEX_HOME=/codex-home", "-v", `${home}:/codex-home`, "-e", `CODEX_PRICE=${price}`, ...(auth === "key" ? ["-e", "CODEX_API_KEY"] : [])],
    env: auth === "key" ? { CODEX_API_KEY: process.env.OPENAI_API_KEY ?? "" } : {},
  };
}

/**
 * opts.auto = Lauf zählt für die Bremsen; opts.noQuestions = Rolle arbeitet ohne Rückfrage; opts.choice = schon gewählter Agent;
 * opts.place = Zuarbeiter und dessen Image, sonst läuft der Job auf dem Master;
 * opts.resume = Neustart nach einem Abbruch: Ein schon gemeldeter Bau (built.json) wird nur noch geprüft, nicht neu gebaut
 */
async function launch(cfg: Config, repo: string, issue: Issue, phase: Phase, mode: Mode, prUrl?: string, extra?: string,
  opts: { auto?: boolean; noQuestions?: boolean; choice?: AgentChoice; resume?: boolean; place?: Place } = {}) {
  const name = containerName(repo, issue.number);
  const resumeBuilt = !!opts.resume && isResumable(cfg, repo, issue.number, phase, mode), worker = opts.place?.worker;
  const keep = continues(cfg, repo, issue.number, phase, mode, resumeBuilt);
  const dir = stationDir(cfg, repo, issue.number, phase, mode, CONTAINER_UID, resumeBuilt);
  // verify.json bleibt, wo die Station weitermacht: Auf demselben Commit laufen grüne Checks nicht noch einmal
  // Ausgaben des vorigen Laufs weg: Bricht dieser vor dem Agenten ab, stünden sie sonst als seine da
  const stale = ["status.json", "waiting.json", "queue.json", "claude.jsonl", "claude.err", ...(resumeBuilt ? [] : ["built.json"])];
  for (const f of stale) rmSync(join(dir, f), { force: true });
  // Nach einem Lauf auf einem Zuarbeiter liegen vom Repo nur einzelne Dateien hier, das Klonen braucht einen leeren Ordner
  if (!existsSync(join(dir, "repo", ".git"))) rmSync(join(dir, "repo"), { recursive: true, force: true });
  if (phase === "accept") {
    const v = readJobFile(verifiedFile(cfg, repo, issue.number), 200_000);
    if (v) writeJobFile(join(dir, "verify.json"), v);
  }
  const handbook = mode === "merge" ? null : await handbookFor(cfg, repo); // ohne Agent liest es niemand
  const company = companyPrompt(phase, languageOf(cfg.language), !!handbook);
  writeJobFile(join(dir, "prompt.md"), buildPrompt(cfg, repo, issue, phase, mode, prUrl, extra, !!opts.noQuestions) + (company ? `\n\n${company}\n` : ""));

  if ((phase === "check" || phase === "spec") && !issue.comments.some((c) => isFactoryComment(c) && c.body.includes(`${MARK}claimed`))) {
    await comment(repo, issue.number, "claimed",
      `🏭 Die Factory hat das Issue übernommen und ${phase === "spec" ? "schreibt zuerst die Spec" : "prüft es jetzt"}. Den Fortschritt siehst du am Status (Label bzw. Board).`);
  }
  const status = RUNNING[phase];
  // Testszenarien liegen außerhalb des Repos: Prüfung schreibt sie, Abnahme liest sie, der Bau sieht sie nie
  const scen = scenarioDir(cfg, repo, issue.number);
  mkdirSync(scen, { recursive: true });
  chownSync(scen, CONTAINER_UID, CONTAINER_UID);
  const scenarioMount = phase === "check" ? ["-v", `${scen}:/scenarios`] : phase === "accept" ? ["-v", `${scen}:/scenarios:ro`] : [];
  await setStage(repo, issue, status);
  await syncBoard(cfg, issue.url, status);

  const access = await githubAccess(cfg, name, repo, phase);
  const choice = opts.choice ?? pickAgent(cfg, phase);
  if (choice.note) log("openai:note", { repo, issue: issue.number, phase, wanted: modelFor(cfg, phase), agent: choice.agent, auth: choice.auth, note: choice.note });
  const agent = mode === "merge" ? { args: [], env: {} } : agentArgs(cfg, name, choice); // ohne Agent braucht der Container keine Anmeldung
  const args = [
    "run", "-d", "--name", name,
    "--label", "software-factory=1", "--label", `sf.repo=${repo}`, "--label", `sf.issue=${issue.number}`, "--label", `sf.phase=${phase}`, "--label", `sf.mode=${mode}`, "--label", `sf.model=${choice.model}`,
    "--label", `sf.auto=${opts.auto ? 1 : 0}`, "--label", `sf.agent=${choice.agent}`, "--label", `sf.auth=${choice.auth}`,
    ...(choice.fallback ? ["--label", `sf.fallback=${choice.fallback}`] : []),
    ...agentLimits(cfg),
    "-e", `REPO=${repo}`, "-e", `ISSUE=${issue.number}`, "-e", `BRANCH=${branchFor(issue.number, phase)}`,
    ...(resumeBuilt ? ["-e", "RESUME_BUILT=1"] : []),
    "-e", `MODEL=${choice.model}`, "-e", `WORKFLOW=${cfg.workflow}`, "-e", `PHASE=${phase}`, "-e", `MODE=${mode}`,
    ...access.args, ...agent.args, // Werte kommen aus der Umgebung, nicht aus der Kommandozeile
    ...repoEnvArgs(repo, phase), // "-e" hat Vorrang, die Datei kann die Werte oben nicht überschreiben
    "-v", `${dir}:/work`, ...scenarioMount, ...(handbook ? ["-v", `${handbook}:${HANDBOOK_MOUNT}:ro`] : []), ...(phase === "build" || phase === "accept" ? worker ? workerLock : lockMount(cfg) : []),
  ];
  const env = { ...access.env, ...agent.env };
  if (worker) {
    const now = new Date().toISOString();
    await runOnWorker(cfg, worker, { name, repo, issue: issue.number, phase, mode, model: choice.model, auto: !!opts.auto, agent: choice.agent, auth: choice.auth,
      ...(choice.fallback ? { fallback: choice.fallback } : {}), running: true, startedAt: now, finishedAt: now, exitCode: 0 }, args, env, opts.place!.image!, { keep, stale });
  } else {
    forgetHome(cfg, name);
    const image = await imageFor(cfg, repo, branchFor(issue.number, phase));
    await docker(["rm", "-f", name]).catch(() => {});
    await docker([...args, image], env);
  }
  log("job:started", { repo, issue: issue.number, phase, mode, model: choice.model, agent: choice.agent, auth: choice.auth, container: name, ...(worker ? { worker: worker.name } : {}), auto: !!opts.auto, noQuestions: !!opts.noQuestions, ...(resumeBuilt ? { resumeBuilt } : {}) });
}

/** Nach dem Architektur-Lauf: Ist der gemeldete Stand gepusht? Liefert den Commit oder einen Grund. */
async function checkDesign(repo: string, issue: number, reportedSha?: string): Promise<{ sha?: string; problem?: string }> {
  let head = "";
  try { head = (await gh(["api", `repos/${repo}/git/ref/heads/factory/${issue}`, "--jq", ".object.sha"])).trim(); } catch {}
  if (!head) return { problem: `Der Branch \`factory/${issue}\` mit design.md wurde nicht gepusht.` };
  if (reportedSha && reportedSha !== head) return { problem: `Gemeldet wurde \`${reportedSha.slice(0, 7)}\`, gepusht ist \`${head.slice(0, 7)}\`. design.md muss vor der Meldung gepusht sein.` };
  return { sha: head };
}

const DESIGN_FILE_RE = new RegExp(`^${SPEC_DIR_RE}/specs/[^/]+/design\\.md$`);
/** Hat die Umsetzung seit dem Architektur-Commit eine design.md geändert? */
export const designFilesIn = (files: string[]) => files.map((f) => f.trim()).filter((f) => DESIGN_FILE_RE.test(f));

/**
 * design.md-Dateien, die der Bau selbst geändert hat. `sinceDesign` = Dateien zwischen Architektur-Commit und Branch-Stand,
 * `inPr` = Dateien im Pull Request. Was nur in `sinceDesign` steht, kam mit dem Standard-Branch herein (Merge im Bau) und
 * stammt aus einem anderen Vorhaben. Gelöschte Dateien (Vorsatz "removed ") zählen immer: Eine gelöschte eigene design.md
 * fehlt im Pull Request. Ohne lesbaren Pull Request (null) zählt alles, lieber einmal zu streng.
 */
export function changedDesignFiles(sinceDesign: string[], inPr: string[] | null): string[] {
  const own = inPr && new Set(designFilesIn(inPr));
  const removed = sinceDesign.filter((f) => f.startsWith("removed ")).map((f) => f.slice("removed ".length));
  return [...designFilesIn(removed), ...designFilesIn(sinceDesign).filter((f) => !own || own.has(f))];
}

/** Was nur der Mensch ändert: requirements.md und Steering */
const CONTRACT_FILE_RE = new RegExp(`^${SPEC_DIR_RE}/(specs/[^/]+/requirements|steering/[^/]+)\\.md$`);

/** Nach einem Bau-Lauf: Sind die Pflicht-Checks auf genau dem gepushten Stand grün und ist die Spec unverändert? */
async function checkBuild(repo: string, issue: number, dir: string, prUrl?: string, designSha?: string): Promise<string | null> {
  const verify = readJobJson(join(dir, "verify.json"));
  if (!verify || verify.ok !== true || !Array.isArray(verify.results) || verify.results.length === 0) {
    return "Die Pflicht-Checks wurden nicht ausgeführt oder sind nicht grün (`factory-verify`).";
  }
  let head = "";
  try { head = (await gh(["api", `repos/${repo}/git/ref/heads/factory/${issue}`, "--jq", ".object.sha"])).trim(); } catch {}
  if (!head) return `Der Branch \`factory/${issue}\` wurde nicht gepusht.`;
  if (verify.sha !== head) return `Die Checks liefen auf \`${String(verify.sha).slice(0, 7)}\`, gepusht ist aber \`${head.slice(0, 7)}\`. Nach dem letzten Commit muss \`factory-verify\` erneut laufen.`;
  let prFiles: string[] | null = null;
  if (prUrl) {
    try {
      prFiles = (await gh(["pr", "diff", prUrl, "--name-only"])).split("\n");
      const spec = prFiles.find((f) => CONTRACT_FILE_RE.test(f.trim()));
      if (spec) return `Der Pull Request ändert die Spec \`${spec.trim()}\`. Die Spec ist der Vertrag und darf nur vom Menschen geändert werden.`;
    } catch {}
  }
  if (designSha && designSha !== head) {
    try {
      const files = (await gh(["api", `repos/${repo}/compare/${designSha}...${head}`, "--jq", '.files[] | (if .status == "removed" then "removed " else "" end) + .filename'])).split("\n");
      const changed = changedDesignFiles(files, prFiles);
      if (changed.length) return `Die Umsetzung ändert \`${changed[0]}\`. design.md legt die Architektur fest; Abweichungen gehören begründet in den PR-Text, nicht in design.md.`;
    } catch {}
  }
  return null;
}

const SPEC_FILE_RE = new RegExp(`^${SPEC_DIR_RE}/specs/[^/]+/requirements\\.md$`);

/** Offener oder gemergter Spec-PR: Pfad der requirements.md und was daran nicht passt */
export function checkSpecFiles(files: string[], body: string, issue: number): { path?: string; problem?: string } {
  const path = files.find((f) => SPEC_FILE_RE.test(f));
  if (!path) return { problem: `Der Pull Request enthält keine \`${SPEC_DIRS[0]}/specs/<feature>/requirements.md\` (in älteren Projekten unter \`${SPEC_DIRS[1]}/\`).` };
  const other = files.find((f) => f !== PLAN_FILE && !f.startsWith(path.slice(0, -"requirements.md".length)));
  if (other) return { path, problem: `Der Pull Request für die Spec ändert auch \`${other}\`. Erlaubt sind nur der Spec-Ordner und \`${PLAN_FILE}\`.` };
  // Sonst schlösse der Merge der Spec das Issue, bevor etwas gebaut ist
  if (new RegExp(`\\b(close[sd]?|fix(e[sd])?|resolve[sd]?):?\\s+#${issue}\\b`, "i").test(body)) return { path, problem: `Der Pull Request würde Issue #${issue} beim Merge schließen. Die Umsetzung kommt aber erst danach.` };
  return { path };
}
async function readSpecPr(repo: string, issue: number, url: string) {
  const pr = JSON.parse(await gh(["pr", "view", url, "-R", repo, "--json", "files,body"]));
  return checkSpecFiles((pr.files ?? []).map((f: any) => String(f.path)), String(pr.body ?? ""), issue);
}

/** Wertet einen beendeten Container aus und räumt ihn weg. `reason` = Grund, warum der Runner ihn beendet hat. */
/** Als App darf die Abnahme nichts ins Repo schreiben, deshalb lädt der Runner ihre Screenshots hoch (Branch factory-assets). */
export async function uploadShots(repo: string, issue: number, dir: string) {
  const isDir = (p: string) => { try { return lstatSync(p).isDirectory(); } catch { return false; } }; // Links aus dem Container nicht folgen
  const from = join(dir, "screenshots", "upload");
  if (!isDir(join(dir, "screenshots")) || !isDir(from)) return;
  const files = readdirSync(from).filter((f) => /^\d+-[a-z0-9-]+\.png$/.test(f)).slice(0, 30);
  if (!files.length) return;
  if (!(await gh(["api", `repos/${repo}/branches/factory-assets`]).catch(() => ""))) {
    const base = JSON.parse(await gh(["api", `repos/${repo}`])).default_branch;
    const sha = (await gh(["api", `repos/${repo}/git/ref/heads/${base}`, "--jq", ".object.sha"])).trim();
    await gh(["api", `repos/${repo}/git/refs`, "-f", "ref=refs/heads/factory-assets", "-f", `sha=${sha}`]);
  }
  for (const f of files) {
    const max = 5_000_000, png = readJobBytes(join(from, f), max + 1);
    if (!png || png.length > max || png.subarray(1, 4).toString("latin1") !== "PNG") continue;
    await gh(["api", "-X", "PUT", `repos/${repo}/contents/screenshots/issue-${issue}/${f}`, "--input", "-"],
      JSON.stringify({ message: `Screenshot für #${issue} (Abnahme)`, branch: "factory-assets", content: png.toString("base64") }));
  }
}

/**
 * Wie viele Minuten eines Laufs auf die Pflicht-Checks entfielen, während kein Agent lief (waiting.json aus entrypoint.sh).
 * Das Zeitlimit gilt nur für den Rest. Die Datei liegt beim Job, deshalb begrenzt HARD_LIMIT zusätzlich die Gesamtdauer.
 */
export function waitedMinutes(dir: string, now = Date.now(), file = "waiting.json"): number {
  const w = readJobJson(join(dir, file), 10_000);
  const seconds = Number(w?.seconds) || 0, since = Number(w?.since) || 0;
  return Math.max(0, seconds + (since > 0 ? Math.max(0, now / 1000 - since) : 0)) / 60;
}
/** Davon Warten auf die Testsperre, weil ein anderer Job testet (queue.json aus factory-verify) */
export const queuedMinutes = (dir: string, now = Date.now()) => waitedMinutes(dir, now, "queue.json");
/** Gesamtdauer höchstens so viele Zeitlimits, Checks mitgezählt. Warten auf die Testsperre kommt höchstens noch einmal so lange dazu. */
export const HARD_LIMIT = 3;

/** Grund, einen laufenden Container zu beenden, oder null */
export function overTime(minutes: number, waited: number, limit: number, queued = 0): string | null {
  if (minutes - Math.min(queued, limit * HARD_LIMIT) > limit * HARD_LIMIT) return `Gesamtdauer von ${limit * HARD_LIMIT} Minuten überschritten, die Pflicht-Checks mitgerechnet.`;
  return minutes - waited > limit ? `Zeitlimit von ${limit} Minuten überschritten.` : null;
}

/** Gilt die Abnahme für den zusammengeführten Stand weiter? Nur für genau einen Merge des Standard-Branches auf den abgenommenen Commit. */
async function checkMerge(cfg: Config, c: Container, dir: string, s: IssueState): Promise<{ head: string; pr: number } | { problem: string }> {
  const pr = await findPr(c.repo, c.issue, "open");
  if (!pr || !s.acceptedSha) return { problem: "Es gibt keinen offenen, abgenommenen Pull Request." };
  const problem = await checkBuild(c.repo, c.issue, dir, pr.url, cfg.designPhase !== false ? s.designSha : undefined);
  if (problem) return { problem };
  const head = String(readJobJson(join(dir, "verify.json"))?.sha);
  const parents = (await gh(["api", `repos/${c.repo}/commits/${head}`, "--jq", ".parents[].sha"])).split("\n").filter(Boolean);
  if (parents.length !== 2 || parents[0] !== s.acceptedSha) return { problem: `\`${head.slice(0, 7)}\` ist kein einfacher Merge auf den abgenommenen Stand \`${s.acceptedSha.slice(0, 7)}\`.` };
  const main = JSON.parse(await gh(["api", `repos/${c.repo}`])).default_branch;
  const where = (await gh(["api", `repos/${c.repo}/compare/${encodeURIComponent(main)}...${parents[1]}`, "--jq", ".status"])).trim();
  if (where !== "behind" && where !== "identical") return { problem: `Der hereingeholte Stand \`${parents[1].slice(0, 7)}\` liegt nicht auf \`${main}\`.` };
  return { head, pr: pr.number };
}

/**
 * Lauf ohne Agent nach einem Konflikt. Gelöst und grün: Die Abnahme gilt für den neuen Stand weiter, zurück ins Review.
 * Braucht es Urteil (Konflikt im Code, rote Checks): Ein Agent bekommt nur diese Aufgabe. Alles andere geht an den Menschen,
 * dann steht der Pull Request wieder im Review und Automerge meldet den Konflikt wie jeden anderen Halt.
 */
async function finishMerge(cfg: Config, c: Container, reason: string | undefined, stoppedByHuman: boolean) {
  const dir = jobDir(cfg, c.repo, c.issue), s = getState(cfg, c.repo, c.issue);
  const status: { status?: string; summary?: string } = readJobJson(join(dir, "status.json")) ?? {};
  const { merging: _m, mergeNote: _n, ...rest } = s;
  let outcome: "merged" | "conflict" | "failed" = "failed", problem: string | null = reason ?? null, next: IssueState = rest;
  let done: { head: string; pr: number } | null = null;
  if (!problem && c.exitCode !== 0) problem = `Das Zusammenführen brach ab (Exit-Code ${c.exitCode}).`;
  if (!problem && status.status === "conflict") {
    outcome = "conflict";
    next = { ...rest, merging: "agent-next", mergeFrom: s.acceptedSha, mergeNote: redact(String(status.summary ?? "")).slice(0, 1000) };
  } else if (!problem && status.status === "merged") {
    const r = await checkMerge(cfg, c, dir, s);
    if ("problem" in r) problem = r.problem;
    else { outcome = "merged"; done = r; next = { ...rest, acceptedSha: r.head }; }
  } else problem ??= "Das Zusammenführen hat kein Ergebnis gemeldet.";
  // Vom Menschen angehalten: kein Versuch verbraucht. Sonst nicht noch einmal von selbst versuchen.
  if (outcome === "failed") next = { ...rest, merges: stoppedByHuman ? Math.max(0, (s.merges ?? 1) - 1) : MAX_MERGES };

  log("job:finished", { repo: c.repo, issue: c.issue, phase: "merge", exitCode: c.exitCode, status: outcome, problem, summary: status.summary });
  const seconds = Math.max(0, Math.round((Date.parse(c.finishedAt) - Date.parse(c.startedAt)) / 1000));
  appendFileSync(join(cfg.dataDir, "metrics.jsonl"), JSON.stringify({ t: new Date().toISOString(), repo: c.repo, issue: c.issue, phase: "merge", mode: c.mode,
    status: outcome, exitCode: c.exitCode, seconds: Number.isFinite(seconds) ? seconds : null, costUsd: 0, auto: false }) + "\n");
  if (outcome !== "conflict") {
    const issue = JSON.parse(await gh(["issue", "view", String(c.issue), "-R", c.repo, "--json", "number,title,body,url,labels,comments"]));
    await setStage(c.repo, issue, "review");
    await syncBoard(cfg, issue.url, "review");
  }
  setState(cfg, c.repo, c.issue, next);
  // Am Pull Request, nicht im Issue: Dort würde der Kommentar eine gerade geschriebene Antwort des Menschen verdecken
  if (done) {
    await gh(["pr", "comment", String(done.pr), "-R", c.repo, "--body-file", "-"], `${MARK}merge -->\n### 🔀 Konflikt gelöst\n\nDer Standard-Branch ist hereingeholt, ohne Änderung am Code dieses Pull Requests. ` +
      `Die Pflicht-Checks sind grün auf \`${done.head.slice(0, 7)}\`. Abgenommen wurde \`${s.acceptedSha!.slice(0, 7)}\`, eine zweite Abnahme gab es nicht.`)
      .catch((e) => log("merge:comment-error", { repo: c.repo, issue: c.issue, error: String(e).slice(0, 200) }));
  }
  await removeJob(cfg, c);
}

const STATION_NAMES: Record<Phase, string> = { spec: "Spec", check: "Prüfung", design: "Architektur", build: "Umsetzung", accept: "Abnahme" };

/** Womit eine Station ordentlich endet */
const END_STATES: Record<Phase, string[]> = {
  spec: ["spec_review", "question", "failed"],
  check: ["approved", "question", "rejected", "failed"],
  design: ["design_review", "designed", "question", "failed"],
  build: ["accepting", "question", "failed"],
  accept: ["review", "working", "question", "failed"], // working = Rückgabe an die Entwicklung
};

/** Container eines ausgewerteten Laufs entfernen, auf dem Master oder auf seinem Zuarbeiter */
const removeJob = (cfg: Config, c: Container) => c.host ? dropJob(cfg, c) : docker(["rm", "-f", c.name]).then(() => {}, () => {});
const killJob = (cfg: Config, c: Container) => (c.host ? killOnWorker(cfg, c) : docker(["kill", c.name])).then(() => {}, () => {});

/**
 * Endete ein Lauf auf einem Zuarbeiter, weil dort der Rechner ausging, Docker neu startete oder der Master zu lange weg war?
 * Solche Läufe haben kein Ergebnis und einen Exit-Code. Zu wenig Speicher zählt nicht dazu: Das träfe sie auf dem Master genauso.
 */
function hostGone(cfg: Config, c: Container): boolean {
  const dir = jobDir(cfg, c.repo, c.issue), status = readJobJson(join(dir, "status.json"))?.status;
  if (c.oom || (c.exitCode === 0 && Date.parse(c.startedAt) > 0)) return false;
  if (c.mode === "merge") return !["merged", "conflict"].includes(status);
  const last = (readJobFile(join(dir, "claude.jsonl"), 500_000) ?? "").trim().split("\n").pop() ?? "";
  try { if (JSON.parse(last).type === "result") return false; } catch {}
  return !END_STATES[c.phase].includes(status);
}

/** So oft in Folge zählt ein Ausfall des Servers nicht als Versuch. Danach könnte der Lauf selbst den Server zum Absturz bringen. */
export const MAX_OUTAGES = 3;
let bootedAt = () => Date.now() - uptime() * 1000;
export const setBootedAt = (f: () => number) => { bootedAt = f; }; // für Tests

/** Lief der Lauf auf dem Server, als dieser ausging oder neu startete? Dann begann er vor dem letzten Systemstart und hat kein Ergebnis. */
const serverGone = (cfg: Config, c: Container) =>
  !c.host && Date.parse(c.startedAt) > 0 && Date.parse(c.startedAt) < bootedAt()
  && (getState(cfg, c.repo, c.issue).outages ?? 0) < MAX_OUTAGES && hostGone(cfg, c);

/** Der Rechner hat den Lauf verloren: Er startet beim nächsten Durchlauf neu (nach einem Zuarbeiter auf einem anderen) und verbraucht keinen Versuch. */
async function hostLost(cfg: Config, c: Container, why: string) {
  const issue = JSON.parse(await gh(["issue", "view", String(c.issue), "-R", c.repo, "--json", "number,title,body,url,labels,comments"]));
  await setStage(c.repo, issue, RUNNING[c.phase]);
  const s = getState(cfg, c.repo, c.issue);
  setState(cfg, c.repo, c.issue, { ...s, ...(c.host ? { hostLost: c.host } : { serverLost: true, outages: (s.outages ?? 0) + 1 }), runStart: c.startedAt, ...(c.mode === "merge" ? { merges: Math.max(0, (s.merges ?? 1) - 1) } : {}) });
  const seconds = Math.round((Date.parse(c.finishedAt) - Date.parse(c.startedAt)) / 1000);
  appendFileSync(join(cfg.dataDir, "metrics.jsonl"), JSON.stringify({ t: new Date().toISOString(), repo: c.repo, issue: c.issue, phase: c.mode === "merge" ? "merge" : c.phase, mode: c.mode,
    status: "host-lost", exitCode: c.exitCode, seconds: seconds > 0 ? seconds : null, host: c.host, costUsd: null, model: c.model ?? null, auto: !!c.auto }) + "\n");
  log("job:host-lost", { repo: c.repo, issue: c.issue, phase: c.phase, worker: c.host ?? "Master", reason: why });
  await (c.host ? dropJob(cfg, c, false) : removeJob(cfg, c));
}

/** So lange wartet ein Bau mindestens auf die Testsperre, bevor er umzieht: Dort holt er das Repo neu und installiert alles noch einmal. */
const MOVE_AFTER_MINUTES = 5;
const since = (dir: string, file: string) => Number(readJobJson(join(dir, file), 10_000)?.since) || 0;
/** So viele Minuten muss der Umzug sparen, wenn die Checks auf dem Master schon laufen */
const MOVE_GAIN_MINUTES = 10;

/** Übliche Dauer der Pflicht-Checks eines Repos auf einem Rechner in Minuten, ohne Warten auf die Testsperre: Median der letzten fünf Baue, null = noch nicht gemessen */
export function checkMinutes(metrics: string, repo: string, host?: string): number | null {
  const found: number[] = [];
  for (const l of metrics.trim().split("\n").reverse()) {
    if (found.length === 5) break;
    try {
      const m = JSON.parse(l);
      if (m.repo === repo && m.phase === "build" && m.status === "accepting" && (m.host ?? undefined) === host && m.checkSeconds > 0) found.push((m.checkSeconds - (m.queueSeconds ?? 0)) / 60);
    } catch {}
  }
  return median(found);
}

/**
 * Ein Bau auf dem Master ist gepusht und gemeldet, es fehlen nur Pflicht-Checks. Hat ein Zuarbeiter einen freien Platz und testet dort
 * gerade niemand, holt er sie nach: wenn der Bau hier auf die Testsperre wartet, oder wenn seine Checks laufen, dort aber nach den
 * gemessenen Zeiten deutlich früher fertig wären. Schon grüne gelten weiter. Liefert true, wenn der Platz auf dem Master frei ist.
 */
async function moveToWorker(cfg: Config, c: Container, issue: Issue, noQuestions: boolean): Promise<boolean> {
  const dir = jobDir(cfg, c.repo, c.issue), now = Date.now();
  if (c.host || !c.running || c.mode === "merge" || c.mode === "conflict" || !isResumable(cfg, c.repo, c.issue, c.phase, c.mode!)) return false;
  const queued = since(dir, "queue.json"), why = queued ? "queue.json" : "waiting.json", built = readJobJson(join(dir, "built.json"), 50_000);
  if (queued ? now / 1000 - queued < MOVE_AFTER_MINUTES * 60 : !since(dir, why)) return false;
  // Laufende Checks nur einmal je Stand abbrechen, sonst käme ein Bau nie ans Ende, wenn der Start dort immer wieder scheitert
  if (!queued && getState(cfg, c.repo, c.issue).movedSha === built?.sha) return false;
  const place = await placeFor(cfg, c.repo, c.issue, c.phase, c.mode!, agentKind(c), 0);
  if (!place?.worker || workerJobs(cfg).some((o) => o.host === place.worker!.name && since(jobDir(cfg, o.repo, o.issue), "waiting.json"))) return false;
  if (!queued) {
    const metrics = readJobFile(join(cfg.dataDir, "metrics.jsonl"), 2_000_000) ?? "";
    const here = checkMinutes(metrics, c.repo), there = checkMinutes(metrics, c.repo, place.worker.name);
    if (here === null || there === null || here - (waitedMinutes(dir, now) - queuedMinutes(dir, now)) < there + MOVE_GAIN_MINUTES) return false;
  }
  if (!since(dir, why)) return false; // in der Zwischenzeit dran oder fertig
  const pr = String(built?.pr ?? "") || undefined;
  setState(cfg, c.repo, c.issue, { ...getState(cfg, c.repo, c.issue), movedSha: built?.sha });
  await killJob(cfg, c);
  // Gerade noch fertig geworden: Der nächste Durchlauf wertet ihn aus
  if (END_STATES[c.phase].includes(readJobJson(join(dir, "status.json"))?.status)) return false;
  await finish(cfg, { ...c, running: false, exitCode: 137, finishedAt: new Date().toISOString() }, undefined, false, true);
  await launch(cfg, c.repo, issue, c.phase, c.mode as Mode, pr, undefined, { auto: !!c.auto, noQuestions, resume: true, place,
    choice: { agent: c.agent === "codex" ? "codex" : "claude", model: c.model ?? modelFor(cfg, c.phase), auth: c.auth ?? "claude", ...(c.fallback ? { fallback: c.fallback } : {}) } as AgentChoice });
  const { serverLost: _s, ...s } = getState(cfg, c.repo, c.issue);
  setState(cfg, c.repo, c.issue, s);
  log("job:moved", { repo: c.repo, issue: c.issue, phase: c.phase, worker: place.worker.name, why: queued ? "lock" : "faster" });
  return true;
}

/** moved = der Lauf zieht auf einen Zuarbeiter um (moveToWorker): kein Abbruch, kein verbrauchter Versuch */
async function finish(cfg: Config, c: Container, reason?: string, stoppedByHuman = false, moved = false) {
  if (c.agent === "codex") dropCodexHome(cfg.dataDir, c.name);
  if (c.host) {
    await collectFinal(cfg, c);
    if (!reason && hostGone(cfg, c)) return hostLost(cfg, c, `Der Lauf endete ohne Ergebnis (Exit-Code ${c.exitCode}).`);
  }
  if (!reason && !moved && serverGone(cfg, c)) return hostLost(cfg, c, `Der Server ging während des Laufs aus (Exit-Code ${c.exitCode}).`);
  if (c.mode === "merge") return finishMerge(cfg, c, reason, stoppedByHuman);
  const dir = jobDir(cfg, c.repo, c.issue);
  const status: { status?: string; step?: string; pr?: string; unresolved?: boolean } = readJobJson(join(dir, "status.json")) ?? {};
  let result: any = {};
  const tail = readJobFile(join(dir, "claude.jsonl"), 500_000) ?? "";
  try { result = JSON.parse(tail.trim().split("\n").pop() ?? ""); } catch {}

  let problem = reason ?? null;
  const silent = !problem && !(status.status && END_STATES[c.phase].includes(status.status));
  // Stirbt Docker oder der Runner zwischen Anlegen und Start, bleibt ein Container ohne Startzeit (Jahr 1) und mit Exit-Code 0 zurück
  const neverStarted = !(Date.parse(c.startedAt) > 0);
  if (silent) problem = neverStarted ? "Der Container wurde angelegt, aber nie gestartet." : `Der Lauf hat kein Ergebnis gemeldet (Exit-Code ${c.exitCode}${c.exitCode === 137 ? ", von außen beendet oder Arbeitsspeicher voll" : ""}).`;
  const codex = c.agent === "codex";
  if (!problem && (c.exitCode !== 0 || result.is_error)) problem = `${codex ? "Codex" : "Claude Code"} wurde mit einem Fehler beendet (Exit-Code ${c.exitCode}).`;
  // Codex: Fehler von OpenAI merken. Lag es an Plus oder der Modellversion, startet der Lauf neu mit dem nächsten Weg.
  let switchAgent = false, safetyRetry = false;
  if (codex) {
    const kind = typeof result.error_kind === "string" ? result.error_kind : undefined;
    if (problem && kind && c.model) {
      const before = readState(cfg.dataDir), after = afterError(before, kind, c.model, c.auth ?? "");
      const s = getState(cfg, c.repo, c.issue);
      // Der Runner hat die Anmeldung während des Laufs erneuert: nur der alte Zugang war ungültig, kein Grund für eine Pause
      const renewed = kind === "auth" && c.auth === "plus" && Date.parse(lastRefresh(join(CODEX_DIR, "auth.json"))) > Date.parse(c.startedAt);
      if (!renewed) writeState(cfg.dataDir, after);
      switchAgent = !reason && (renewed || JSON.stringify(before) !== JSON.stringify(after)) && (s.agentSwitches ?? 0) < 2;
      if (switchAgent) setState(cfg, c.repo, c.issue, { ...s, agentSwitches: (s.agentSwitches ?? 0) + 1, lostRetries: Math.max(0, (s.lostRetries ?? 0) - 1) });
      log("openai:error", { repo: c.repo, issue: c.issue, model: c.model, auth: c.auth, kind, switchAgent });
    }
    // OpenAI sperrt fälschlich als Sicherheitsrisiko: kein Fehlschlag, die Station läuft einmal mit Claude
    if (problem && kind === "safety" && !reason && !stoppedByHuman) {
      const s = getState(cfg, c.repo, c.issue);
      if (!(s.safetyUsed ?? []).includes(c.phase)) {
        safetyRetry = true;
        setState(cfg, c.repo, c.issue, { ...s, safetyRetry: c.phase, safetyUsed: [...(s.safetyUsed ?? []), c.phase], lostRetries: Math.max(0, (s.lostRetries ?? 0) - 1) });
        log("openai:safety", { repo: c.repo, issue: c.issue, phase: c.phase, model: c.model, fallback: safetyChoice(openaiOf(cfg.openai)).model });
      }
    }
  }
  // Claude: Kontingent leer ist kein Fehlschlag. Der Status bleibt, die Station startet nach der Pause neu, wo sie war.
  // Gilt auch für das Zeitlimit: Claude Code kann im Lauf selbst auf das Kontingent warten.
  let limited = false;
  if (!codex && problem && !stoppedByHuman && !moved) {
    const hit = claudeLimit(readJobFile(join(dir, "claude.jsonl"), 5_000_000) ?? "", typeof result.result === "string" && result.is_error ? result.result : "");
    if (hit) {
      limited = true;
      writeLimit(cfg.dataDir, hit.key, hit.limit);
      const s = getState(cfg, c.repo, c.issue);
      setState(cfg, c.repo, c.issue, { ...s, lostRetries: Math.max(0, (s.lostRetries ?? 0) - 1) });
      log("claude:limit", { repo: c.repo, issue: c.issue, model: c.model, key: hit.key, ...hit.limit });
    }
  }
  // Abbruch mitten im Lauf (Neustart von Docker oder Server, Verbindung weg): einmal von selbst neu starten, danach entscheidet der Mensch.
  // Auch ein nie gestarteter Container zählt. Beendet sich der Agent selbst ohne Meldung (Exit-Code 0) oder mit einem Fehler, ist das kein Abbruch.
  let interrupted = false;
  if (!moved && silent && (neverStarted || c.exitCode !== 0) && !result.is_error && !stoppedByHuman && !limited && !switchAgent && !safetyRetry) {
    const s = getState(cfg, c.repo, c.issue);
    interrupted = !s.interrupted && !s.lostRetries;
  }
  if (c.phase === "accept" && asApp(c.repo)) await uploadShots(c.repo, c.issue, dir).catch((e) => log("shots:error", { repo: c.repo, issue: c.issue, error: String(e).slice(0, 200) }));
  const prev = getState(cfg, c.repo, c.issue);
  let designSha = prev.designSha;
  if (!problem && c.phase === "spec" && status.status === "spec_review") {
    const pr = await findPr(c.repo, c.issue, "open", "spec");
    problem = pr ? (await readSpecPr(c.repo, c.issue, pr.url)).problem ?? null : `Es gibt keinen offenen Pull Request von \`${branchFor(c.issue, "spec")}\`.`;
  }
  if (!problem && c.phase === "design" && (status.status === "design_review" || status.status === "designed")) {
    const d = await checkDesign(c.repo, c.issue);
    if (d.problem) problem = d.problem; else designSha = d.sha;
  }
  if (!problem && c.phase === "build" && status.status === "accepting")
    problem = await checkBuild(c.repo, c.issue, dir, status.pr, cfg.designPhase !== false ? designSha : undefined);
  if (!problem && c.phase === "build" && status.status === "accepting") {
    const v = readJobJson(join(dir, "verify.json"));
    mkdirSync(join(cfg.dataDir, "state"), { recursive: true });
    writeFileSync(verifiedFile(cfg, c.repo, c.issue), JSON.stringify({ ...v, results: v.results.map((r: any) => ({ ...r, station: "build" })) }));
  }
  const ended = !problem;
  let acceptedSha: string | undefined;
  if (ended && c.phase === "accept" && status.status === "review" && !status.unresolved) {
    const v = readJobJson(join(dir, "verify.json"));
    if (v?.ok === true && Array.isArray(v.results) && v.results.length && typeof v.sha === "string") acceptedSha = v.sha;
  }
  const metricStatus = ended ? (status.status === "review" && status.unresolved ? "unresolved" : status.status) : safetyRetry ? "safety-retry" : switchAgent ? "agent-switch" : limited ? "limit" : moved ? "moved" : interrupted ? "interrupted" : "failed";
  // Im Bericht vermerken: diese Station wurde wegen einer Sicherheitssperre wiederholt (safety-blocked) oder ist die Wiederholung (safety)
  const fallbackMark = safetyRetry ? { fallback: "safety-blocked" } : c.fallback ? { fallback: c.fallback } : {};

  log("job:finished", {
    repo: c.repo, issue: c.issue, phase: c.phase, exitCode: c.exitCode, status: metricStatus, problem,
    minutes: result.duration_ms ? Math.round(result.duration_ms / 60000) : null,
    turns: result.num_turns ?? null, costUsd: result.total_cost_usd ?? null,
  });
  const errTail = redact(readJobFile(join(dir, "claude.err"), 1500) ?? "");
  // Kurze Zusammenfassung des Laufs dauerhaft festhalten: Grundlage für den Verbesserungs-Lauf
  try {
    const runsDir = join(cfg.dataDir, "runs");
    mkdirSync(runsDir, { recursive: true });
    writeFileSync(join(runsDir, `${new Date().toISOString().replace(/[:.]/g, "-")}__${c.repo.replace("/", "__")}__${c.issue}__${c.phase}.json`), JSON.stringify({
      repo: c.repo, issue: c.issue, phase: c.phase, mode: c.mode, exitCode: c.exitCode,
      status: metricStatus, problem, reported: status,
      result: typeof result.result === "string" ? redact(result.result.slice(0, 4000)) : null,
      turns: result.num_turns ?? null, costUsd: result.total_cost_usd ?? null, errTail, model: c.model ?? null, ...fallbackMark,
    }, null, 2));
  } catch (e) { log("runs:error", { error: String(e) }); }
  // Dauerhaft festhalten, auch nach dem Aufräumen: Grundlage für factory-stats
  const seconds = Math.max(0, Math.round((Date.parse(c.finishedAt) - Date.parse(c.startedAt)) / 1000));
  appendFileSync(join(cfg.dataDir, "metrics.jsonl"), JSON.stringify({
    t: new Date().toISOString(), repo: c.repo, issue: c.issue, phase: c.phase, mode: c.mode,
    status: metricStatus, exitCode: c.exitCode, seconds: Number.isFinite(seconds) ? seconds : null, ...(c.host ? { host: c.host } : {}),
    ...(waitedMinutes(dir) > 0 ? { checkSeconds: Math.round(waitedMinutes(dir, Date.parse(c.finishedAt)) * 60) } : {}),
    ...(queuedMinutes(dir) > 0 ? { queueSeconds: Math.round(queuedMinutes(dir, Date.parse(c.finishedAt)) * 60) } : {}), // in checkSeconds enthalten
    turns: result.num_turns ?? null, costUsd: result.total_cost_usd ?? null, model: c.model ?? modelFor(cfg, c.phase), auto: !!c.auto,
    ...(codex ? { agent: "codex", auth: c.auth, tokens: result.usage ?? null } : { tokens: claudeTokens(result) }), ...fallbackMark,
  }) + "\n");

  if (safetyRetry) {
    const fb = safetyChoice(openaiOf(cfg.openai)).model;
    await comment(c.repo, c.issue, `note:${c.phase}`,
      `### ↻ ${STATION_NAMES[c.phase]} wird mit Claude wiederholt\n\nOpenAI (\`${c.model}\`) hat den Lauf als mögliches Sicherheitsrisiko gesperrt. Das ist bei dieser Aufgabe sehr wahrscheinlich ein Fehlalarm.\n` +
      `Die Factory startet die Station deshalb einmal mit \`${fb}\` neu. Danach gilt wieder das eingestellte Modell.\n\n> ${redact(String(result.result ?? "").slice(0, 300)).replace(/\n/g, " ")}`).catch((e) => log("comment:error", { error: String(e).slice(0, 200) }));
  }

  // Plus oder die Modellversion lehnte ab: kein Fehlschlag. Der Status bleibt, der nächste Durchlauf startet die Station neu.
  // War das schon der Neustart nach einem Abbruch, gilt der nächste Start nicht als verlorener Lauf.
  if (switchAgent || limited || safetyRetry) {
    const s = getState(cfg, c.repo, c.issue);
    if (s.interrupted === "used") setState(cfg, c.repo, c.issue, { ...s, interrupted: "next", runStart: c.startedAt });
    await removeJob(cfg, c);
    return;
  }

  // Scheitert der Start auf dem Zuarbeiter, geht es beim nächsten Durchlauf irgendwo weiter, ohne einen Versuch zu verbrauchen
  if (moved) {
    setState(cfg, c.repo, c.issue, { ...getState(cfg, c.repo, c.issue), serverLost: true, runStart: c.startedAt });
    await removeJob(cfg, c);
    return;
  }
  // Der Status zeigt wieder die laufende Station, daran erkennt der nächste Durchlauf den Neustart. autoRetries zählt mit: insgesamt nur einer.
  if (interrupted) {
    const issue = JSON.parse(await gh(["issue", "view", String(c.issue), "-R", c.repo, "--json", "number,title,body,url,labels,comments"]));
    await setStage(c.repo, issue, RUNNING[c.phase]);
    setState(cfg, c.repo, c.issue, { ...getState(cfg, c.repo, c.issue), interrupted: "next", runStart: c.startedAt, autoRetries: AUTO_RETRIES });
    await removeJob(cfg, c);
    return;
  }

  if (ended) {
    const next: IssueState = { ...(designSha ? { designSha } : {}), ...(acceptedSha ? { acceptedSha } : {}) };
    const { merging, mergeFrom, mergeNote, merges } = prev;
    if (status.status === "failed" || (merging && status.status === "question")) {
      // Selbst gemeldeter Fehlschlag: Der Zähler bleibt, sonst startet die Automatik endlos neu
      if (status.status === "failed" && prev.autoRetries) next.autoRetries = prev.autoRetries;
      if (merging) Object.assign(next, { merging, mergeFrom, mergeNote, merges });
    } else if (c.phase === "build" && merging) Object.assign(next, { mergeFrom, merges });   // Konflikt gelöst, kurze Abnahme folgt
    else if (c.phase === "accept" && mergeFrom && status.status === "question") Object.assign(next, { mergeFrom, merges });
    else if (c.phase === "accept" && mergeFrom && acceptedSha) next.merges = merges;
    setState(cfg, c.repo, c.issue, next);
  } else {
    let detail = typeof result.result === "string" ? result.result.slice(-1500) : "";
    if (!detail) detail = errTail.slice(-800);
    detail = redact(detail).replace(/```/g, "'''").trim();
    const issue = JSON.parse(await gh(["issue", "view", String(c.issue), "-R", c.repo, "--json", "number,title,body,url,labels,comments"]));
    await setStage(c.repo, issue, "failed");
    await syncBoard(cfg, issue.url, "failed");
    await comment(c.repo, c.issue, `failed:${c.phase}`,
      `### ⚠️ Der Lauf wurde ohne gültiges Ergebnis beendet\n\n**Grund:** ${problem}\n\n` +
      (detail ? "Letzte Ausgabe:\n```\n" + detail + "\n```\n\n" : "") +
      `_Schreib einen Kommentar mit einem Hinweis, dann versucht die Factory es erneut._`);
  }
  await removeJob(cfg, c);
}

// ---------- Vorschau pro Pull Request (optional) ----------

const CADDYFILE = "/etc/software-factory/Caddyfile";
const PREVIEW_PORT = (slot: number) => 4000 + slot; // von außen erreichbar (mit Passwort)
const INTERNAL_PORT = (slot: number) => 5000 + slot; // nur lokal, dahinter läuft die App
let caddyHash: string | null = null;
let caddyFresh = false; // Caddy einmal pro Runner-Start neu aufsetzen (Konfiguration kann sich geändert haben)
const previewNoticePosted = new Set<string>();
/** Abstürze je Vorschau und Stand (repo#issue@sha). Nach PREVIEW_MAX_CRASHES startet der Runner sie für diesen Stand nicht mehr neu. */
const previewCrashes = new Map<string, number>();
export const PREVIEW_MAX_CRASHES = 2;
/** Soll die Vorschau für diesen Stand noch einmal starten? Zählt den Absturz mit. */
export function previewMayRestart(crashes: Map<string, number>, key: string, crashed: boolean): boolean {
  if (crashed) crashes.set(key, (crashes.get(key) ?? 0) + 1);
  return (crashes.get(key) ?? 0) < PREVIEW_MAX_CRASHES;
}

type Preview = { name: string; repo: string; issue: number; sha: string; slot: number; running: boolean };

async function listPreviews(): Promise<Preview[]> {
  const names = (await docker(["ps", "-a", "--filter", "label=sf.preview=1", "--format", "{{.Names}}"])).split("\n").filter(Boolean);
  const result: Preview[] = [];
  for (const name of names) {
    const info = JSON.parse(await docker(["inspect", name]))[0];
    const l = info.Config.Labels;
    result.push({ name, repo: l["sf.repo"], issue: Number(l["sf.issue"]), sha: l["sf.sha"], slot: Number(l["sf.slot"]), running: info.State.Running });
  }
  return result;
}

export const previewLink = (cfg: Config, slot: number) =>
  cfg.preview?.domain ? `https://${cfg.preview.domain}:${PREVIEW_PORT(slot)}` : `http://${cfg.preview?.host}:${PREVIEW_PORT(slot)}`;

export function caddyConfig(cfg: Config, slots: number[], hash: string): string {
  const domain = cfg.preview?.domain;
  // Mit Domain holt Caddy selbst ein Zertifikat (Ports 80 und 443 müssen erreichbar sein). Ohne Domain nur HTTP.
  const global = domain ? `{\n  admin localhost:2019\n}` : `{\n  auto_https off\n  admin localhost:2019\n}`;
  const blocks = slots.map((slot) =>
    `${domain ? `${domain}:${PREVIEW_PORT(slot)}` : `:${PREVIEW_PORT(slot)}`} {\n  basic_auth {\n    factory ${hash}\n  }\n  reverse_proxy 127.0.0.1:${INTERNAL_PORT(slot)}\n}`);
  if (domain) blocks.unshift(`${domain} {\n  respond "Software Factory: Vorschauen laufen auf eigenen Ports." 200\n}`);
  return `${global}\n\n${blocks.join("\n\n")}\n`;
}

async function writeCaddy(cfg: Config, previews: Preview[]) {
  if (!cfg.preview) return;
  if (!caddyHash) caddyHash = (await docker(["run", "--rm", "caddy:2-alpine", "caddy", "hash-password", "--plaintext", cfg.preview.password])).trim();
  writeFileSync(CADDYFILE, caddyConfig(cfg, previews.map((p) => p.slot), caddyHash));
  const running = (await docker(["ps", "--filter", "name=^sf-caddy$", "--format", "{{.Names}}"])).trim();
  if (!running || !caddyFresh) {
    await docker(["rm", "-f", "sf-caddy"]).catch(() => {});
    // Zertifikate liegen im Volume sf-caddy-data und überleben Neustarts
    await docker(["run", "-d", "--name", "sf-caddy", "--network", "host", "--restart", "unless-stopped",
      "-v", `${CADDYFILE}:/etc/caddy/Caddyfile:ro`, "-v", "sf-caddy-data:/data", "caddy:2-alpine"]);
    caddyFresh = true;
  } else {
    await docker(["exec", "sf-caddy", "caddy", "reload", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]);
  }
}

const previewDir = (cfg: Config, name: string) => join(cfg.dataDir, "previews", name);

/** Holt den Quellcode nach <src>/app, in einem kurzen Container mit GitHub-Zugang. Ohne Branch: Standard-Branch. Liefert den Commit. */
async function fetchSource(repo: string, image: string, src: string, branch = ""): Promise<string> {
  rmSync(src, { recursive: true, force: true });
  mkdirSync(src, { recursive: true });
  chownSync(src, CONTAINER_UID, CONTAINER_UID);
  const ghToken = asApp(repo) ? await APP!.token(repo, "preview") : (await gh(["auth", "token"])).trim();
  return (await docker(["run", "--rm", "-e", `REPO=${repo}`, "-e", `BRANCH=${branch}`, "-e", "GH_TOKEN",
    "-v", `${src}:/src`, "--entrypoint", "bash", image, "-c",
    `gh auth setup-git >/dev/null && gh repo clone "$REPO" /src/app -- --quiet --depth 1 \${BRANCH:+--branch "$BRANCH"} && git -C /src/app rev-parse HEAD`], { GH_TOKEN: ghToken })).trim();
}

/** Startet/aktualisiert Vorschauen für offene Factory-PRs und räumt alte weg. */
async function syncPreviews(cfg: Config, repo: string, issues: Issue[]) {
  if (!cfg.preview) return;
  const max = cfg.preview.max ?? 1;
  let previews = (await listPreviews()).filter((p) => p.repo === repo);
  const wanted = new Map<number, { url: string; number: number; sha: string }>();
  for (const issue of issues.filter((i) => stageOf(i) === "review")) {
    const pr = JSON.parse(await gh(["pr", "list", "-R", repo, "--head", `factory/${issue.number}`, "--state", "open", "--json", "number,url,headRefOid"]))[0];
    if (pr) wanted.set(issue.number, { url: pr.url, number: pr.number, sha: pr.headRefOid });
  }

  let changed = !caddyFresh;
  // Weg mit Vorschauen ohne offenen PR, mit altem Stand oder abgestürzt
  for (const p of previews) {
    const w = wanted.get(p.issue);
    if (!w || w.sha !== p.sha || !p.running) {
      const crashed = !!w && w.sha === p.sha && !p.running;
      if (crashed) {
        const tail = redact((await docker(["logs", "--tail", "15", p.name]).catch(() => "")).trim().slice(-1200));
        const again = previewMayRestart(previewCrashes, `${repo}#${p.issue}@${p.sha}`, true);
        log("preview:crashed", { repo, issue: p.issue, restart: again, tail });
      }
      await docker(["rm", "-f", p.name]).catch(() => {});
      rmSync(previewDir(cfg, p.name), { recursive: true, force: true });
      log("preview:stopped", { repo, issue: p.issue, reason: !w ? "kein offener PR" : w.sha !== p.sha ? "neuer Stand" : "abgestürzt" });
      changed = true;
    }
  }
  const all = await listPreviews();
  previews = all.filter((p) => p.repo === repo);
  const usedSlots = new Set(all.map((p) => p.slot));

  for (const [issueNr, pr] of wanted) {
    if (previews.some((p) => p.issue === issueNr)) continue;
    // Stürzt die Vorschau für denselben Stand wiederholt ab (z. B. kein Startbefehl im Repo), nicht endlos neu starten
    if (!previewMayRestart(previewCrashes, `${repo}#${issueNr}@${pr.sha}`, false)) continue;
    const slot = Array.from({ length: max }, (_, i) => i + 1).find((s) => !usedSlots.has(s));
    if (!slot) { log("preview:no-slot", { repo, issue: issueNr }); continue; }
    usedSlots.add(slot);
    const name = `sf-preview-${repo.replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase()}-${issueNr}`;
    const image = await imageFor(cfg, repo, `factory/${issueNr}`);

    // 1. Quellcode in einem kurzen Container mit GitHub-Zugang holen …
    const src = previewDir(cfg, name);
    await fetchSource(repo, image, src, `factory/${issueNr}`);

    // 2. … und die App ohne jegliche Zugangsdaten starten
    await docker(["run", "-d", "--name", name,
      "--label", "sf.preview=1", "--label", `sf.repo=${repo}`, "--label", `sf.issue=${issueNr}`,
      "--label", `sf.sha=${pr.sha}`, "--label", `sf.slot=${slot}`,
      "-p", `127.0.0.1:${INTERNAL_PORT(slot)}:3000`,
      "--memory", cfg.preview.memory ?? "1500m", "--pids-limit", "2048",
      "-v", `${src}/app:/app`, "--entrypoint", "/factory/preview.sh", image]);
    changed = true;
    const link = previewLink(cfg, slot);
    log("preview:started", { repo, issue: issueNr, pr: pr.number, url: link });

    const key = `${repo}#${pr.number}`;
    if (!previewNoticePosted.has(key)) {
      const comments = JSON.parse(await gh(["pr", "view", String(pr.number), "-R", repo, "--json", "comments"])).comments as Comment[];
      if (!comments.some((c) => isFactoryComment(c) && c.body.includes(`${MARK}preview -->`))) {
        await gh(["pr", "comment", String(pr.number), "-R", repo, "--body-file", "-"],
          `${MARK}preview -->\n### 🔍 Vorschau zum Durchklicken\n\n${link}\n\nLogin: \`factory\` · Passwort: steht in \`/etc/software-factory/config.json\` auf dem Server.\n\n_Die Vorschau braucht nach jedem neuen Stand 1–2 Minuten zum Starten. Nach Merge oder Schließen des PRs wird sie entfernt._`);
      }
      previewNoticePosted.add(key);
    }
  }
  if (changed) await writeCaddy(cfg, await listPreviews());
}

// ---------- Verbesserungs-Lauf ----------
// Wertet alle bisherigen Läufe aus und schlägt Änderungen an Playbook/Skills als PR im Factory-Repo vor.
// Auslöser: `factory-improve` (legt eine Anforderungs-Datei an) oder täglich ab improve.at (siehe improve.ts).
// Belegt einen Agent-Platz wie jeder andere Lauf.

/** Zeile für metrics.jsonl. Ohne Issue und auto, damit Aufgaben-Kennzahlen und Tagesgrenzen unberührt bleiben. */
export function improveMetric(cfg: Config, stream: string, now = new Date()) {
  let result: any = {};
  try { result = JSON.parse(stream.trim().split("\n").pop() ?? ""); } catch {}
  const ok = result.type === "result";
  return {
    t: now.toISOString(), repo: cfg.factoryRepo, phase: "improve", status: ok && !result.is_error ? "done" : "failed",
    seconds: ok && result.duration_ms ? Math.round(result.duration_ms / 1000) : null, turns: result.num_turns ?? null,
    costUsd: result.total_cost_usd ?? null, model: pickAgent(cfg, "improve").model, auto: false, tokens: claudeTokens(result),
  };
}

const improveWork = (cfg: Config) => join(cfg.dataDir, "improve-work");

/** gh für das interne Repo mit Datas Anfragen: als App mit eigenem Token, der nur Issues schreiben darf */
const inboxGh = (repo: string) => async (args: string[], input?: string) =>
  run(["gh", ...args], { input, ...(asApp(repo) ? { env: { GH_TOKEN: await APP!.token(repo, "inbox") } } : {}) });

/** Bericht und Anfragen eines beendeten Verbesserungs-Laufs übernehmen */
async function collectImprove(cfg: Config) {
  const work = improveWork(cfg), report = readJobFile(join(work, "bericht.md"), 50_000);
  const requests = parseRequests(readJobJson(join(work, "anfragen.json")));
  let note = "";
  if (requests.length && cfg.factoryRepo) {
    const repo = inboxRepo(cfg.improve, cfg.factoryRepo);
    try { log("improve:requests", { repo, ...(await sendRequests(inboxGh(repo), repo, requests, redact)) }); }
    catch (e) {
      log("improve:inbox-error", { repo, error: redact(String(e)).slice(0, 300) });
      note = `\n\n**Nicht zugestellt:** Anfragen an O'Brien oder Scotty konnten nicht in ${repo} angelegt werden (Ursache im Log unter improve:inbox-error).`;
    }
  }
  if (report?.trim()) saveReport(cfg.dataDir, redact(report) + note);
}

async function improveRunning(cfg: Config): Promise<boolean> {
  const lines = (await docker(["ps", "-a", "--filter", "label=sf.improve=1", "--format", "{{.Names}}|{{.State}}|{{.RunningFor}}"])).trim().split("\n").filter(Boolean);
  let running = false;
  for (const line of lines) {
    const [name, state] = line.split("|");
    if (state === "running") {
      const started = JSON.parse(await docker(["inspect", name]))[0].State.StartedAt;
      if ((Date.now() - Date.parse(started)) / 60000 <= cfg.jobTimeoutMinutes) { running = true; continue; }
      log("improve:timeout", { container: name });
      await docker(["kill", name]).catch(() => {});
    }
    const out = await docker(["logs", "--tail", "5", name]).catch(() => "");
    log("improve:finished", { container: name, tail: redact(out.trim().slice(-600)) });
    try { appendFileSync(join(cfg.dataDir, "metrics.jsonl"), JSON.stringify(improveMetric(cfg, readJobFile(join(improveWork(cfg), "claude.jsonl"), 500_000) ?? "")) + "\n"); }
    catch (e) { log("metrics:error", { error: String(e) }); }
    await collectImprove(cfg).catch((e) => log("improve:error", { error: String(e) }));
    await docker(["rm", "-f", name]).catch(() => {});
  }
  return running;
}

/** Startet den Lauf, wenn er angefordert oder fällig ist. true = er belegt jetzt einen Platz. */
async function maybeImprove(cfg: Config, freeSlots: number): Promise<boolean> {
  if (freeSlots <= 0) return false;
  const requested = join(cfg.dataDir, "improve-requested");
  const lastRun = join(cfg.dataDir, "improve-last");
  const metrics = join(cfg.dataDir, "metrics.jsonl");
  const rows = readJobFile(metrics, 5_000_000) ?? "";
  if (!existsSync(requested) && !(cfg.factoryRepo && improveDue(cfg.improve, rows, existsSync(lastRun) ? statSync(lastRun).mtimeMs : null))) return false;
  rmSync(requested, { force: true });
  if (!cfg.factoryRepo) { log("improve:error", { error: "factoryRepo fehlt in der Config" }); return false; }
  const since = existsSync(lastRun) ? new Date(statSync(lastRun).mtimeMs).toISOString() : "";
  writeFileSync(lastRun, new Date().toISOString());

  const work = improveWork(cfg);
  const runs = join(cfg.dataDir, "runs");
  const reports = reportsDir(cfg.dataDir);
  for (const d of [work, runs, reports]) mkdirSync(d, { recursive: true });
  if (!existsSync(metrics)) writeFileSync(metrics, "");
  chownSync(work, CONTAINER_UID, CONTAINER_UID);
  // Reste vom letzten Lauf dürfen nicht als neues Ergebnis gelten
  for (const f of ["bericht.md", "anfragen.json", "claude.jsonl"]) rmSync(join(work, f), { recursive: true, force: true });
  const repo = inboxRepo(cfg.improve, cfg.factoryRepo);
  const inbox = await readInbox(inboxGh(repo), repo).then((eintraege) => ({ erreichbar: true, eintraege }))
    .catch((e) => { log("improve:inbox-error", { repo, error: redact(String(e)).slice(0, 300) }); return { erreichbar: false, eintraege: [] }; });
  writeJobFile(join(work, "postfach.json"), JSON.stringify(inbox, null, 2));
  writeJobFile(join(work, "zahlen.json"), JSON.stringify({ letzteAuswertung: since || null, ...history(rows, Date.now(), { signals: readSignals(cfg.dataDir, cfg.repos), rollouts: rollouts(), energy: readEnergy(cfg.dataDir) }) }, null, 2));
  const access = await githubAccess(cfg, "sf-improve", cfg.factoryRepo, "improve");
  const authVar = process.env.CLAUDE_CODE_OAUTH_TOKEN ? "CLAUDE_CODE_OAUTH_TOKEN" : "ANTHROPIC_API_KEY";
  await docker(["run", "-d", "--name", "sf-improve", "--label", "sf.improve=1",
    ...agentLimits(cfg),
    "-e", `REPO=${cfg.factoryRepo}`, "-e", `MODEL=${pickAgent(cfg, "improve").model}`, "-e", `FACTORY_LANGUAGE=${languageOf(cfg.language)}`, ...access.args, "-e", authVar,
    "-v", `${work}:/work`, "-v", `${runs}:/data/runs:ro`, "-v", `${metrics}:/data/metrics.jsonl:ro`,
    "-e", `SINCE=${since}`, "-v", `${reports}:/data/berichte:ro`, "--entrypoint", "/factory/improve.sh", cfg.image], access.env);
  log("improve:started", { repo: cfg.factoryRepo });
  return true;
}

// ---------- Hauptschleife ----------

/** Ein Lauf ging verloren (z. B. Server-Neustart): einmal automatisch neu starten, danach entscheidet der Mensch. */
async function lostJob(cfg: Config, repo: string, issue: Issue): Promise<boolean> {
  const s = getState(cfg, repo, issue.number);
  if (s.hostLost || s.serverLost) return true; // lag am Rechner, zählt nicht als Versuch
  if (s.interrupted === "next") return true; // schon gezählt, siehe finish()
  if ((s.lostRetries ?? 0) < 1 && !s.interrupted) { setState(cfg, repo, issue.number, { ...s, lostRetries: (s.lostRetries ?? 0) + 1 }); return true; }
  await setStage(repo, issue, "failed");
  await syncBoard(cfg, issue.url, "failed");
  await comment(repo, issue.number, `failed:${lastFactoryMarker(issue)?.phase ?? (needsSpec(issue) ? "spec" : "build")}`,
    `### ⚠️ Der Lauf ist wiederholt verloren gegangen\n\nDie Factory startet ihn nicht noch einmal automatisch, damit keine Endlosschleife entsteht.\n\n_Schreib einen Kommentar, dann versucht sie es erneut._`);
  // autoRetries bleibt stehen, sonst könnten verlorene Läufe und Automatik-Neustarts einander endlos anstoßen
  setState(cfg, repo, issue.number, { ...(s.designSha ? { designSha: s.designSha } : {}), ...(s.autoRetries ? { autoRetries: s.autoRetries } : {}) });
  return false;
}

/** Labels, die Menschen setzen */
export const labelState = (issue: { labels: { name: string }[] }) => {
  const names = new Set(issue.labels.map((l) => l.name.toLowerCase()));
  return { designOk: names.has(DESIGN_OK_LABEL) };
};

/**
 * Automerge für einen Pull Request im Review. Liefert den Hinweis für die Konsole, wenn er wartet, und ob gemergt wurde.
 * Hinweise stehen am Pull Request, nicht im Issue: Dort würde ein Factory-Kommentar eine gerade geschriebene Antwort verdecken.
 */
async function autoMerge(cfg: Config, repo: string, issue: Issue): Promise<{ merged: boolean; note?: string; resolve?: string }> {
  const pr = await findPr(repo, issue.number, "open");
  if (!pr) return { merged: false };
  const s = getState(cfg, repo, issue.number);
  // Ein Durchlauf kann dauern (Image-Bau). Direkt vor dem Merge deshalb neu lesen: Not-Aus, Schalter, Labels, Kommentare
  const stillOn = async () => {
    const a = automationOf(existsSync(CONFIG_PATH) ? loadConfig() : cfg);
    const now: Issue = { ...issue, ...JSON.parse(await gh(["issue", "view", String(issue.number), "-R", repo, "--json", "labels,comments"])) };
    return stageOf(now) === "review" && !humanCommentsSinceFactory(cfg, now).length
      && mergeAllowed(a, isAutoMergeJob(autoMergeJobs(cfg.dataDir, a.mergeRepos), repo, issue.number));
  };
  const r = await tryMerge(gh, repo, pr.number, s.acceptedSha, stillOn);
  if (r.action === "wait") return { merged: false, note: r.reason };
  const say = (text: string) => gh(["pr", "comment", String(pr.number), "-R", repo, "--body-file", "-"], `${MARK}automerge -->\n${text}`)
    .catch((e) => log("merge:comment-error", { repo, issue: issue.number, error: String(e) }));
  if (r.action === "merged") {
    log("merge:auto", { repo, issue: issue.number, pr: pr.number, sha: r.sha });
    await say(`### 🤖 Automatisch gemergt\n\nAbnahme bestanden, Pflicht-Checks grün auf \`${r.sha.slice(0, 7)}\`. Automerge war im Betrieb und für diesen Job eingeschaltet.`);
    return { merged: true };
  }
  // Nur der Konflikt steht im Weg: Die Factory holt den Standard-Branch selbst herein, der Mensch muss nichts tun
  if (r.reason === CONFLICT_REASON && (s.merges ?? 0) < MAX_MERGES) {
    return { merged: false, note: "Konflikt mit dem Standard-Branch, die Factory löst ihn", resolve: r.url };
  }
  const hold = `${r.sha}:${r.reason}`;
  if (s.mergeHold !== hold) {
    setState(cfg, repo, issue.number, { ...s, mergeHold: hold });
    log("merge:hold", { repo, issue: issue.number, pr: pr.number, reason: r.reason });
    await say(`### ✋ Automerge wartet auf dich\n\n${redact(r.reason)}\n\n_Prüf den Pull Request und merge ihn selbst, oder schreib deinen Änderungswunsch ins Issue #${issue.number}._`);
  }
  return { merged: false, note: r.reason };
}

/** Automatik-Stand für einen Durchlauf: Einstellungen, Verbrauch der letzten 24 Stunden und Pausen */
type Night = { a: Automation; usage: { runs: number; costUsd: number }; running: number; blocked: string; limits: ClaudeLimits };

async function tickRepo(cfg: Config, repo: string, containers: Container[], slots: { free: number; codex: number; blocked?: boolean; maintenance?: boolean }, night: Night) {
  // Irgendwo ein Platz frei? Ob der Job dorthin darf, klärt placeFor
  const anyFree = () => !slots.blocked && !maintenanceOf(cfg.dataDir) && (slots.free > 0 || workersOf(cfg).workers.some((w) => freeOn(cfg, w) > 0));
  let issues: Issue[] = JSON.parse(await gh(["issue", "list", "-R", repo, "--label", cfg.label, "--state", "open",
    "--json", "number,title,body,url,labels,comments", "--limit", "100"]));
  const openNumbers = new Set(issues.map((i) => i.number));
  const plan = await fetchPlan(repo);
  consoleState.plans.set(repo, plan);
  if (plan.state === "error") log("plan:error", { repo, error: plan.error });

  // Für Baum, Vorgänger und Reihenfolge: ein Fehler hier hält sonst nichts auf
  try { consoleState.openIssues.set(repo, await fetchOpenIssues(gh, repo)); }
  catch (e) { log("issues:error", { repo, error: String(e).slice(0, 200) }); }

  // Wer den nächsten freien Platz bekommt: siehe schedule.ts. Ohne lesbaren Einsatzplan gilt der zuletzt gelesene.
  try { consoleState.dispatch.set(repo, await fetchDispatch(gh, repo, (l) => isTrusted(cfg, l) && !isAppLogin(l))); }
  catch (e) { log("dispatch:error", { repo, error: String(e).slice(0, 200) }); }
  const flags = flagsOf(cfg.dataDir, repo);
  issues = byPriority(issues, { plan: plan.plan, open: consoleState.openIssues.get(repo), flags, order: consoleState.dispatch.get(repo)?.order ?? [] });

  // Label entfernt oder Issue geschlossen → laufenden Job stoppen und als beendet erfassen
  for (const c of containers.filter((c) => c.repo === repo && !openNumbers.has(c.issue))) {
    log("job:stopped", { repo, issue: c.issue, reason: "Label entfernt oder Issue geschlossen" });
    if (c.host) { await dropJob(cfg, c, false); continue; }
    await killJob(cfg, c);
    await removeJob(cfg, c);
    if (c.agent === "codex") { dropCodexHome(cfg.dataDir, c.name); slots.codex--; }
    slots.free++;
  }

  // Alte Labels aus der ersten Version umstellen
  for (const issue of issues) {
    const legacy = LEGACY[stageOf(issue) ?? ""];
    if (legacy) await setStage(repo, issue, legacy);
  }

  // Aufsicht für den Projektleiter. Schlägt sie fehl, bleibt der Zustand erledigter Issues bis zum nächsten Durchlauf liegen
  const lead = listed(night.a.leadRepos, repo);
  let watched = true;
  if (lead) {
    try {
      for (const m of await watchMerges(gh, cfg.dataDir, repo, (n) => getState(cfg, repo, n).acceptedSha)) {
        log("lead:merge-without-acceptance", { repo, ...m });
        await gh(["pr", "comment", String(m.pr), "-R", repo, "--body-file", "-"], `${MARK}lead -->\n### ⚠️ Ohne bestandene Abnahme gemergt\n\nFür den gemergten Stand ist keine bestandene Abnahme gespeichert. Gemergt hat \`${m.by}\`.`)
          .catch((e) => log("lead:comment-error", { repo, pr: m.pr, error: String(e).slice(0, 200) }));
      }
    } catch (e) { watched = false; log("lead:watch-error", { repo, error: String(e).slice(0, 300) }); }
  }

  // Review abgeschlossen: PR gemergt → Fertig
  const closed: Issue[] = JSON.parse(await gh(["issue", "list", "-R", repo, "--label", "factory:review", "--state", "closed",
    "--json", "number,title,body,url,labels,comments", "--limit", "20"]));
  for (const issue of watched ? [...closed, ...issues.filter((i) => stageOf(i) === "review")] : []) {
    if (await findPr(repo, issue.number, "merged")) {
      await setStage(repo, issue, "done");
      await syncBoard(cfg, issue.url, "done");
      rmSync(jobDir(cfg, repo, issue.number), { recursive: true, force: true });
      forgetHome(cfg, containerName(repo, issue.number));
      rmSync(scenarioDir(cfg, repo, issue.number), { recursive: true, force: true });
      rmSync(stateFile(cfg, repo, issue.number), { force: true });
      rmSync(stationFile(cfg, repo, issue.number), { force: true });
      rmSync(verifiedFile(cfg, repo, issue.number), { force: true });
      setAutoMergeJobs(cfg.dataDir, repo, [issue.number], null);
      log("job:done", { repo, issue: issue.number });
      // Für die Kennzahlen (Durchlaufzeit, Kosten je Merge): keine Station, nur der Zeitpunkt des Merges
      try { appendFileSync(join(cfg.dataDir, "metrics.jsonl"), JSON.stringify({ t: new Date().toISOString(), repo, issue: issue.number, phase: "done", status: "merged" }) + "\n"); }
      catch (e) { log("metrics:error", { error: String(e) }); }
    }
  }

  const mergeJobs = autoMergeJobs(cfg.dataDir, night.a.mergeRepos), mergeNotes = new Map<number, string>();
  let mergedOne = false;
  // Freigaben des Projektleiters zuerst: Eine gerade gemergte Spec geht im selben Durchlauf weiter
  if (leadActive(night.a, repo)) {
    try {
      mergedOne = await mergeApproved(repo, {
        gh, mark: MARK, log, isFactory: isFactoryComment,
        mayApprove: (c) => mayApprove(cfg, repo, c as Comment),
        checkSpec: (files, body, n) => checkSpecFiles(files, body, n).problem ?? null,
        stillOn: async () => leadActive(automationOf(existsSync(CONFIG_PATH) ? loadConfig() : cfg), repo),
      });
    } catch (e) { log("lead:error", { repo, error: String(e).slice(0, 300) }); }
  }
  let suite: Awaited<ReturnType<typeof suiteOf>> = null;
  try { suite = await suiteOf(repo); } catch (e) { log("suite:error", { repo, error: String(e).slice(0, 200) }); }
  for (const issue of issues) {
    const status = stageOf(issue);
    const running = containers.find((c) => c.repo === repo && c.issue === issue.number && openNumbers.has(c.issue));
    const labels = labelState(issue);
    // Die Spec gibt immer der Mensch oder sein Projektleiter frei, auch bei voller Automatik
    const auto = (role: Phase) => role !== "spec" && autoFor(night.a, role as AutoRole);
    if (running) {
      // Genauen Schritt aus dem laufenden Job aufs Board bringen
      const step = readJobJson(join(jobDir(cfg, repo, issue.number), "status.json"), 10_000)?.step || undefined;
      if (status) await syncBoard(cfg, issue.url, status, step);
      if (!slots.blocked) {
        try { if (await moveToWorker(cfg, running, issue, auto("build"))) slots.free++; }
        catch (e) { log("job:move-error", { repo, issue: issue.number, error: redact(String(e)).slice(0, 300) }); }
      }
      continue;
    }
    if (!status) { await setStage(repo, issue, "new"); }
    let current = stageOf(issue)!;

    // Abarbeitungsplan ist Pflicht: neue Issues halten an, bis PLAN.md da ist, und laufen danach von selbst weiter.
    // Bei einem GitHub-Fehler (state "error") wird nichts angehalten oder freigegeben.
    if (current === "question" && waitsForPlan(issue)) {
      if (plan.state !== "ok") { await syncBoard(cfg, issue.url, current); continue; }
      await setStage(repo, issue, "new");
      current = "new";
      log("plan:found", { repo, issue: issue.number });
    } else if (current === "new" && plan.state === "missing") {
      await comment(repo, issue.number, "question", noPlanText(repo));
      await setStage(repo, issue, "question");
      await syncBoard(cfg, issue.url, "question");
      log("plan:missing", { repo, issue: issue.number });
      continue;
    }
    // Spec-PR gemergt = Freigabe: Pfad ins Issue schreiben (daran erkennt die Prüfung die Spec) und normal weitermachen
    if (current === "spec_review") {
      const pr = await findPr(repo, issue.number, "merged", "spec");
      const path = pr && (await readSpecPr(repo, issue.number, pr.url)).path;
      if (path) {
        const text = `### ✅ Spec freigegeben\n\nSpec: ${path}\n\n_Die Factory macht jetzt weiter._`;
        await comment(repo, issue.number, "spec_ok", text);
        issue.comments.push({ author: { login: FACTORY_LOGIN }, body: `${MARK}spec_ok -->\n${text}`, createdAt: new Date().toISOString() });
        rmSync(jobDir(cfg, repo, issue.number), { recursive: true, force: true });
        await setStage(repo, issue, "new");
        current = "new";
        log("spec:approved", { repo, issue: issue.number, spec: path });
      }
    }
    await syncBoard(cfg, issue.url, current);
    if (current === "done") continue;

    // Was als Nächstes zu tun ist
    let phase: Phase | null = null;
    let mode: Mode = "new";
    let prUrl: string | undefined;
    let lost = false;
    const marker = lastFactoryMarker(issue);
    const answered = humanCommentsSinceFactory(cfg, issue).length > 0;
    if (current === "new") phase = needsSpec(issue) ? "spec" : "check";
    else if (current === "spec") { phase = "spec"; mode = "retry"; lost = true; }                // Spec-Job verloren
    else if (current === "spec_review") { if (answered) { phase = "spec"; mode = "answer"; } }   // Anmerkungen zur Spec
    else if (current === "checking") { phase = "check"; mode = "retry"; lost = true; }          // Prüf-Job verloren
    else if (current === "approved") phase = cfg.designPhase !== false ? "design" : "build";
    else if (current === "designing") { phase = "design"; mode = "retry"; lost = true; }       // Architektur-Job verloren
    else if (current === "design_review") {
      // Auch bei voller Automatik: Hier landet nur, was laut Spec oder Einstellung eine Freigabe braucht
      // und das Label zählt nur vom Menschen oder seinem Projektleiter, nicht von einer Station
      if (labels.designOk && !(await labeledByApp(repo, issue.number, DESIGN_OK_LABEL))) {
        await gh(["issue", "edit", String(issue.number), "-R", repo, "--remove-label", DESIGN_OK_LABEL]).catch(() => {});
        await setStage(repo, issue, "designed");
        phase = "build";
      } else if (answered) { phase = "design"; mode = "answer"; }                              // Anmerkungen zum Design
    }
    else if (current === "designed") phase = "build";
    else if (current === "working") {
      const s = getState(cfg, repo, issue.number);
      if (s.merging === "auto") {
        // Lauf ohne Agent verloren: zurück ins Review, der nächste Durchlauf entscheidet neu (der Versuch zählt)
        const { merging: _, ...rest } = s;
        await setStage(repo, issue, "review");
        await syncBoard(cfg, issue.url, "review");
        setState(cfg, repo, issue.number, rest);
        continue;
      }
      phase = "build";
      mode = s.merging ? "conflict" : marker?.status === "rework" ? "rework" : "retry";         // Konflikt, Rückgabe aus der Abnahme oder Job verloren
      lost = mode === "retry" || s.merging === "agent";
      if (mode !== "retry") prUrl = (await findPr(repo, issue.number, "open"))?.url;
    }
    else if (current === "accepting") { phase = "accept"; prUrl = (await findPr(repo, issue.number, "open"))?.url; }
    else if (answered && current === "question") { phase = (marker?.phase as Phase) ?? "check"; mode = "answer"; }
    else if (answered && current === "rejected") { phase = "check"; mode = "answer"; }
    else if (answered && current === "failed") { phase = (marker?.phase as Phase) ?? "build"; mode = "retry"; }
    else if (current === "failed" && auto((marker?.phase as Phase) ?? "build")
      && (getState(cfg, repo, issue.number).autoRetries ?? 0) < AUTO_RETRIES && anyFree()) {
      // Automatik: einmal von selbst neu versuchen, danach entscheidet der Mensch
      phase = (marker?.phase as Phase) ?? "build"; mode = "retry";
    }
    else if (answered && current === "review") {
      prUrl = (await findPr(repo, issue.number, "open"))?.url;
      if (prUrl) { phase = "build"; mode = "change-request"; }
    }
    // Höchstens ein Merge je Repo und Durchlauf: Danach muss GitHub die übrigen Pull Requests neu auf Konflikte prüfen
    else if (current === "review" && !mergedOne && mergeAllowed(night.a, isAutoMergeJob(mergeJobs, repo, issue.number))) {
      try {
        const m = await autoMerge(cfg, repo, issue);
        mergedOne = m.merged;
        if (m.note) mergeNotes.set(issue.number, m.note);
        if (m.resolve) { phase = "build"; mode = "merge"; prUrl = m.resolve; }
      } catch (e) { log("merge:error", { repo, issue: issue.number, error: String(e).slice(0, 300) }); }
    }
    if (!phase) continue;
    // Ein gemeinsamer Platz-Pool für alle Phasen. Ohne freien Platz bleibt das Issue in seinem Status und kommt beim nächsten Durchlauf dran.
    if (!anyFree()) continue;
    if (night.a.paused) continue;
    // Ohne Agent: braucht einen Platz, aber weder Kontingent noch Budget
    if (mode === "merge") {
      const place = await placeFor(cfg, repo, issue.number, "build", mode, "claude", slots.free);
      if (!place) continue;
      const { hostLost: _h, serverLost: _s, ...s } = getState(cfg, repo, issue.number);
      setState(cfg, repo, issue.number, { ...s, merging: "auto", merges: (s.merges ?? 0) + 1 });
      await launch(cfg, repo, issue, "build", "merge", prUrl, undefined, { choice: { agent: "claude", model: "ohne", auth: "claude" }, place });
      if (!place.worker) slots.free--;
      continue;
    }
    // Ein Fehlschlag beim Lösen eines Konflikts geht dort weiter, nicht als neuer Bau
    if (phase === "build" && mode === "retry" && getState(cfg, repo, issue.number).merging) { mode = "conflict"; prUrl = (await findPr(repo, issue.number, "open"))?.url; }
    // Teil-Issues eines Schritts nacheinander: erst weiter, wenn das vorige gemergt ist
    if (current === "new" && waitsFor(plan.plan, issue.number, consoleState.openIssues.get(repo), cfg.label)) continue;
    // Vorgänger aus PLAN.md ("braucht: …") noch nicht gemergt: warten statt prüfen, sonst lehnt die Prüfung ab
    if (phase === "check" && (current === "new" || current === "rejected")) {
      const needs = unmetNeeds(plan.plan, issue.number, consoleState.openIssues.get(repo));
      if (needs.length) {
        if (current === "new" && !issue.comments.some((c) => isFactoryComment(c) && c.body.includes(`${MARK}waits`))) {
          await comment(repo, issue.number, "waits", waitText(needs));
          log("plan:waits", { repo, issue: issue.number, needs: needs.map((n) => n.id) });
        }
        continue;
      }
    }
    // Vor einem Abnahme-Schritt läuft die volle Testreihe
    if (phase === "check" && current === "new" && suite && isAcceptanceStep(stepOf(plan.plan, issue.number, consoleState.openIssues.get(repo)))) {
      const gate = suiteGate(readSuite(cfg.dataDir, repo), suite.head, issue.number, (n) => !!consoleState.openIssues.get(repo)?.some((i) => i.number === n));
      if (gate === "run" && slots.free > 0) { // die Testreihe läuft nur auf dem Master
        try { await startSuite(cfg, repo, suite.command, issue.number); slots.free--; }
        catch (e) { log("suite:error", { repo, issue: issue.number, error: String(e).slice(0, 300) }); }
      }
      if (gate !== "go") continue;
    }
    // Specs zählen nicht für die Bremsen: Sie sind klein, und ohne sie steht der Plan
    const autoRun = phase !== "spec";
    if (autoRun) {
      const b = budgetLeft(night.a, night.usage, night.running);
      if (!b.ok) { if (!night.blocked) log("auto:budget", { reason: b.reason }); night.blocked = b.reason!; continue; }
    }
    // OpenAI-Läufe begrenzen (schont das Plus-Kontingent): Das Issue wartet, bis ein OpenAI-Platz frei ist
    // Nach einer Sicherheitssperre von OpenAI läuft genau diese Station einmal mit Claude
    const safety = getState(cfg, repo, issue.number).safetyRetry === phase;
    const choice = safety ? safetyChoice(openaiOf(cfg.openai)) : pickAgent(cfg, phase);
    const codexMax = openaiOf(cfg.openai).maxParallel;
    if (choice.agent === "codex" && codexMax && slots.codex >= codexMax) continue;
    // Claude-Kontingent leer: warten. Aufgaben, deren Phase ein anderes Modell nutzt, laufen weiter.
    const limit = choice.agent === "claude" ? limitFor(night.limits, choice.model) : undefined;
    if (limit) { night.blocked ||= limitText(limit); continue; }
    const place = await placeFor(cfg, repo, issue.number, phase, mode, agentKind(choice), slots.free);
    if (!place) continue;
    if (lost && !(await lostJob(cfg, repo, issue))) continue;
    if (current === "failed" && !answered) {
      const s = getState(cfg, repo, issue.number);
      setState(cfg, repo, issue.number, { ...s, autoRetries: (s.autoRetries ?? 0) + 1 });
      log("auto:retry", { repo, issue: issue.number, phase });
    }
    // Neustart nach einem Abbruch. Hat seit dem Beginn des Laufs ein Mensch geschrieben, fängt der Agent mit dem Kommentar an, statt nur zu prüfen.
    const before = getState(cfg, repo, issue.number), resume = before.interrupted === "next" || !!before.hostLost || !!before.serverLost;
    const unread = resume && humanCommentsSinceFactory(cfg, issue).some((c) => !(Date.parse(c.createdAt) <= Date.parse(before.runStart ?? "")));
    if (resume) { const { hostLost: _h, serverLost: _s, ...rest } = before; setState(cfg, repo, issue.number, { ...rest, ...(before.interrupted === "next" ? { interrupted: "used" as const } : {}) }); }
    else if (current === "failed" && answered) {
      const { interrupted: _i, lostRetries: _l, outages: _o, ...rest } = before; // vom Menschen neu gestartet: neuer Lauf, neuer Versuch
      setState(cfg, repo, issue.number, rest);
    }
    const opts = { auto: autoRun, noQuestions: auto(phase), choice, resume: resume && !unread, place };

    if (phase === "accept") {
      if (!prUrl) prUrl = (await findPr(repo, issue.number, "open"))?.url;
      const reworks = reworksSinceApproval(issue);
      const last = reworks >= cfg.maxReworks;
      const from = getState(cfg, repo, issue.number).mergeFrom;
      await launch(cfg, repo, issue, "accept", mode, prUrl,
        `Abnahme-Runde: ${reworks + 1}${last ? " (letzte Runde: keine Rückgabe mehr. Bestanden → accepted, sonst unresolved)" : ""}` +
        (from ? `\n- Kurze Abnahme: Der Pull Request war auf \`${from}\` schon abgenommen, danach kam nur der Standard-Branch herein. Prüfe die Checks, die Lösung der Konflikte (\`git show --cc HEAD\`, bei weiteren Commits \`git diff ${from.slice(0, 12)}...HEAD\`) und nur die Szenarien, die davon berührt sind.` : ""), opts);
    } else {
      const s = getState(cfg, repo, issue.number);
      if (mode === "conflict") setState(cfg, repo, issue.number, { ...s, merging: "agent" });
      await launch(cfg, repo, issue, phase, mode, prUrl, mode === "conflict" && s.mergeNote ? `Ergebnis des Versuchs ohne Agent: ${s.mergeNote}` : undefined, opts);
    }
    if (safety) { const s = getState(cfg, repo, issue.number); delete s.safetyRetry; setState(cfg, repo, issue.number, s); }
    if (!place.worker) slots.free--;
    if (choice.agent === "codex") slots.codex++;
    if (autoRun) night.running++;
  }

  if (suite && slots.free > 0 && !night.a.paused && suiteDue(readSuite(cfg.dataDir, repo), suite.head)) {
    try { await startSuite(cfg, repo, suite.command); slots.free--; }
    catch (e) { log("suite:error", { repo, error: String(e).slice(0, 300) }); }
  }

  consoleState.issues.set(repo, [...issues].sort((a, b) => a.number - b.number).map((i) => ({ repo, number: i.number, title: i.title, url: i.url, stage: stageOf(i) ?? "new", needsSpec: needsSpec(i), since: i.comments.findLast(isFactoryComment)?.createdAt || undefined, mergeNote: mergeNotes.get(i.number) })));
  if (lead) {
    const a = night.a;
    await syncStatus(gh, repo, {
      automatic: leadActive(a, repo), paused: a.paused, mode: a.mode,
      mergeAuto: a.merge === "auto", mergeDefault: listed(a.mergeRepos, repo),
      runs: night.usage.runs + night.running, maxRuns: a.maxRunsPerDay, costUsd: night.usage.costUsd, maxCostUsd: a.maxCostPerDay, blocked: night.blocked,
      flags: flagStatus(plan.plan, flags), suite: suite ? suiteText(readSuite(cfg.dataDir, repo)) : undefined,
      waiting: [...mergeNotes].map(([n, reason]) => ({ issue: n, reason })), alerts: mergeAlerts(cfg.dataDir, repo),
    }, (login) => login === FACTORY_LOGIN || isAppLogin(login)).catch((e) => log("lead:status-error", { repo, error: String(e).slice(0, 300) }));
  }
  if (existsSync(nightlyFile(NIGHTLY_DIR, repo)) || existsSync(suiteFile(cfg.dataDir, repo))) {
    try {
      consoleState.nightlyIssues.set(repo, JSON.parse(await gh(["issue", "list", "-R", repo, "--label", NIGHTLY_LABEL, "--state", "open",
        "--json", "number,title,url,createdAt", "--limit", "20"])));
    } catch (e) { log("nightly:error", { repo, error: String(e) }); }
  } else consoleState.nightlyIssues.delete(repo);
  // Vorschauen bauen Images: nicht während einer Wartung
  if (!slots.maintenance) await syncPreviews(cfg, repo, issues).catch((e) => log("preview:error", { repo, error: String(e) }));
  // Nur für die Kennzahlen: ein Fehler hält nichts auf, der nächste Durchlauf versucht es wieder
  await collectSignals(gh, cfg.dataDir, repo).catch((e) => log("signals:error", { repo, error: redact(String(e)).slice(0, 200) }));
}

// ---------- Volle Testreihe nach Bedarf (Regeln in suite.ts) ----------

const suiteName = (repo: string) => `sf-suite-${repo.replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase()}`;
const suiteWork = (cfg: Config, repo: string) => join(suitesDir(cfg.dataDir), suiteName(repo));

export async function listSuites(): Promise<{ name: string; repo: string; running: boolean; startedAt: string; exitCode: number }[]> {
  const names = (await docker(["ps", "-a", "--filter", "label=sf.suite=1", "--format", "{{.Names}}"])).split("\n").filter(Boolean);
  const out = [];
  for (const name of names) {
    const info = JSON.parse(await docker(["inspect", name]))[0];
    out.push({ name, repo: info.Config.Labels["sf.repo"], running: info.State.Running, startedAt: info.State.StartedAt, exitCode: info.State.ExitCode });
  }
  return out;
}

const suiteCommands = new Map<string, { head: string; command: string }>();
/** Stand des Standard-Branches und Befehl der Testreihe. null = Repo hat keine. */
async function suiteOf(repo: string): Promise<{ head: string; command: string } | null> {
  const head = (await gh(["api", `repos/${repo}/commits/HEAD`, "--jq", ".sha"])).trim();
  let known = suiteCommands.get(repo);
  if (known?.head !== head) {
    let setup = "";
    try { setup = Buffer.from(JSON.parse(await gh(["api", `repos/${repo}/contents/.factory/setup.json`])).content, "base64").toString("utf8"); }
    catch (e) { if (!/Not Found|HTTP 404/.test(String(e))) throw e; }
    known = { head, command: suiteCommand(setup) };
    suiteCommands.set(repo, known);
  }
  return known.command ? known : null;
}

async function startSuite(cfg: Config, repo: string, command: string, before?: number) {
  const name = suiteName(repo), src = suiteWork(cfg, repo), old = readSuite(cfg.dataDir, repo);
  await docker(["rm", "-f", name]).catch(() => {});
  const image = await imageFor(cfg, repo);
  const sha = await fetchSource(repo, image, src);
  // Die Testreihe wartet wie factory-verify auf die Testsperre. state/started sagt, ab wann das Zeitlimit zählt.
  const state = join(src, "state");
  mkdirSync(state, { recursive: true });
  rmSync(join(state, "started"), { force: true });
  chownSync(state, CONTAINER_UID, CONTAINER_UID);
  const lock = `if [ -r ${CHECK_LOCK} ] && command -v flock >/dev/null; then exec 9<${CHECK_LOCK}; flock 9; fi; touch /state/started`;
  // Ohne Zugangsdaten: Die Testreihe braucht nur den Code
  await docker(["run", "-d", "--name", name, "--label", "sf.suite=1", "--label", `sf.repo=${repo}`, ...agentLimits(cfg),
    "-v", `${src}/app:/work`, "-v", `${state}:/state`, ...lockMount(cfg), "-w", "/work", "--entrypoint", "bash", image, "-lc", `${lock}; { ${command}\n} 2>&1 9<&-`]);
  writeSuite(cfg.dataDir, { name: "Volle Testreihe", repo, onDemand: true, state: "running", sha, startedAt: new Date().toISOString(), finishedAt: "", exitCode: null, summary: "",
    ...(old?.issue ? { issue: old.issue, issueUrl: old.issueUrl } : {}), ...(before ? { before } : {}) });
  log("suite:started", { repo, sha, before });
}

/** Das Zeitlimit zählt ab der Testsperre. Bekommt die Testreihe sie nie, ist nach dem Dreifachen Schluss. */
export function suiteLate(cfg: Config, repo: string, startedAt: number, now = Date.now()): boolean {
  let since = startedAt, limit = cfg.jobTimeoutMinutes * HARD_LIMIT;
  try { since = statSync(join(suiteWork(cfg, repo), "state", "started")).mtimeMs; limit = cfg.jobTimeoutMinutes; } catch {}
  return (now - since) / 60_000 > limit;
}

/** Beendete Testreihen auswerten, zu lange abbrechen. Liefert, wie viele noch laufen. */
export async function syncSuites(cfg: Config, paused: boolean): Promise<number> {
  const all = await listSuites();
  let running = 0;
  for (const c of all) {
    const s = readSuite(cfg.dataDir, c.repo), late = suiteLate(cfg, c.repo, Date.parse(c.startedAt));
    if (c.running && !late && !paused) { running++; continue; }
    if (c.running) await docker(["kill", c.name]).catch(() => {});
    try {
      if (s && s.state === "running") {
        const out = redact(await docker(["logs", "--tail", "400", c.name]).catch(() => ""));
        if (c.running && paused) writeSuite(cfg.dataDir, { ...s, state: "lost", finishedAt: new Date().toISOString(), summary: "Not-Aus" });
        else await finishSuite(cfg, s, c.running ? 137 : c.exitCode, out, c.running ? `Zeitlimit von ${cfg.jobTimeoutMinutes} Minuten überschritten` : "");
      }
    } catch (e) { log("suite:error", { repo: c.repo, error: String(e).slice(0, 300) }); continue; } // Container bleibt, nächster Durchlauf versucht es wieder
    await docker(["rm", "-f", c.name]).catch(() => {});
    rmSync(suiteWork(cfg, c.repo), { recursive: true, force: true });
  }
  // Container weg, etwa nach einem Aufräumen auf dem Server
  for (const repo of cfg.repos) {
    const s = readSuite(cfg.dataDir, repo);
    if (s?.state === "running" && !all.some((c) => c.repo === repo)) writeSuite(cfg.dataDir, { ...s, state: "lost", finishedAt: new Date().toISOString(), summary: "Lauf verloren" });
  }
  return running;
}

async function finishSuite(cfg: Config, s: SuiteState, exitCode: number, out: string, reason: string) {
  const done: SuiteState = { ...s, state: exitCode === 0 ? "passed" : "failed", exitCode, finishedAt: new Date().toISOString(), summary: reason || suiteSummary(out) };
  const open = s.issue ? (await gh(["api", `repos/${s.repo}/issues/${s.issue}`, "--jq", ".state"])).trim() === "open" : false;
  if (exitCode === 0) {
    if (open) await gh(["issue", "close", String(s.issue), "-R", s.repo, "--comment", `Die volle Testreihe läuft wieder durch (Stand \`${s.sha.slice(0, 7)}\`).`]);
  } else {
    const important = out.split("\n").filter((l) => /FAILED|ERROR|\b(passed|failed)\b/.test(l)).slice(-40);
    const text = suiteFailText(done, reason, (important.length ? important : out.trim().split("\n").slice(-40)).join("\n").slice(-6000));
    if (open) await gh(["issue", "comment", String(s.issue), "-R", s.repo, "--body-file", "-"], text);
    else {
      await ensureLabel(gh, s.repo, NIGHTLY_LABEL, "FBCA04", "Fehler der vollen Testreihe");
      const url = (await gh(["issue", "create", "-R", s.repo, "--title", `Volle Testreihe: Fehler auf ${s.sha.slice(0, 7)}`, "--label", NIGHTLY_LABEL, "--body-file", "-"], text)).trim().split("\n").pop()!;
      done.issue = Number(url.match(/\/issues\/(\d+)$/)?.[1]) || undefined;
      done.issueUrl = url;
    }
  }
  writeSuite(cfg.dataDir, done);
  log("suite:finished", { repo: s.repo, sha: s.sha, state: done.state, summary: done.summary, issue: done.issue });
}

/** Nutzt irgendeine Rolle ein OpenAI-Modell? */
export const usesOpenAI = (cfg: Config) => [cfg.model, ...Object.values(cfg.models ?? {})].some((m) => isOpenAI(m));

/**
 * Einmal am Tag: Modellkatalog des Kontos holen (Grundlage für „neueste Version je Familie“) und die Plus-Anmeldung frisch halten.
 * Die Erneuerung macht nur dieser Aufruf: Jobs bekommen den Zugang ohne Erneuerungs-Token und können ihn nicht verbrauchen.
 */
async function maintainOpenAI(cfg: Config, now = Date.now()) {
  if (!usesOpenAI(cfg)) return;
  const s = readState(cfg.dataDir);
  const fresh = s.maintainedAt && now - Date.parse(s.maintainedAt) < (s.maintainError ? 3600_000 : 86400_000);
  if (fresh && !s.renewLogin && existsSync(catalogFile(cfg.dataDir))) return;
  const plus = plusLoginExists(), key = process.env.OPENAI_API_KEY ?? "";
  if (!plus && !key) return;
  const mount = plus ? ["-e", "CODEX_HOME=/codex", "-v", `${CODEX_DIR}:/codex`] : ["-e", "CODEX_API_KEY"];
  const env = plus ? undefined : { CODEX_API_KEY: key };
  let error = "", renewed = false;
  try {
    if (plus) renewed = takeRenewed(cfg.dataDir); // Rest eines Versuchs, den ein Neustart unterbrach
    if (plus && !renewed && (s.renewLogin || loginStale(join(CODEX_DIR, "auth.json"), now))) {
      const home = renewHome(cfg.dataDir, CONTAINER_UID);
      const failed = await docker(["run", "--rm", "--entrypoint", "bash", "-e", "CODEX_HOME=/codex", "-v", `${home}:/codex`, cfg.image, "-c",
        `cd /tmp && codex exec --skip-git-repo-check -m ${pickLuna(cfg)} 'Antworte nur mit ok.' </dev/null >/dev/null 2>&1`], undefined, 5 * 60_000).then(() => "", (e) => String(e));
      renewed = takeRenewed(cfg.dataDir);
      if (!renewed) throw new Error(`Die Anmeldung ließ sich nicht erneuern. ${failed}`);
    }
    if (renewed) log("openai:login-refreshed", { by: "runner" });
    const out = await docker(["run", "--rm", "--entrypoint", "codex", ...mount, cfg.image, "debug", "models"], env, 2 * 60_000);
    const cat = JSON.parse(out);
    if (!Array.isArray(cat?.models) || !cat.models.length) throw new Error("Katalog ohne Modelle");
    mkdirSync(dirname(catalogFile(cfg.dataDir)), { recursive: true });
    writeFileSync(catalogFile(cfg.dataDir), out);
    log("openai:catalog", { models: cat.models.length, via: plus ? "plus" : "key" });
  } catch (e) { error = redact(String(e)).slice(0, 300); log("openai:maintain-error", { error }); }
  const { maintainError: _old, renewLogin: _r, ...rest } = readState(cfg.dataDir);
  if (renewed && rest.plusBlockedReason === "Anmeldung ungültig") { delete rest.plusBlockedUntil; delete rest.plusBlockedReason; }
  writeState(cfg.dataDir, { ...rest, maintainedAt: new Date(now).toISOString(), ...(error ? { maintainError: error } : {}) });
}
const pickLuna = (cfg: Config) => {
  const r = chooseAgent({ wanted: "openai:luna", fallback: "sonnet", plusLogin: true, keySet: false, keySpent: 0, state: {}, catalog: readCatalog(cfg.dataDir) });
  return r.agent === "codex" ? r.model : "gpt-6-luna";
};

async function tick(cfg: Config) {
  const a = automationOf(cfg);
  let containers = [...await listContainers(), ...await syncWorkers(cfg, log)];

  // Not-Aus aus der Konsole: laufende Agent-Läufe sofort abbrechen, nichts Neues starten
  if (a.paused) {
    for (const c of containers.filter((c) => c.running && !c.away && !c.lost)) {
      log("job:stopped", { repo: c.repo, issue: c.issue, reason: "Not-Aus" });
      await killJob(cfg, c);
      await finish(cfg, { ...c, running: false, exitCode: 137, finishedAt: new Date().toISOString() }, "Not-Aus in der Konsole.", true)
        .catch((e) => log("finish:error", { repo: c.repo, issue: c.issue, error: String(e) }));
    }
    containers = [...await listContainers(), ...workerJobs(cfg)];
  }

  // 1. Beendete Container auswerten, zu lange laufende stoppen und als Fehlschlag erfassen
  const evaluated = new Set<string>();
  for (const c of containers) {
    if (!c.running || c.lost) evaluated.add(c.name);
    try {
      if (c.lost) { await hostLost(cfg, c, c.lost); continue; }
      if (c.away) continue; // läuft vielleicht noch, siehe workers.ts
      if (!c.running) { await finish(cfg, c); continue; }
      const minutes = (Date.now() - Date.parse(c.startedAt)) / 60000;
      const waited = c.mode === "merge" ? minutes : waitedMinutes(jobDir(cfg, c.repo, c.issue));
      const over = overTime(minutes, waited, cfg.jobTimeoutMinutes, queuedMinutes(jobDir(cfg, c.repo, c.issue)));
      if (over) {
        log("job:timeout", { repo: c.repo, issue: c.issue, minutes: Math.round(minutes), checks: Math.round(waited) });
        evaluated.add(c.name);
        await killJob(cfg, c);
        await finish(cfg, { ...c, running: false, exitCode: 137, finishedAt: new Date().toISOString() }, over);
      }
    } catch (e) {
      log("finish:error", { repo: c.repo, issue: c.issue, error: String(e) });
    }
  }
  // Was auf einem Zuarbeiter noch nicht ausgewertet ist, gilt weiter als laufend, auch wenn der Rechner gerade weg ist
  const now = await listContainers(), onMaster = now.filter((c) => c.running);
  // Gerade erst zu Ende, also noch nicht ausgewertet: Der nächste Durchlauf holt das nach. Ohne diese Liste startete schon die nächste
  // Station, und mit dem Container ginge das Ergebnis verloren (Kosten, Prüfung des Baus, grüne Checks, Zähler für Neustarts).
  const pending = now.filter((c) => !c.running && !evaluated.has(c.name));
  containers = [...onMaster, ...pending, ...workerJobs(cfg)];
  const improving = await improveRunning(cfg);
  const suites = await syncSuites(cfg, a.paused).catch((e) => { log("suite:error", { error: String(e).slice(0, 300) }); return 0; });
  consoleState.suites = suites;
  if (APP) {
    await APP.refresh().catch((e) => log("github-app:refresh-error", { error: String(e).slice(0, 300) }));
    await renewTokens(APP, cfg.dataDir, [...containers.map((c) => c.name), ...(improving ? ["sf-improve"] : [])],
      (name, e) => log("github-app:token-error", { container: name, error: String(e).slice(0, 300) }));
    await pushTokens(cfg, containers, (name, e) => log("github-app:token-error", { container: name, error: String(e).slice(0, 300) }));
  }
  // Neue Version wartet: nichts Neues starten, damit scripts/auto-rollout.sh zum Zug kommt
  const draining = rolloutPending(cfg.dataDir), limits = readLimits(cfg.dataDir);
  // Wartungsstopp: nichts Neues starten, Laufendes wird fertig
  const maintenance = maintenanceOf(cfg.dataDir), hold = a.paused || draining || !!maintenance;
  const slots = { free: hold ? 0 : cfg.maxParallel - onMaster.length - suites - (improving ? 1 : 0), blocked: hold, maintenance: !!maintenance, codex: containers.filter((c) => c.agent === "codex").length };
  if (!maintenance) await maintainOpenAI(cfg).catch((e) => log("openai:maintain-error", { error: String(e).slice(0, 300) }));
  const night: Night = {
    a, running: containers.filter((c) => c.auto).length, blocked: a.paused ? "Not-Aus aktiv" : maintenance ? maintenanceText(maintenance) : draining ? ROLLOUT_TEXT : "", limits,
    usage: usageSince(readJobFile(join(cfg.dataDir, "metrics.jsonl"), 2_000_000) ?? "", new Date(Date.now() - 86400_000)),
  };

  // Vor den Projekten: Bei nur einem Platz käme die tägliche Auswertung sonst nie an die Reihe
  if (!improving && !a.paused && !limitFor(limits, pickAgent(cfg, "improve").model)
    && await maybeImprove(cfg, slots.free).catch((e) => { log("improve:error", { error: String(e) }); return false; })) slots.free--;

  for (const r of consoleState.issues.keys()) if (!cfg.repos.includes(r)) consoleState.issues.delete(r);
  for (const r of consoleState.plans.keys()) if (!cfg.repos.includes(r)) consoleState.plans.delete(r);
  for (const r of consoleState.nightlyIssues.keys()) if (!cfg.repos.includes(r)) consoleState.nightlyIssues.delete(r);
  for (const r of consoleState.openIssues.keys()) if (!cfg.repos.includes(r)) consoleState.openIssues.delete(r);
  for (const r of consoleState.dispatch.keys()) if (!cfg.repos.includes(r)) consoleState.dispatch.delete(r);
  // Ein fehlerhaftes Repo darf die anderen nicht blockieren. Projekte mit einer Fahne kommen zuerst an die freien Plätze.
  const flagged = (r: string) => (flagsOf(cfg.dataDir, r).length ? 0 : 1);
  for (const repo of [...cfg.repos].sort((x, y) => flagged(x) - flagged(y))) {
    try { await tickRepo(cfg, repo, containers, slots, night); }
    catch (e) { log("repo:error", { repo, error: String(e) }); }
  }

  if (!hold) cleanImages(docker, cfg.image, cfg.repos, log); // in the background

  consoleState.night = {
    runs: night.usage.runs, costUsd: night.usage.costUsd,
    running: night.running, blocked: night.blocked,
  };
  reportMaintenance(cfg.dataDir, maintenance, [
    ...containers.map((c) => `${c.repo.split("/")[1]} #${c.issue}${c.host ? ` auf ${c.host}` : ""}`),
    ...(suites ? ["volle Testreihe"] : []), ...(improving ? ["Auswertung von Data"] : []),
    ...(cleaningImages() ? ["Aufräumen alter Images"] : []),
  ]);
}

/** Fehler beenden den Start: Still mit dem persönlichen Login weiterzuarbeiten, würde die begrenzten Rechte aufheben. */
async function connectApp(cfg: Config) {
  if (!cfg.githubApp) return;
  const app = new AppAuth(cfg.githubApp);
  await app.refresh();
  APP = app;
  log("github-app:ready", { app: app.slug, repos: cfg.repos.filter((r) => app.covers(r)), serverLogin: cfg.repos.filter((r) => !app.covers(r)) });
}

async function main() {
  const once = process.argv.includes("--once");
  let cfg = loadConfig();
  if (!process.env.CLAUDE_CODE_OAUTH_TOKEN && !process.env.ANTHROPIC_API_KEY) {
    log("config:error", { error: "Weder CLAUDE_CODE_OAUTH_TOKEN noch ANTHROPIC_API_KEY gesetzt" });
    process.exit(1);
  }
  if (process.env.CLAUDE_CODE_OAUTH_TOKEN && process.env.ANTHROPIC_API_KEY) {
    log("config:warning", { warning: "Beide Login-Arten gesetzt. Es wird nur CLAUDE_CODE_OAUTH_TOKEN an die Jobs gegeben." });
  }
  // OpenAI-Einstellungen nur melden, nie abbrechen: Ungültiges fällt auf Claude bzw. Standardwerte zurück
  for (const w of configWarnings({ ...cfg.models, model: cfg.model }, cfg.openai)) log("config:warning", { warning: w });
  CONTAINER_UID = Number((await docker(["run", "--rm", "--entrypoint", "id", cfg.image, "-u"])).trim());
  FACTORY_LOGIN = (await gh(["api", "user", "--jq", ".login"])).trim();
  await connectApp(cfg);
  await initBoard(cfg);
  if (cfg.console?.password) {
    const { startConsole } = await import("./console.ts");
    startConsole();
  }
  log("runner:started", {
    login: FACTORY_LOGIN, allowedUsers: cfg.allowedUsers ?? [],
    preview: cfg.preview ? previewLink(cfg, 1).replace(/:4001$/, ":4001…") : "aus",
    console: cfg.console?.password ? `Port ${cfg.console.port ?? 8088}` : "aus", containerUid: CONTAINER_UID, repos: cfg.repos, maxParallel: cfg.maxParallel, model: cfg.model, models: cfg.models ?? {}, designPhase: cfg.designPhase !== false, designGate: cfg.designGate ?? "spec", workflow: cfg.workflow,
  });
  // Eigener Takt: Ein Durchlauf kann lange dauern, und ohne Lebenszeichen beenden sich Jobs auf Zuarbeitern
  if (!once) setInterval(() => { beat(cfg).catch((e) => log("worker:beat-error", { error: String(e).slice(0, 200) })); }, 60_000);
  while (true) {
    try {
      cfg = loadConfig();
      await tick(cfg);
      consoleState.lastError = "";
    } catch (e) {
      log("tick:error", { error: String(e) });
      consoleState.lastError = String(e);
    }
    consoleState.lastTickAt = new Date().toISOString();
    if (once) break;
    await Bun.sleep(cfg.pollSeconds * 1000);
  }
}

export { finish, tick }; // für Tests

if ((import.meta as any).main) main();
