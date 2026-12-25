// Claude-Terminal der Konsole: Claude Code in einem eigenen Container, im Browser bedient.
//
// Browser ── WebSocket ── Konsole ── docker exec ── bridge.py ── tmux-Sitzung ── Claude Code
//
// Ein Container für alle Projekte, je Projekt eine tmux-Sitzung. Sie läuft weiter, wenn der Tab zugeht oder der
// Factory-Dienst neu startet. Die Konsole kennt den Container nur über docker, er bekommt weder die Config noch den
// Docker-Socket. Er sieht einen schreibgeschützten Ordner mit dem Stand des Autopiloten und seinem Steuer-Token.

import { chmodSync, chownSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { containerUid, docker, gh, type Config } from "./main.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const NAME = "sf-terminal";
const NETWORK = "sf-terminal";
const COOKIE = "sf_terminal";
const LOGIN_HOURS = 12;

const log = (event: string, data: Record<string, unknown> = {}) => console.log(JSON.stringify({ t: new Date().toISOString(), event, ...data }));

// ---------- Anmeldung (zusätzlich zum Konsolen-Login) ----------

const logins = new Map<string, number>(); // Cookie-Wert → Ablauf
let failures = 0;
let lockedUntil = 0;

const equal = (a: string, b: string) => {
  const x = createHash("sha256").update(a).digest(), y = createHash("sha256").update(b).digest();
  return timingSafeEqual(x, y);
};

/** Liefert den Cookie-Wert oder den Grund der Ablehnung. Nach 5 Fehlversuchen eine Minute Pause. */
export function login(password: string, given: unknown, now = Date.now()): { cookie?: string; error?: string } {
  if (now < lockedUntil) return { error: "Zu viele Fehlversuche, bitte eine Minute warten" };
  if (typeof given !== "string" || !password || !equal(given, password)) {
    if (++failures >= 5) { failures = 0; lockedUntil = now + 60_000; }
    return { error: "Passwort falsch" };
  }
  failures = 0;
  for (const [k, until] of logins) if (until < now) logins.delete(k);
  const token = randomBytes(32).toString("hex");
  logins.set(token, now + LOGIN_HOURS * 3600_000);
  return { cookie: token };
}

const cookieOf = (req: Request) => (req.headers.get("cookie") ?? "").split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? "";
export const loggedIn = (req: Request, now = Date.now()) => (logins.get(cookieOf(req)) ?? 0) > now;
const setCookie = (value: string, maxAge: number) => `${COOKIE}=${value}; Path=/api/terminal; HttpOnly; SameSite=Strict; Max-Age=${maxAge}`;

/** Öffnet eine fremde Seite den WebSocket, stimmt ihr Origin nicht mit der Adresse der Konsole überein. */
export function sameOrigin(req: Request): boolean {
  try { return new URL(req.headers.get("origin") ?? "").host === req.headers.get("host"); } catch { return false; }
}

// ---------- Autopilot und Steuer-Token ----------

const base = (cfg: Config) => join(cfg.dataDir, "terminal");
const control = (cfg: Config) => join(base(cfg), "control");

/** Nur für den Container-Nutzer lesbar, schreiben kann allein der Dienst. */
function writeControl(cfg: Config, file: string, content: string) {
  mkdirSync(control(cfg), { recursive: true });
  const tmp = join(control(cfg), `.${file}.tmp`);
  writeFileSync(tmp, content, { mode: 0o640 });
  chmodSync(tmp, 0o640);
  chownSync(tmp, process.getuid?.() ?? 0, containerUid());
  renameSync(tmp, join(control(cfg), file));
}

export function autopilot(cfg: Config): boolean {
  try { return JSON.parse(readFileSync(join(control(cfg), "autopilot.json"), "utf8")).on === true; } catch { return false; }
}
export function setAutopilot(cfg: Config, on: boolean) {
  writeControl(cfg, "autopilot.json", JSON.stringify({ on }));
  log("terminal:autopilot", { on });
}

/** Token, mit dem der Befehl `factory` im Container Status liest und Einstellungen ändert. Leer, solange es das Terminal nicht gibt. */
export function controlToken(cfg: Config): string {
  try { return readFileSync(join(control(cfg), "token"), "utf8").trim(); } catch { return ""; }
}

// ---------- Container ----------

const files = (dir: string): string[] => readdirSync(dir).filter((f) => f !== "__pycache__").sort().flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? files(p) : [p];
});

