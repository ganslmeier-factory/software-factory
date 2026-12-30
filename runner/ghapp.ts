// Software Factory – Anmeldung als GitHub App
// Ohne `githubApp` in der Config arbeitet die Factory wie bisher mit dem gh-Login des Servers. Mit App gilt für alle Repos
// des Kontos, in dem die App installiert ist:
//   - Runner und Stationen handeln als App, der Mensch und sein Projektleiter unter dem eigenen Login. So ist erkennbar,
//     wer etwas geschrieben hat, und keine Station kann sich selbst etwas freigeben.
//   - Jede Station bekommt einen eigenen Token: nur ihr Repo, nur ihre Rechte, höchstens eine Stunde gültig. Der private
//     Schlüssel bleibt auf dem Server. Läuft ein Job länger, legt der Runner einen neuen Token in den Ordner, den das
//     Job-Image nur lesen kann (image/bin/gh liest ihn bei jedem Aufruf).
// Das Board und Repos außerhalb der Installation laufen weiter über den gh-Login des Servers.

import { createSign } from "node:crypto";
import { chmodSync, chownSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type GithubApp = { clientId: string; keyFile: string };
export type TokenRole = "runner" | "spec" | "check" | "design" | "build" | "accept" | "preview" | "improve" | "inbox" | "handbook";
type Permissions = Record<string, "read" | "write">;

/** Rechte je Station. Prüfung und Abnahme können nichts pushen und nichts mergen. Workflows darf niemand ändern. */
export const PERMISSIONS: Record<TokenRole, Permissions> = {
  runner: { contents: "write", issues: "write", pull_requests: "write", deployments: "read", checks: "read", statuses: "read" },
  spec: { contents: "write", issues: "write", pull_requests: "write" },
  check: { contents: "read", issues: "write", pull_requests: "read" },
  design: { contents: "write", issues: "write", pull_requests: "read" },
  build: { contents: "write", issues: "write", pull_requests: "write", checks: "read", statuses: "read" },
  accept: { contents: "read", issues: "write", pull_requests: "write", checks: "read", statuses: "read" },
  preview: { contents: "read" },
  improve: { contents: "write", pull_requests: "write" },
  // Nur für den Runner: holt das Firmenhandbuch. Geht nie in einen Container.
  handbook: { contents: "read" },
  // Nur für den Runner: Datas Anfragen im internen Repo. Geht nie in einen Container.
  inbox: { contents: "read", issues: "write" },
};

const API = "https://api.github.com";
/** Neuer Token für laufende Jobs nach dieser Zeit. Gültig ist er eine Stunde. */
const RENEW_MS = 25 * 60_000;
const b64 = (s: string) => Buffer.from(s).toString("base64url");

/** Kurzlebiger Ausweis der App, mit dem sie Tokens anfordert */
export function appJwt(app: GithubApp, now = Date.now()): string {
  const t = Math.floor(now / 1000);
  const body = `${b64(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64(JSON.stringify({ iat: t - 60, exp: t + 540, iss: app.clientId }))}`;
  return `${body}.${createSign("RSA-SHA256").update(body).sign(readFileSync(app.keyFile, "utf8"), "base64url")}`;
}

/** gh nennt eine App je nach Befehl `name`, `app/name` oder `name[bot]` */
export const plainLogin = (login: string) => login.replace(/^app\//, "").replace(/\[bot\]$/, "");

/** Zu welchem Repo gehört ein gh-Aufruf? Board, GraphQL und Fragen zum Login gehören zu keinem. */
export function repoOfArgs(args: string[]): string | null {
  if (["project", "auth"].includes(args[0])) return null;
  const flag = args.findIndex((a) => a === "-R" || a === "--repo");
  if (flag >= 0) return args[flag + 1] ?? null;
  const api = args[0] === "api" ? args.slice(1).map((a) => a.match(/^\/?repos\/([^/]+\/[^/?]+)/)?.[1]).find(Boolean) : null;
  return api ?? null;
}

export class AppAuth {
  slug = "";
  private botId = 0;
  private installations = new Map<string, number>();
  private listedAt = 0;
  private cache = new Map<string, { token: string; at: number }>();
  readonly app: GithubApp;
  private readonly http: typeof fetch;
  constructor(app: GithubApp, http: typeof fetch = fetch) { this.app = app; this.http = http; }

  private async call(path: string, init: { method?: string; body?: string; token?: string } = {}): Promise<any> {
    const res = await this.http(API + path, {
      method: init.method ?? "GET", body: init.body, signal: AbortSignal.timeout(30_000),
      headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "software-factory",
        Authorization: `Bearer ${init.token ?? appJwt(this.app)}` },
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`GitHub App ${path}: HTTP ${res.status} ${data?.message ?? ""}`.trim());
    return data;
  }

  /** Name der App und ihre Installationen. Wird stündlich aufgefrischt, damit ein umgezogenes Repo ohne Neustart erkannt wird. */
  async refresh(now = Date.now()) {
    if (now - this.listedAt < 3600_000) return;
    this.slug ||= (await this.call("/app")).slug;
    const list: any[] = await this.call("/app/installations?per_page=100");
    this.installations = new Map(list.filter((i) => !i.suspended_at).map((i) => [String(i.account?.login).toLowerCase(), i.id]));
    this.listedAt = now;
  }

  /** Arbeitet die Factory in diesem Repo als App? Entscheidet allein das Konto: Fehlt nur das Repo in der Installation, ist das ein Fehler. */
  covers(repo: string) { return this.installations.has(repo.split("/")[0].toLowerCase()); }

  async token(repo: string, role: TokenRole, now = Date.now()): Promise<string> {
    const key = `${role} ${repo.toLowerCase()}`, hit = this.cache.get(key);
    if (hit && now - hit.at < RENEW_MS) return hit.token;
    const [owner, name] = repo.split("/");
    const r = await this.call(`/app/installations/${this.installations.get(owner.toLowerCase())}/access_tokens`,
      { method: "POST", body: JSON.stringify({ repositories: [name], permissions: PERMISSIONS[role] }) });
    this.cache.set(key, { token: r.token, at: now });
    return r.token;
  }

  /** Autor der Commits */
  async gitAuthor(repo: string): Promise<{ name: string; email: string }> {
    const bot = `${this.slug}[bot]`;
    this.botId ||= (await this.call(`/users/${encodeURIComponent(bot)}`, { token: await this.token(repo, "preview") })).id;
    return { name: bot, email: `${this.botId}+${bot}@users.noreply.github.com` };
  }
}

// ---------- Tokens für laufende Jobs ----------
// tokens/<container>/token liegt nur lesbar im Container unter /run/gh. tokens/<container>.json merkt sich, wofür er gilt.

const tokensDir = (dataDir: string) => join(dataDir, "tokens");
const tokenFile = (dataDir: string, name: string) => join(tokensDir(dataDir), name, "token");

function writeToken(file: string, token: string, uid: number) {
  writeFileSync(file + ".tmp", token, { mode: 0o400 });
  chownSync(file + ".tmp", uid, uid);
  renameSync(file + ".tmp", file);
}

/** Token für einen Job anlegen. Liefert den Ordner für den Container. */
export async function jobToken(auth: AppAuth, dataDir: string, name: string, repo: string, role: TokenRole, uid: number): Promise<string> {
  const dir = join(tokensDir(dataDir), name);
  mkdirSync(dir, { recursive: true });
  chmodSync(tokensDir(dataDir), 0o700);
  chownSync(dir, uid, uid); chmodSync(dir, 0o500);
  writeToken(tokenFile(dataDir, name), await auth.token(repo, role), uid);
  writeFileSync(join(tokensDir(dataDir), `${name}.json`), JSON.stringify({ repo, role, uid }));
  return dir;
}

/** In jedem Durchlauf: Tokens laufender Jobs erneuern, die von beendeten löschen. */
export async function renewTokens(auth: AppAuth, dataDir: string, running: string[], onError: (name: string, e: unknown) => void, now = Date.now()) {
  if (!existsSync(tokensDir(dataDir))) return;
  for (const f of readdirSync(tokensDir(dataDir)).filter((x) => x.endsWith(".json"))) {
    const name = f.slice(0, -5), meta = join(tokensDir(dataDir), f);
    try {
      if (!running.includes(name)) {
        rmSync(join(tokensDir(dataDir), name), { recursive: true, force: true });
        rmSync(meta, { force: true });
        continue;
      }
      if (now - statSync(tokenFile(dataDir, name)).mtimeMs < RENEW_MS) continue;
      const { repo, role, uid } = JSON.parse(readFileSync(meta, "utf8"));
      writeToken(tokenFile(dataDir, name), await auth.token(repo, role, now), uid);
    } catch (e) { onError(name, e); }
  }
}
