// Software Factory – Zuarbeiter
// Weitere Rechner, auf denen der Master Jobs startet, wenn seine eigenen Plätze voll sind (docs/zuarbeiter.md).
// Der Zuarbeiter braucht nur Docker und SSH. Der Master baut jede Verbindung selbst auf (docker -H ssh://…), schickt Auftrag und
// Zugänge in Docker-Volumes hin und holt die Ergebnisdateien in den gewohnten Job-Ordner zurück. Auswertung und Zahlen bleiben so beim Master.
//
// Ein Zuarbeiter darf jederzeit ausgehen. Damit derselbe Job nie doppelt läuft:
// - Nicht erreichbar heißt zuerst nur "weg": Der Job gilt als laufend.
// - Ohne Lebenszeichen des Masters beendet sich ein Job nach HEARTBEAT_MINUTES selbst (entrypoint.sh).
// - Erst nach LOST_MINUTES, also sicher danach, gilt er als verloren und startet woanders neu.
// - Kommt der Zuarbeiter zurück, räumt der Master dort alles weg, was er nicht mehr kennt.

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { jobDir, readJobBytes, readJobFile, run, scenarioDir, writeJobFile, type Config, type Container } from "./main.ts";
import { tasksPathFromStream } from "./progress.ts";

export type WorkerConfig = {
  name: string;
  /** Adresse für docker -H, im Betrieb ssh://nutzer@rechner */
  host: string;
  slots: number;
  /** Nur diese Repos dürfen auf den Zuarbeiter */
  repos: string[];
  /** Repos, deren Zugänge zu Testsystemen (repo-env) auf den Zuarbeiter dürfen. Sonst bleiben ihre Läufe mit solchen Zugängen beim Master */
  testAccess?: string[];
  /** false = abgemeldet: Laufendes endet, Neues kommt nicht dazu */
  enabled?: boolean;
};

export const HEARTBEAT_MINUTES = 10;
export const LOST_MINUTES = 15;
/** Geht die Uhr des Zuarbeiters stärker falsch, bekommt er nichts Neues: Zeitlimit und Kennzahlen wären falsch */
const MAX_SKEW_SECONDS = 120;
/** So lange wartet der Master nach einer misslungenen Übertragung des Job-Images */
const IMAGE_RETRY_MS = 10 * 60_000;
export const MASTER_NAME = "Master";
const LOCKS = "sf-locks:/run/factory";

/** Gültige Einträge aus der Config. Ungültiges fällt weg und wird gemeldet, der Master arbeitet weiter. */
export function workersOf(cfg: Config): { workers: WorkerConfig[]; warnings: string[] } {
  const workers: WorkerConfig[] = [], warnings: string[] = [];
  const list: any[] = Array.isArray(cfg.workers) ? cfg.workers : [];
  if (cfg.workers !== undefined && !Array.isArray(cfg.workers)) warnings.push("workers muss eine Liste sein");
  const strings = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === "string");
  for (const w of list) {
    const bad = typeof w?.name !== "string" || !/^[A-Za-z0-9][\w .-]{0,39}$/.test(w.name) || w.name === MASTER_NAME || workers.some((x) => x.name === w.name) ? "name fehlt, ist ungültig oder doppelt"
      : typeof w.host !== "string" || !/^(ssh|unix):\/\/[\w.@:/-]+$/.test(w.host) ? "host muss die Form ssh://nutzer@rechner haben"
      : !Number.isInteger(w.slots) || w.slots < 0 || w.slots > 8 ? "slots: ganze Zahl von 0 bis 8"
      : !strings(w.repos) || (w.testAccess !== undefined && !strings(w.testAccess)) ? "repos und testAccess müssen Listen sein" : "";
    if (bad) warnings.push(`Zuarbeiter ${String(w?.name ?? "?").slice(0, 40)}: ${bad}`);
    else workers.push(w);
  }
  return { workers, warnings };
}
export const workerOf = (cfg: Config, name: string) => workersOf(cfg).workers.find((w) => w.name === name);