/** Tag aus Inhalt und Basis-Image: Nach einem Update der Factory entsteht beim nächsten Öffnen ein neues Image. */
async function imageTag(cfg: Config): Promise<string> {
  const hash = createHash("sha256");
  for (const f of [...files(join(ROOT, "image/terminal")), ...files(join(ROOT, "local-skills"))]) hash.update(f.slice(ROOT.length)).update(readFileSync(f));
  hash.update((await docker(["image", "inspect", cfg.image, "--format", "{{.Id}}"])).trim());
  return `sf-terminal:${hash.digest("hex").slice(0, 16)}`;
}

type Found = { running: boolean; image: string } | null;
async function container(): Promise<Found> {
  try {
    const i = JSON.parse(await docker(["inspect", NAME]))[0];
    return { running: i.State.Running, image: i.Config.Labels["sf.image"] ?? "" };
  } catch { return null; }
}

/** Offene Sitzungen (tmux-Namen). Ohne Sitzung gibt es keinen tmux-Server, das ist kein Fehler. */
const sessions = async () => (await docker(["exec", NAME, "tmux", "list-sessions", "-F", "#{session_name}"]).catch(() => "")).split("\n").filter(Boolean);
export const sessionName = (repo: string) => repo.replace(/[^A-Za-z0-9_-]/g, "_");

let starting: Promise<void> | null = null;
/** Sorgt für einen laufenden Container. Mehrere Tabs teilen sich denselben Start. */
export const ensure = (cfg: Config, say: (text: string) => void = () => {}) =>
  (starting ??= start(cfg, say).finally(() => { starting = null; }));

async function start(cfg: Config, say: (text: string) => void) {
  const tag = await imageTag(cfg);
  const found = await container();
  // Ein Update beendet keine laufenden Gespräche: Der alte Container bleibt, bis keine Sitzung mehr offen ist
  if (found?.running && (found.image === tag || (await sessions()).length)) return;
  if (!(await docker(["image", "inspect", tag]).then(() => true).catch(() => false))) {
    say("Das Terminal wird eingerichtet, das dauert ein bis zwei Minuten …");
    log("terminal:building", { tag });
    await docker(["build", "-q", "-t", tag, "-f", join(ROOT, "image/terminal/Dockerfile"), "--build-arg", `FACTORY_BASE=${cfg.image}`, ROOT], undefined, 20 * 60_000);
  }
  const uid = containerUid();
  const work = join(base(cfg), "work");
  mkdirSync(work, { recursive: true });
  chownSync(work, uid, uid); chmodSync(work, 0o700);
  if (!controlToken(cfg)) writeControl(cfg, "token", randomBytes(32).toString("hex"));
  if (!existsSync(join(control(cfg), "autopilot.json"))) writeControl(cfg, "autopilot.json", JSON.stringify({ on: false }));

  await docker(["network", "inspect", NETWORK]).catch(() => docker(["network", "create", NETWORK]));
  await docker(["rm", "-f", NAME]).catch(() => {});
  const memory = cfg.console?.terminalMemory ?? "2g";
  const authVar = process.env.CLAUDE_CODE_OAUTH_TOKEN ? "CLAUDE_CODE_OAUTH_TOKEN" : "ANTHROPIC_API_KEY";
  await docker(["run", "-d", "--init", "--name", NAME, "--label", "sf.terminal=1", "--label", `sf.image=${tag}`,
    "--restart", "unless-stopped", "--network", NETWORK, "--add-host", "factory-host:host-gateway",
    "--memory", memory, "--memory-swap", memory, "--pids-limit", "2048", "--shm-size", "512m",
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "-e", "GH_TOKEN", "-e", authVar, "-e", `FACTORY_URL=http://factory-host:${cfg.console?.port ?? 8088}`,
    "-v", `${work}:/work`, "-v", `${control(cfg)}:/run/factory:ro`, tag], { GH_TOKEN: (await gh(["auth", "token"])).trim() });
  log("terminal:started", { tag });
}