// ---------- Was der Master über seine Jobs dort weiß (übersteht einen Neustart) ----------

/** jobs = Läufe, die der Master dort gestartet und noch nicht ausgewertet hat. homes = Aufgaben, deren Arbeitsordner zuletzt dort lag */
type Ledger = Record<string, { jobs: Record<string, Container>; homes: Record<string, true> }>;
const ledgerFile = (cfg: Config) => join(cfg.dataDir, "workers.json");

function readLedger(cfg: Config): Ledger {
  // Eine fehlende Datei ist normal. Eine kaputte nicht: Ohne sie würden laufende Jobs als fremd weggeräumt
  return existsSync(ledgerFile(cfg)) ? JSON.parse(readFileSync(ledgerFile(cfg), "utf8")) : {};
}
function change(cfg: Config, name: string, edit: (w: Ledger[string]) => void) {
  const l = readLedger(cfg);
  edit(l[name] ??= { jobs: {}, homes: {} });
  writeFileSync(ledgerFile(cfg) + ".tmp", JSON.stringify(l));
  renameSync(ledgerFile(cfg) + ".tmp", ledgerFile(cfg));
}
/** Alle Läufe auf Zuarbeitern, auch solche, deren Rechner gerade weg ist */
export const workerJobs = (cfg: Config): Container[] => Object.values(readLedger(cfg)).flatMap((w) => Object.values(w.jobs));
/** Zuarbeiter, auf dem der Arbeitsordner dieser Aufgabe liegt. "" = Master */
export const homeOf = (cfg: Config, container: string) => Object.entries(readLedger(cfg)).find(([, w]) => w.homes[container])?.[0] ?? "";
/** Arbeitsordner auf Zuarbeitern aufgeben. Die Volumes räumt der nächste Kontakt weg. */
export function forgetHome(cfg: Config, container: string) {
  for (const [name, w] of Object.entries(readLedger(cfg))) if (w.homes[container]) change(cfg, name, (x) => { delete x.homes[container]; });
}

// ---------- Erreichbarkeit ----------

type Link = { ok: boolean; /** letzter Kontakt, sonst Start des Runners (performance.now: springt nicht mit der Uhr) */ since: number; error: string;
  problem: string; images: Set<string>; cpus: number; memoryGb: number; loading?: Promise<void>; imageError: string; imageRetryAt: number; tokens: Map<string, number> };
const links = new Map<string, Link>();
export const resetWorkers = () => links.clear(); // für Tests
let clock = () => performance.now();
export const setWorkerClock = (f: () => number) => { clock = f; }; // für Tests
function linkOf(w: WorkerConfig): Link {
  let l = links.get(w.name);
  if (!l) links.set(w.name, l = { ok: false, since: clock(), error: "", problem: "", images: new Set(), cpus: 0, memoryGb: 0, imageError: "", imageRetryAt: 0, tokens: new Map() });
  return l;
}

/** timeout beendet die ganze Prozessgruppe: Ein hängendes SSH darf den Runner nicht aufhalten */
const limited = (seconds: number, cmd: string[]) => ["timeout", "-k", "5", String(seconds), ...cmd];
export const workerDocker = (w: WorkerConfig, args: string[], env?: Record<string, string>, seconds = 60) =>
  run(limited(seconds, ["docker", "-H", w.host, ...args]), { env, timeoutMs: (seconds + 10) * 1000 });
/** Pipeline mit Docker auf dem Zuarbeiter. $1 = Adresse, danach args */
const pipe = (w: WorkerConfig, script: string, args: string[], seconds: number) =>
  run(limited(seconds, ["bash", "-c", `set -euo pipefail; H=$1; shift; ${script}`, "worker", w.host, ...args]), { timeoutMs: (seconds + 10) * 1000 });

const short = (e: unknown) => (String(e).match(/stderr=(.+)/s)?.[1] ?? String(e)).replace(/^Error: /, "").replace(/\s+/g, " ").slice(0, 200);
const volume = (container: string, target: string) => `${container}-${target.replace(/^\/+/, "").replace(/[^a-zA-Z0-9]+/g, "-")}`;

/** Aus docker inspect, für Master und Zuarbeiter gleich */
export function containerOf(info: any): Container {
  const l = info.Config.Labels;
  return {
    name: String(info.Name ?? "").replace(/^\//, ""), repo: l["sf.repo"], issue: Number(l["sf.issue"]),
    phase: (l["sf.phase"] ?? "build") as Container["phase"], mode: l["sf.mode"] ?? "new", model: l["sf.model"], auto: l["sf.auto"] === "1",
    agent: l["sf.agent"] ?? "claude", auth: l["sf.auth"] ?? "claude", ...(l["sf.fallback"] ? { fallback: l["sf.fallback"] } : {}),
    finishedAt: info.State.FinishedAt, running: info.State.Running, startedAt: info.State.StartedAt, exitCode: info.State.ExitCode,
    ...(info.State.OOMKilled ? { oom: true } : {}),
  };
}

/** Ein Kontakt: Zustand holen, Fremdes wegräumen, Ergebnisse laufender Jobs abholen. Wirft nie. */
async function contact(cfg: Config, w: WorkerConfig, log: Log) {
  const link = linkOf(w);
  try {
    // Antwortet niemand, beendet timeout den Aufruf ohne Fehlertext, höchstens die halbe JSON-Ausgabe steht da
    const info = JSON.parse(await workerDocker(w, ["info", "--format", "{{json .}}"], undefined, 15).catch((e) => { throw /^Error: timeout -k 5: (\{|$)/.test(String(e)) ? new Error("keine Antwort innerhalb von 15 Sekunden") : e; }));
    if (!info.ServerVersion) throw new Error(info.ServerErrors?.[0] ?? "Docker antwortet nicht");
    const names = (await workerDocker(w, ["ps", "-a", "--filter", "label=software-factory=1", "--format", "{{.Names}}"])).split("\n").filter(Boolean);
    const found: Container[] = names.length ? JSON.parse(await workerDocker(w, ["inspect", ...names])).map(containerOf) : [];
    link.images = new Set((await workerDocker(w, ["images", "--format", "{{.Repository}}:{{.Tag}}"])).split("\n").filter(Boolean));
    const skew = Math.round((Date.parse(info.SystemTime) - Date.now()) / 1000);
    link.problem = Math.abs(skew) > MAX_SKEW_SECONDS ? `Uhr geht ${Math.abs(skew)} Sekunden ${skew > 0 ? "vor" : "nach"}` : "";
    link.cpus = Number(info.NCPU) || 0; link.memoryGb = Math.round((Number(info.MemTotal) || 0) / 1024 ** 3);
    if (!link.ok) log("worker:online", { worker: w.name });
    link.ok = true; link.error = ""; link.since = clock();

    const known = readLedger(cfg)[w.name]?.jobs ?? {};
    for (const c of found.filter((c) => !known[c.name])) {
      log("worker:orphan", { worker: w.name, container: c.name });
      await workerDocker(w, ["rm", "-f", c.name]);
    }
    change(cfg, w.name, (x) => {
      for (const [name, job] of Object.entries(x.jobs)) {
        const c = found.find((f) => f.name === name);
        x.jobs[name] = c ? { ...c, host: w.name } : { ...job, lost: "Der Container ist auf dem Zuarbeiter nicht mehr vorhanden." };
      }
    });
    await cleanVolumes(cfg, w);
    for (const c of found.filter((c) => known[c.name] && c.running)) await collect(cfg, w, c, false).catch((e) => log("worker:collect-error", { worker: w.name, container: c.name, error: short(e) }));
  } catch (e) {
    if (link.ok || !link.error) log("worker:offline", { worker: w.name, error: short(e) });
    link.ok = false; link.error = short(e);
    const gone = clock() - link.since > LOST_MINUTES * 60_000;
    change(cfg, w.name, (x) => {
      for (const job of Object.values(x.jobs)) {
        job.away = true;
        if (gone) job.lost = `Der Zuarbeiter ist seit über ${LOST_MINUTES} Minuten nicht erreichbar.`;
      }
    });
  }
}
export type Log = (event: string, data?: Record<string, unknown>) => void;

async function cleanVolumes(cfg: Config, w: WorkerConfig) {
  const mine = readLedger(cfg)[w.name] ?? { jobs: {}, homes: {} };
  const all = (await workerDocker(w, ["volume", "ls", "-q", "--filter", "label=sf.volume=1"])).split("\n").filter(Boolean);
  const old = all.filter((v) => !Object.keys(mine.jobs).some((n) => v.startsWith(`${n}-`)) && !Object.keys(mine.homes).some((n) => v === volume(n, "/work")));
  if (old.length) await workerDocker(w, ["volume", "rm", "-f", ...old]);
}

/** In jedem Durchlauf: alle Zuarbeiter gleichzeitig ansprechen. Liefert ihre Läufe. */
export async function syncWorkers(cfg: Config, log: Log): Promise<Container[]> {
  const { workers, warnings } = workersOf(cfg);
  for (const warning of warnings) log("config:warning", { warning });
  await Promise.all(workers.map((w) => contact(cfg, w, log)));
  // Aus der Config gestrichen: Niemand erreicht ihn mehr. Seine Jobs verlieren das Lebenszeichen und enden selbst, hier gilt dieselbe Frist
  for (const [name, x] of Object.entries(readLedger(cfg))) {
    if (workers.some((w) => w.name === name) || !Object.keys(x.jobs).length) continue;
    const link = linkOf({ name } as WorkerConfig);
    change(cfg, name, (y) => { for (const job of Object.values(y.jobs)) { job.away = true; if (clock() - link.since > LOST_MINUTES * 60_000) job.lost = "Der Zuarbeiter steht nicht mehr in der Konfiguration."; } });
  }
  return workerJobs(cfg);
}

/** Lebenszeichen für laufende Jobs. Läuft unabhängig vom Durchlauf, der beim Bau eines Images lange dauern kann. */
export async function beat(cfg: Config) {
  await Promise.all(workerJobs(cfg).filter((c) => c.running && !c.lost).map(async (c) => {
    const w = workerOf(cfg, c.host!);
    if (!w) return;
    await workerDocker(w, ["exec", c.name, "touch", "/work/heartbeat"], undefined, 30).then(() => { linkOf(w).since = clock(); }).catch(() => {});
  }));
}

// ---------- Job-Image ----------

/** Name des Images auf dem Zuarbeiter. Das gemeinsame Image heißt überall :latest, dort steht deshalb sein Stand im Namen. */
async function imageName(cfg: Config, image: string): Promise<string> {
  if (image !== cfg.image) return image; // Repo-Images tragen den Stand schon im Tag
  return `sf-job-base:${(await run(["docker", "image", "inspect", image, "--format", "{{.Id}}"])).trim().replace("sha256:", "").slice(0, 12)}`;
}

/** Passt das Image auf dem Zuarbeiter zum Master? Sonst im Hintergrund übertragen, der Job läuft solange anderswo oder wartet. */
async function imageReady(cfg: Config, w: WorkerConfig, image: string, log: Log): Promise<string | null> {
  const link = linkOf(w);
  if (link.loading) return null;
  const name = await imageName(cfg, image);
  if (link.images.has(name)) return name;
  if (clock() < link.imageRetryAt) return null;
  link.imageError = "";
  log("worker:image-loading", { worker: w.name, image: name });
  link.loading = (async () => {
    await pipe(w, 'docker save "$1" | docker -H "$H" load >/dev/null; [ "$1" = "$2" ] || docker -H "$H" tag "$1" "$2"', [image, name], 45 * 60);
    if (await imageName(cfg, image) !== name) throw new Error("Das Job-Image wurde während der Übertragung neu gebaut");
    link.images.add(name);
    log("worker:image-ready", { worker: w.name, image: name });
    // Abgelöste Stände desselben Images. Was ein Container noch nutzt, behält Docker
    const repo = name.slice(0, name.lastIndexOf(":") + 1);
    for (const old of [...link.images].filter((i) => i.startsWith(repo) && i !== name)) await workerDocker(w, ["rmi", old]).catch(() => {});
    await workerDocker(w, ["image", "prune", "-f", "--filter", "label=sf.image=job"]).catch(() => {});
  })().catch((e) => { link.imageError = short(e); link.imageRetryAt = clock() + IMAGE_RETRY_MS; log("worker:image-error", { worker: w.name, image: name, error: short(e) }); })
    .finally(() => { link.loading = undefined; });
  return null;
}
export const imageTransfers = () => Promise.all([...links.values()].map((l) => l.loading)); // für Tests

// ---------- Platz suchen ----------

const has = (list: string[] | undefined, repo: string) => (list ?? []).some((r) => r.toLowerCase() === repo.toLowerCase());
export const workerReady = (w: WorkerConfig) => { const l = linkOf(w); return w.enabled !== false && l.ok && !l.problem; };
export const freeOn = (cfg: Config, w: WorkerConfig) => workerReady(w) ? w.slots - workerJobs(cfg).filter((c) => c.host === w.name).length : 0;

export type Place = { worker?: WorkerConfig; image?: string };
/**
 * Wo läuft der nächste Job? Zuerst auf dem Master, bei vollen Plätzen auf einem Zuarbeiter. null = warten.
 * continues = der Lauf macht in seinem Arbeitsordner weiter, dort kann nicht Gepushtes liegen: Er bleibt auf demselben Rechner.
 * Ist dieser Zuarbeiter aus, geht es woanders mit dem gepushten Stand weiter. avoid = Zuarbeiter, der diesen Lauf gerade verloren hat.
 */
export async function findPlace(cfg: Config, job: { container: string; repo: string; allowed: boolean; testAccess: boolean; continues: boolean; avoid?: string },
  masterFree: number, image: () => Promise<string>, log: Log): Promise<Place | null> {
  let usable = workersOf(cfg).workers.filter((w) => w.name !== job.avoid && job.allowed && has(w.repos, job.repo) && (!job.testAccess || has(w.testAccess, job.repo)));
  if (job.continues && !job.avoid) {
    const home = homeOf(cfg, job.container);
    if (!home) return masterFree > 0 ? {} : null;
    const w = usable.find((x) => x.name === home && workerReady(x));
    if (w) { usable = [w]; masterFree = 0; }
  }
  if (masterFree > 0) return {};
  for (const w of usable) {
    if (freeOn(cfg, w) <= 0 || linkOf(w).loading || clock() < linkOf(w).imageRetryAt) continue;
    const name = await imageReady(cfg, w, await image(), log);
    if (name) return { worker: w, image: name };
  }
  return null;
}

// ---------- Hinschicken, abholen, wegräumen ----------

/**
 * Startet einen Job mit denselben docker-run-Argumenten wie auf dem Master. Aus eingebundenen Ordnern werden Volumes, ihr Inhalt geht
 * vorher als tar hinüber. Werte aus env und --env-file liest der Docker-Client auf dem Master, sie liegen dort nur im Container.
 * keep = Arbeitsordner vom vorigen Lauf behalten; stale = Dateien darin, die nicht von ihm übrig bleiben dürfen.
 */
export async function runOnWorker(cfg: Config, w: WorkerConfig, job: Container, args: string[], env: Record<string, string>, image: string, opts: { keep: boolean; stale: string[] }) {
  const binds: { from: string; to: string; volume: string }[] = [];
  const mapped = args.map((a, i) => {
    const m = args[i - 1] === "-v" ? a.match(/^(\/[^:]*):([^:]+)(:ro)?$/) : null;
    if (!m) return a;
    binds.push({ from: m[1], to: m[2], volume: volume(job.name, m[2]) });
    return `${volume(job.name, m[2])}:${m[2]}${m[3] ?? ""}`;
  });
  const keep = opts.keep && homeOf(cfg, job.name) === w.name;
  // Zuerst merken: Bricht die Verbindung mitten im Start ab, läuft dort vielleicht schon etwas
  for (const other of Object.keys(readLedger(cfg))) if (other !== w.name) change(cfg, other, (x) => { delete x.homes[job.name]; });
  change(cfg, w.name, (x) => { x.jobs[job.name] = { ...job, host: w.name }; x.homes[job.name] = true; });
  linkOf(w).tokens.delete(job.name);

  await workerDocker(w, ["rm", "-f", job.name]).catch(() => {});
  const old = binds.map((b) => b.volume).filter((v) => !keep || v !== volume(job.name, "/work"));
  await workerDocker(w, ["volume", "rm", "-f", ...old]);
  const mounts = binds.flatMap((b) => ["--mount", `type=volume,src=${b.volume},dst=${b.to},volume-label=sf.volume=1`]);
  const unpack = `set -e; touch /run/factory/checks.lock; chmod 644 /run/factory/checks.lock; cd /work; rm -f -- ${opts.stale.join(" ")}; tar -xpf - -C /; touch /work/heartbeat; chown --reference=/work /work/heartbeat`;
  // $1 = Zwischenordner (nur für root lesbar), $2 = Image, $3 = Anzahl der Mount-Argumente, dann die Mounts und Paare aus Quelle und Ziel
  await pipe(w, `D=$(mktemp -d "$1/senden-XXXXXX"); trap 'rm -rf "$D"' EXIT; IMG=$2; N=$3; shift 3; M=("\${@:1:N}"); shift "$N"
    while [ $# -gt 0 ]; do mkdir -p "$D$2"; tar -C "$1" --exclude=./repo -cf - . | tar -xpf - -C "$D$2"; shift 2; done
    chmod 755 "$D"; tar -C "$D" -cf - . | docker -H "$H" run --rm -i -u 0 --network none "\${M[@]}" -v ${LOCKS} --entrypoint bash "$IMG" -c ${quote(unpack)}`,
    [privateDir(cfg), image, String(mounts.length), ...mounts, ...binds.flatMap((b) => [b.from, b.to])], 10 * 60);
  await workerDocker(w, [...mapped.slice(0, 1), "--init", "-e", `FACTORY_HEARTBEAT_MINUTES=${HEARTBEAT_MINUTES}`, ...mapped.slice(1), image], env, 120);
}
const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
/** Testsperre des Zuarbeiters: eine Datei für alle Jobs dort */
export const workerLock = ["-v", `${LOCKS}:ro`];

function privateDir(cfg: Config) {
  const dir = join(cfg.dataDir, "transfer");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** Dateien, die der Master während des Laufs braucht. Fehlt eine dort, fehlt sie danach auch hier. */
const LIVE = ["status.json", "waiting.json", "queue.json", "built.json", "verify.json", "claude.jsonl"];
const FINAL = [...LIVE, "claude.err"];
const MAX_FILE = 200_000_000;

/**
 * Holt Ergebnisse in den Job-Ordner des Masters. Der Inhalt stammt aus dem Container: Er landet zuerst in einem leeren Ordner,
 * übernommen werden nur normale Dateien mit festem Namen, nie Links.
 */
export async function collect(cfg: Config, w: WorkerConfig, c: Container, final: boolean) {
  const dir = jobDir(cfg, c.repo, c.issue), files = (final ? FINAL : LIVE).map((f) => `work/${f}`);
  const tasks = c.phase === "build" ? tasksPathFromStream(readJobFile(join(dir, "claude.jsonl"), 5_000_000) ?? "") : null;
  const folders: [string, string][] = final ? [["work/screenshots/upload", join(dir, "screenshots", "upload")],
    ...(c.phase === "check" ? [["scenarios", scenarioDir(cfg, c.repo, c.issue)] as [string, string]] : [])] : [];
  const pack = 'cd /; A=(work/heartbeat); for f in "$@"; do if [ -e "$f" ] || [ -L "$f" ]; then A+=("$f"); fi; done; touch work/heartbeat 2>/dev/null; tar -cf - "${A[@]}" 2>/dev/null || [ $? = 1 ]';
  const want = [...files, ...(tasks ? [`work/repo/${tasks}`] : []), ...folders.map(([f]) => f)];
  const box = final
    ? ["run", "--rm", "-u", "0", "--network", "none", "-v", `${volume(c.name, "/work")}:/work`, ...(c.phase === "check" ? ["-v", `${volume(c.name, "/scenarios")}:/scenarios:ro`] : []), "--entrypoint", "bash", await imageOf(w, c)]
    : ["exec", c.name, "bash"];
  const tmp = mkdtempSync(join(privateDir(cfg), "holen-"));
  try {
    await pipe(w, 'T=$1; shift; docker -H "$H" "$@" | tar -xf - -C "$T" --no-same-owner --no-same-permissions', [tmp, ...box, "-c", pack, "pack", ...want], final ? 10 * 60 : 120);
    const take = (from: string, to: string) => {
      const data = readJobBytes(from, MAX_FILE);
      if (!data) { rmSync(to, { recursive: true, force: true }); return; }
      mkdirSync(dirname(to), { recursive: true });
      writeJobFile(to, data);
    };
    for (const f of files) take(join(tmp, f), join(dir, f.slice("work/".length)));
    if (tasks) take(join(tmp, "work/repo", tasks), join(dir, "repo", tasks));
    for (const [f, to] of folders) {
      let names: string[] = [];
      try { names = statSync(join(tmp, f)).isDirectory() ? readdirSync(join(tmp, f)).slice(0, 100) : []; } catch {}
      for (const n of names) if (readJobBytes(join(tmp, f, n), 1)) take(join(tmp, f, n), join(to, n));
    }
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
const imageOf = async (w: WorkerConfig, c: Container) => (await workerDocker(w, ["inspect", c.name, "--format", "{{.Config.Image}}"])).trim();

/** Endgültig abholen, bevor finish() auswertet */
export async function collectFinal(cfg: Config, c: Container) {
  const w = workerOf(cfg, c.host!);
  if (!w) throw new Error(`Zuarbeiter ${c.host} steht nicht mehr in der Konfiguration`);
  await collect(cfg, w, c, true);
}

/** Lauf abschließen: nicht mehr verfolgen, Container und Zugänge dort löschen. Ist der Rechner weg, räumt der nächste Kontakt auf. */
export async function dropJob(cfg: Config, c: Container, keepHome = true) {
  change(cfg, c.host!, (x) => { delete x.jobs[c.name]; if (!keepHome) delete x.homes[c.name]; });
  const w = workerOf(cfg, c.host!);
  if (!w || !linkOf(w).ok) return;
  await workerDocker(w, ["rm", "-f", c.name]).then(() => cleanVolumes(cfg, w)).catch(() => {});
}

export async function killOnWorker(cfg: Config, c: Container) {
  const w = workerOf(cfg, c.host!);
  if (w) await workerDocker(w, ["kill", c.name]);
}

/** Erneuerte GitHub-Tokens laufender Jobs nachreichen (tokens/<container>/token, siehe ghapp.ts) */
export async function pushTokens(cfg: Config, jobs: Container[], onError: (name: string, e: unknown) => void) {
  for (const c of jobs.filter((c) => c.host && c.running && !c.away && !c.lost)) {
    const w = workerOf(cfg, c.host!), file = join(cfg.dataDir, "tokens", c.name, "token");
    if (!w || !existsSync(file)) continue;
    const at = statSync(file).mtimeMs, sent = linkOf(w).tokens;
    if (sent.get(c.name) === at) continue;
    try {
      await pipe(w, 'docker -H "$H" run --rm -i -u 0 --network none -v "$2:/run/gh" --entrypoint bash "$3" -c \'set -e; umask 077; cat > /run/gh/neu; chown --reference=/run/gh /run/gh/neu; chmod 400 /run/gh/neu; mv /run/gh/neu /run/gh/token\' < "$1"',
        [file, volume(c.name, "/run/gh"), await imageOf(w, c)], 120);
      sent.set(c.name, at);
    } catch (e) { onError(c.name, e); }
  }
}

// ---------- Anzeige ----------

export type HostView = { name: string; worker: boolean; enabled: boolean; state: "ready" | "draining" | "off" | "away" | "busy"; text: string; used: number; slots: number;
  cpus: number; memoryGb: number; runs: number; hours: number; lost: number };

/** Master und Zuarbeiter für die Konsole: Zustand, Plätze und was sie in 7 Tagen geleistet haben */
export function hostsView(cfg: Config, masterUsed: number, metrics: string, now = Date.now()): HostView[] {
  const sums = new Map<string, { runs: number; seconds: number; lost: number }>();
  for (const line of metrics.split("\n")) {
    let r: any;
    try { r = JSON.parse(line); } catch { continue; }
    if (!r || r.phase === "done" || !(Date.parse(r.t) >= now - 7 * 86400_000)) continue;
    const s = sums.get(r.host ?? MASTER_NAME) ?? { runs: 0, seconds: 0, lost: 0 };
    s.runs++; s.seconds += Number(r.seconds) || 0; if (r.status === "host-lost") s.lost++;
    sums.set(r.host ?? MASTER_NAME, s);
  }
  const done = (name: string) => { const s = sums.get(name) ?? { runs: 0, seconds: 0, lost: 0 }; return { runs: s.runs, hours: Math.round(s.seconds / 360) / 10, lost: s.lost }; };
  const jobs = workerJobs(cfg);
  return [
    { name: MASTER_NAME, worker: false, enabled: true, state: "ready", text: "bereit", used: masterUsed, slots: cfg.maxParallel, cpus: 0, memoryGb: 0, ...done(MASTER_NAME) },
    ...workersOf(cfg).workers.map((w): HostView => {
      const l = linkOf(w), used = jobs.filter((c) => c.host === w.name).length, enabled = w.enabled !== false;
      const [state, text]: [HostView["state"], string] =
        !l.ok ? used ? ["away", `nicht erreichbar, ${used === 1 ? "ein Lauf startet" : `${used} Läufe starten`} sonst nach ${LOST_MINUTES} Minuten woanders neu`] : ["off", "aus oder nicht erreichbar"]
        : !enabled ? used ? ["draining", "läuft aus, noch nicht ausschalten"] : ["off", "abgemeldet, kann ausgeschaltet werden"]
        : l.problem ? ["busy", l.problem] : l.loading ? ["busy", "bekommt das aktuelle Job-Image"] : l.imageError ? ["busy", `Job-Image nicht übertragen: ${l.imageError}`] : ["ready", "bereit"];
      return { name: w.name, worker: true, enabled, state, text, used, slots: w.slots, cpus: l.cpus, memoryGb: l.memoryGb, ...done(w.name) };
    }),
  ];
}