// ---------- HTTP ----------

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
});

/** Alles unter /api/terminal außer dem WebSocket. Die Konsolen-Anmeldung hat der Aufrufer schon geprüft. */
export async function terminalApi(cfg: Config, req: Request, path: string): Promise<Response> {
  const password = cfg.console?.terminalPassword ?? "";
  if (req.method === "GET" && path === "/api/terminal") {
    if (!password) return json({ enabled: false });
    if (!loggedIn(req)) return json({ enabled: true, loggedIn: false });
    const c = await container();
    const open = new Set(c?.running ? await sessions() : []);
    return json({
      enabled: true, loggedIn: true, autopilot: autopilot(cfg), repos: cfg.repos,
      open: cfg.repos.filter((r) => open.has(sessionName(r))),
      outdated: !!c?.running && c.image !== await imageTag(cfg).catch(() => c.image),
    });
  }
  if (req.method !== "POST") return json({ errors: ["Nicht gefunden"] }, 404);
  if (req.headers.get("x-factory-console") !== "1") return json({ errors: ["Aufruf nicht erlaubt"] }, 403);
  if (!password) return json({ errors: ["Das Terminal ist nicht eingerichtet"] }, 404);
  let body: any = {};
  try { body = await req.json(); } catch {}
  if (path === "/api/terminal/login") {
    const r = login(password, body?.password);
    if (!r.cookie) { log("terminal:login-failed"); return json({ errors: [r.error] }, 401); }
    log("terminal:login");
    return json({ ok: true }, 200, { "Set-Cookie": setCookie(r.cookie, LOGIN_HOURS * 3600) });
  }
  if (!loggedIn(req)) return json({ errors: ["Terminal-Anmeldung erforderlich"] }, 401);
  if (path === "/api/terminal/logout") {
    logins.delete(cookieOf(req));
    for (const s of sockets) if (s.data.cookie === cookieOf(req)) s.close(1000, "Abgemeldet");
    return json({ ok: true }, 200, { "Set-Cookie": setCookie("", 0) });
  }
  if (path === "/api/terminal/autopilot") {
    if (typeof body?.on !== "boolean") return json({ errors: ["Autopilot: an oder aus"] }, 400);
    setAutopilot(cfg, body.on);
    return json({ ok: true, autopilot: body.on });
  }
  // Beendet den ganzen Container. Das nächste Öffnen startet ihn frisch, Gespräche und Dateien liegen in /work und bleiben.
  if (path === "/api/terminal/restart") {
    await docker(["rm", "-f", NAME]).catch(() => {});
    log("terminal:restart");
    return json({ ok: true });
  }
  return json({ errors: ["Nicht gefunden"] }, 404);
}

// ---------- WebSocket ----------

type SocketData = { cfg: Config; repo: string; cols: number; rows: number; cookie: string; proc?: any; closed?: boolean };
const sockets = new Set<any>();
const size = (v: unknown, min: number, max: number, fallback: number) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n > 0 ? Math.min(max, Math.max(min, n)) : fallback;
};

/** Paket für bridge.py */
export function frame(kind: 0 | 1, body: Buffer): Buffer {
  const head = Buffer.alloc(5);
  head.writeUInt8(kind, 0); head.writeUInt32BE(body.length, 1);
  return Buffer.concat([head, body]);
}
export function resizeFrame(cols: unknown, rows: unknown): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt16BE(size(cols, 20, 500, 80), 0); b.writeUInt16BE(size(rows, 5, 300, 24), 2);
  return frame(1, b);
}

/** Prüft die Anfrage und liefert die Daten für den WebSocket oder eine Ablehnung. Browser schicken hier kein Basic Auth, das Cookie gibt es aber nur nach beiden Anmeldungen. */
export function socketRequest(cfg: Config, req: Request): SocketData | Response {
  if (!cfg.console?.terminalPassword) return new Response("Das Terminal ist nicht eingerichtet", { status: 404 });
  if (!sameOrigin(req)) return new Response("Aufruf nicht erlaubt", { status: 403 });
  if (!loggedIn(req)) return new Response("Terminal-Anmeldung erforderlich", { status: 401 });
  const q = new URL(req.url).searchParams, repo = q.get("repo") ?? "";
  if (!cfg.repos.includes(repo)) return new Response("Unbekanntes Projekt", { status: 404 });
  return { cfg, repo, cols: size(q.get("cols"), 20, 500, 80), rows: size(q.get("rows"), 5, 300, 24), cookie: cookieOf(req) };
}

export const websocket = {
  maxPayloadLength: 4 * 1024 * 1024,
  async open(ws: any) {
    const d: SocketData = ws.data;
    sockets.add(ws);
    const say = (text: string) => { if (!d.closed) ws.send(Buffer.from(`\r\n${text}\r\n`)); };
    try { await ensure(d.cfg, say); } catch (e) {
      log("terminal:error", { error: String(e).slice(0, 500) });
      say(`Das Terminal startet nicht: ${String(e).slice(0, 300)}`);
      ws.close(1011, "Start fehlgeschlagen");
      return;
    }
    if (d.closed) return;
    const proc = d.proc = Bun.spawn(["docker", "exec", "-i", NAME, "python3", "-I", "/factory/terminal/bridge.py",
      sessionName(d.repo), d.repo, String(d.cols), String(d.rows)], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
    log("terminal:attached", { repo: d.repo });
    for await (const chunk of proc.stdout) {
      if (d.closed) break;
      // -1 heißt: Der Browser kommt nicht nach. Dann nicht weiterlesen, tmux bremst von selbst.
      if (ws.send(chunk) === -1) while (!d.closed && ws.getBufferedAmount() > 0) await Bun.sleep(20);
    }
    if (!d.closed) ws.close(1000, "Sitzung beendet");
  },
  message(ws: any, message: string | Buffer) {
    const d: SocketData = ws.data;
    let m: any;
    try { m = JSON.parse(String(message)); } catch { return; }
    if (m?.t === "size") { d.cols = size(m.cols, 20, 500, 80); d.rows = size(m.rows, 5, 300, 24); }
    if (!d.proc) return;
    if (m?.t === "size") d.proc.stdin.write(resizeFrame(m.cols, m.rows));
    else if (m?.t === "in" && typeof m.d === "string") d.proc.stdin.write(frame(0, Buffer.from(m.d, "utf8")));
    d.proc.stdin.flush();
  },
  close(ws: any) {
    const d: SocketData = ws.data;
    d.closed = true;
    sockets.delete(ws);
    // Ende von stdin trennt nur den tmux-Client, die Sitzung läuft weiter
    try { d.proc?.stdin.end(); } catch {}
  },
};

// ---------- Dateien für den Browser (xterm.js, MIT, unverändert aus npm) ----------

const VENDOR: Record<string, string> = {
  "xterm.js": "text/javascript", "xterm.css": "text/css", "addon-fit.js": "text/javascript", "addon-web-links.js": "text/javascript",
};
export function vendorFile(path: string): Response | null {
  const name = path.replace(/^\/vendor\//, ""), type = VENDOR[name];
  if (!type) return null;
  return new Response(readFileSync(join(ROOT, "runner/vendor", name)), {
    headers: { "Content-Type": `${type}; charset=utf-8`, "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" },
  });
}
