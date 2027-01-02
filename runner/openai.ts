// OpenAI-Modelle pro Rolle über Codex CLI.
// Config: models.<rolle> = "openai:<familie>" (immer die neueste Version) oder "openai:gpt-6.2-sol" (feste Version).
// Anmeldung: ChatGPT Plus zuerst (Zugangsdatei in CODEX_DIR), API-Schlüssel OPENAI_API_KEY als Reserve mit Monatsgrenze.
// Was nicht passt (Tippfehler, keine Anmeldung, Budget erreicht), fällt auf Claude zurück. Der Dienst stürzt nie wegen dieser Einstellungen ab.

import { chownSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const FAMILIES = ["astra", "sol", "terra", "luna"] as const;
export type Family = (typeof FAMILIES)[number];
export const FAMILY_LABEL: Record<Family, string> = { astra: "Astra", sol: "Sol", terra: "Terra", luna: "Luna" };

/** Stand Dezember 2026, falls der Katalog nicht lesbar ist. Wird mit jedem Rollout aktualisiert. */
export const BUILTIN_LATEST: Record<Family, string> = { astra: "gpt-6.3-astra", sol: "gpt-6.2-sol", terra: "gpt-6.1-terra", luna: "gpt-6-luna" };

/** $ je 1 Mio. Tokens: Eingabe, Eingabe aus dem Cache, Ausgabe. Nur für Läufe mit API-Schlüssel. Cache-Preis angenommen: 1/10 der Eingabe. */
export const DEFAULT_PRICES: Record<Family, [number, number, number]> = {
  astra: [8, 0.8, 40], sol: [2, 0.2, 10], terra: [1, 0.1, 5], luna: [0.1, 0.01, 0.5],
};

export type OpenAIConfig = {
  /** API-Schlüssel einspringen lassen, wenn Plus nicht geht. Standard: an (wirkt nur, wenn OPENAI_API_KEY gesetzt ist) */
  fallbackKey?: boolean;
  /** Obergrenze für Schlüssel-Kosten je Kalendermonat in $. Standard: 20 */
  keyBudgetUsdPerMonth?: number;
  /** Höchstens so viele OpenAI-Läufe gleichzeitig, schont das Plus-Kontingent. Standard: keine Grenze */
  maxParallel?: number;
  /** Preise je Modell überschreiben: { "gpt-6.2-sol": [2, 0.2, 10] } */
  prices?: Record<string, [number, number, number]>;
  /** Sperrt OpenAI einen Lauf fälschlich als Sicherheitsrisiko, wiederholt ihn die Factory einmal mit diesem Claude-Modell. Standard: claude-opus-5-6 */
  safetyFallback?: string;
};

/** Ersatzmodell für den Fall, dass OpenAI einen Lauf als Sicherheitsrisiko sperrt */
export const SAFETY_FALLBACK = "claude-opus-5-6";

export const CODEX_DIR = process.env.FACTORY_CODEX_DIR ?? "/var/lib/software-factory/codex";
const VERSIONED = /^gpt-(\d+(?:\.\d+)?)-([a-z]+)$/;
const FIXED_RE = /^gpt-[0-9][a-z0-9.\-]{1,40}$/;

export type ModelRef =
  | { provider: "claude"; model: string }
  | { provider: "openai"; family?: Family; model?: string }
  | { provider: "invalid"; value: string; reason: string };

/** Liest einen Eintrag aus models.<rolle>. */
export function parseModel(value: string): ModelRef {
  if (!value.toLowerCase().startsWith("openai:")) return { provider: "claude", model: value };
  const rest = value.slice(7).trim().toLowerCase();
  if ((FAMILIES as readonly string[]).includes(rest)) return { provider: "openai", family: rest as Family };
  if (FIXED_RE.test(rest)) return { provider: "openai", model: rest };
  return { provider: "invalid", value, reason: `Unbekanntes OpenAI-Modell „${rest}“ (erlaubt: ${FAMILIES.join(", ")} oder ein Name wie gpt-6.2-sol)` };
}
export const isOpenAI = (value: string | undefined) => !!value && value.toLowerCase().startsWith("openai:");

type CatalogModel = { slug?: string; visibility?: string; upgrade?: unknown };
const versionOf = (slug: string) => (VERSIONED.exec(slug)?.[1] ?? "0").split(".").map(Number);
const newer = (a: number[], b: number[]) => { for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] ?? 0) - (b[i] ?? 0); if (d) return d > 0; } return false; };

/**
 * Neueste Version einer Familie aus dem Katalog von `codex debug models`: sichtbar, nicht abgelöst, höchste Versionsnummer.
 * `rejected` = Versionen, die OpenAI zuletzt abgelehnt hat: Dann gilt die nächstältere. Ohne Katalog die eingebaute Liste.
 */
export function latestOf(catalog: { models?: CatalogModel[] } | null, family: Family, rejected: string[] = []): string | null {
  const list = (catalog?.models ?? []).filter((m) => typeof m.slug === "string" && m.visibility !== "hide" && !m.upgrade)
    .map((m) => m.slug!).filter((s) => VERSIONED.exec(s)?.[2] === family && !rejected.includes(s));
  if (!catalog?.models?.length) return rejected.includes(BUILTIN_LATEST[family]) ? null : BUILTIN_LATEST[family];
  let best: string | null = null;
  for (const s of list) if (!best || newer(versionOf(s), versionOf(best))) best = s;
  return best;
}

export function priceFor(model: string, cfg?: OpenAIConfig): [number, number, number] {
  const own = cfg?.prices?.[model];
  if (Array.isArray(own) && own.length === 3 && own.every((n) => typeof n === "number" && n >= 0)) return own;
  const fam = VERSIONED.exec(model)?.[2] as Family | undefined;
  return fam && fam in DEFAULT_PRICES ? DEFAULT_PRICES[fam] : DEFAULT_PRICES.astra; // unbekannt: lieber zu teuer rechnen
}

// ---------- Zustand (dataDir/openai/state.json) ----------

export type OpenAIState = {
  /** Plus bis dahin nicht nutzen (Kontingent aufgebraucht oder Anmeldung ungültig) */
  plusBlockedUntil?: string; plusBlockedReason?: string;
  /** Von OpenAI abgelehnte Modelle mit Zeitpunkt. Gelten 7 Tage lang als nicht verfügbar */
  rejected?: Record<string, string>;
  /** Letzte Pflege (Katalog geholt, Anmeldung frisch gehalten) */
  maintainedAt?: string; maintainError?: string;
  /** OpenAI hat die Anmeldung abgelehnt: beim nächsten Durchlauf erneuern, statt auf die tägliche Pflege zu warten */
  renewLogin?: boolean;
};
const stateFile = (dataDir: string) => join(dataDir, "openai", "state.json");
export const catalogFile = (dataDir: string) => join(dataDir, "openai", "catalog.json");
export function readState(dataDir: string): OpenAIState {
  try { return JSON.parse(readFileSync(stateFile(dataDir), "utf8")) ?? {}; } catch { return {}; }
}
export function writeState(dataDir: string, s: OpenAIState) {
  mkdirSync(join(dataDir, "openai"), { recursive: true });
  writeFileSync(stateFile(dataDir), JSON.stringify(s, null, 2));
}
export function readCatalog(dataDir: string): { models?: CatalogModel[] } | null {
  try { const c = JSON.parse(readFileSync(catalogFile(dataDir), "utf8")); return Array.isArray(c?.models) ? c : null; } catch { return null; }
}
export const REJECT_DAYS = 7;
export const rejectedNow = (s: OpenAIState, now = Date.now()) =>
  Object.entries(s.rejected ?? {}).filter(([, t]) => now - Date.parse(t) < REJECT_DAYS * 86400_000).map(([m]) => m);
export const plusBlocked = (s: OpenAIState, now = Date.now()) => !!s.plusBlockedUntil && Date.parse(s.plusBlockedUntil) > now;

/** Was ein Codex-Lauf über seinen Fehler gemeldet hat (error_kind aus codex-stream.mjs) → neuer Zustand */
export function afterError(s: OpenAIState, kind: string | undefined, model: string, auth: string, now = new Date()): OpenAIState {
  // Andere Fehler (z. B. safety) ändern nichts am Zustand, sonst sähe es nach einem neuen Weg aus
  if (kind !== "model_not_found" && !((kind === "usage_limit" || kind === "auth") && auth === "plus")) return s;
  const next = { ...s, rejected: { ...(s.rejected ?? {}) } };
  if (kind === "model_not_found") next.rejected[model] = now.toISOString();
  if ((kind === "usage_limit" || kind === "auth") && auth === "plus") {
    // Ohne genaue Angabe eine Stunde Pause für Plus. Der nächste Lauf nimmt den Schlüssel oder Claude.
    next.plusBlockedUntil = new Date(now.getTime() + (kind === "auth" ? 6 : 1) * 3600_000).toISOString();
    if (kind === "auth") next.renewLogin = true;
    next.plusBlockedReason = kind === "auth" ? "Anmeldung ungültig" : "Kontingent aufgebraucht";
  }
  return next;
}

/** Schlüssel-Kosten im laufenden Kalendermonat (UTC) aus metrics.jsonl */
export function keySpendThisMonth(metrics: string, now = new Date()): number {
  const month = now.toISOString().slice(0, 7);
  let sum = 0;
  for (const l of metrics.split("\n")) {
    if (!l.includes('"auth":"key"')) continue;
    try { const r = JSON.parse(l); if (r.auth === "key" && String(r.t).startsWith(month) && typeof r.costUsd === "number") sum += r.costUsd; } catch {}
  }
  return Math.round(sum * 100) / 100;
}

// ---------- Auswahl für einen Lauf ----------

export type AgentChoice = {
  agent: "claude" | "codex";
  model: string;
  /** plus = ChatGPT-Abo, key = API-Schlüssel, claude = wie bisher */
  auth: "plus" | "key" | "claude";
  /** Gewählt war OpenAI, es läuft aber Claude (oder ein Hinweis dazu) */
  note?: string;
  /** safety = Wiederholung mit Claude, weil OpenAI den Lauf als Sicherheitsrisiko gesperrt hat */
  fallback?: "safety";
};

/** Wahl für die Wiederholung nach einer Sicherheitssperre von OpenAI */
export function safetyChoice(openai: OpenAIConfig): AgentChoice {
  return { agent: "claude", model: openai.safetyFallback ?? SAFETY_FALLBACK, auth: "claude", fallback: "safety",
    note: "OpenAI hat den letzten Lauf als Sicherheitsrisiko gesperrt, einmalige Wiederholung mit Claude" };
}

export type ChoiceInput = {
  wanted: string;            // models.<rolle> bzw. model
  fallback: string;          // Claude-Modell der Rolle für den Rückfall
  openai?: OpenAIConfig;
  plusLogin: boolean;        // Zugangsdatei für Plus vorhanden
  keySet: boolean;           // OPENAI_API_KEY gesetzt
  keySpent: number;          // $ in diesem Monat
  state: OpenAIState;
  catalog: { models?: CatalogModel[] } | null;
  now?: number;
};

/** Claude-Modell, auf das eine OpenAI-Rolle zurückfällt: das Standardmodell, wenn es Claude ist, sonst sonnet */
export const claudeFallback = (model: string) => (isOpenAI(model) ? "sonnet" : model || "sonnet");

export function chooseAgent(i: ChoiceInput): AgentChoice {
  const ref = parseModel(i.wanted);
  const back = (note: string): AgentChoice => ({ agent: "claude", model: i.fallback, auth: "claude", note });
  if (ref.provider === "claude") return { agent: "claude", model: ref.model, auth: "claude" };
  if (ref.provider === "invalid") return back(ref.reason);
  const rejected = rejectedNow(i.state, i.now);
  const model = ref.family ? latestOf(i.catalog, ref.family, rejected) : ref.model!;
  if (!model) return back(`Keine verfügbare Version von ${FAMILY_LABEL[ref.family!]}`);
  if (!ref.family && rejected.includes(model)) return back(`${model} wurde von OpenAI abgelehnt`);
  if (i.plusLogin && !plusBlocked(i.state, i.now)) return { agent: "codex", model, auth: "plus" };
  const why = !i.plusLogin ? "Keine Plus-Anmeldung" : `Plus pausiert (${i.state.plusBlockedReason ?? "Fehler"})`;
  const budget = i.openai?.keyBudgetUsdPerMonth ?? 20;
  if (i.keySet && i.openai?.fallbackKey !== false) {
    if (i.keySpent < budget) return { agent: "codex", model, auth: "key", note: `${why}, API-Schlüssel springt ein` };
    return back(`${why}, Schlüssel-Budget ${budget} $ in diesem Monat erreicht`);
  }
  return back(why);
}

/** Warnungen zur Config, für das Log beim Start und die Konsole */
export function configWarnings(models: Record<string, string | undefined>, openai: unknown): string[] {
  const out: string[] = [];
  for (const [role, v] of Object.entries(models)) {
    if (!v) continue;
    const r = parseModel(v);
    if (r.provider === "invalid") out.push(`${role}: ${r.reason}, es läuft Claude`);
    if (role === "improve" && r.provider === "openai") out.push("improve: Der Verbesserungs-Lauf nutzt immer Claude");
  }
  if (openai !== undefined) {
    const o = openai as Record<string, unknown>;
    if (typeof o !== "object" || o === null || Array.isArray(o)) out.push("openai: muss ein Objekt sein, Standardwerte gelten");
    else {
      if ("fallbackKey" in o && typeof o.fallbackKey !== "boolean") out.push("openai.fallbackKey: true oder false");
      if ("keyBudgetUsdPerMonth" in o && !(typeof o.keyBudgetUsdPerMonth === "number" && o.keyBudgetUsdPerMonth >= 0)) out.push("openai.keyBudgetUsdPerMonth: Zahl ab 0");
      if ("maxParallel" in o && !(Number.isInteger(o.maxParallel) && (o.maxParallel as number) >= 1)) out.push("openai.maxParallel: ganze Zahl ab 1");
      if ("safetyFallback" in o && !validSafetyFallback(o.safetyFallback)) out.push(`openai.safetyFallback: ein Claude-Modell, es gilt ${SAFETY_FALLBACK}`);
    }
  }
  return out;
}

/** openai-Block der Config bereinigen: Ungültige Werte fallen auf den Standard zurück */
export function openaiOf(raw: unknown): OpenAIConfig {
  const o = (typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw : {}) as Record<string, any>;
  return {
    fallbackKey: typeof o.fallbackKey === "boolean" ? o.fallbackKey : true,
    keyBudgetUsdPerMonth: typeof o.keyBudgetUsdPerMonth === "number" && o.keyBudgetUsdPerMonth >= 0 ? o.keyBudgetUsdPerMonth : 20,
    ...(Number.isInteger(o.maxParallel) && o.maxParallel >= 1 ? { maxParallel: o.maxParallel } : {}),
    ...(typeof o.prices === "object" && o.prices !== null ? { prices: o.prices } : {}),
    ...(validSafetyFallback(o.safetyFallback) ? { safetyFallback: o.safetyFallback.trim() } : {}),
  };
}

/** Das Ersatzmodell muss ein Claude-Modell sein: Die Sperre kam ja von OpenAI */
const validSafetyFallback = (v: unknown): v is string => typeof v === "string" && /^[a-z0-9][a-z0-9.\-]{1,60}$/i.test(v.trim()) && !isOpenAI(v.trim());

// ---------- Anmeldung für Jobs ----------

export const plusLoginExists = (dir = CODEX_DIR) => existsSync(join(dir, "auth.json"));
/** last_refresh aus einer Zugangsdatei (ISO), leer wenn unbekannt */
export function lastRefresh(file: string): string {
  try { return String(JSON.parse(readFileSync(file, "utf8")).last_refresh ?? ""); } catch { return ""; }
}

/** Ablauf des Zugangs-Tokens in Millisekunden, 0 = nicht lesbar */
export function accessExpires(file: string): number {
  try { return (Number(JSON.parse(Buffer.from(JSON.parse(readFileSync(file, "utf8")).tokens.access_token.split(".")[1], "base64url").toString()).exp) || 0) * 1000; } catch { return 0; }
}

/**
 * Eigenes CODEX_HOME für einen Job: config.toml und bei Plus die Anmeldung ohne Erneuerungs-Token. Das gilt nur einmal: Erneuert ein Job
 * damit, sind alle anderen Kopien und die zentrale Datei ungültig. Ohne es kann kein Job die Anmeldung verbrauchen, auch keiner auf einem
 * Zuarbeiter, der mittendrin ausgeht. Der Zugang selbst gilt etwa 10 Tage, erneuert wird er nur vom Runner (maintainOpenAI).
 */
export function jobCodexHome(dataDir: string, name: string, auth: "plus" | "key", uid: number, dir = CODEX_DIR): string {
  const home = join(dataDir, "codex-jobs", name);
  rmSync(home, { recursive: true, force: true });
  mkdirSync(home, { recursive: true, mode: 0o700 });
  writeFileSync(join(home, "config.toml"), CODEX_TOML);
  if (auth === "plus") {
    const login = JSON.parse(readFileSync(join(dir, "auth.json"), "utf8"));
    writeFileSync(join(home, "auth.json"), JSON.stringify({ ...login, OPENAI_API_KEY: null, tokens: { ...login.tokens, refresh_token: "" } }), { mode: 0o600 });
  }
  for (const f of ["", "config.toml", ...(auth === "plus" ? ["auth.json"] : [])]) chownSync(join(home, f), uid, uid);
  return home;
}
const CODEX_TOML = 'cli_auth_credentials_store = "file"\n';

/** Nach dem Lauf: die Kopie der Anmeldung löschen. Zurück kommt nichts, ein Job kann sie nicht erneuern. */
export const dropCodexHome = (dataDir: string, name: string) => rmSync(join(dataDir, "codex-jobs", name), { recursive: true, force: true });

const renewDir = (dataDir: string) => join(dataDir, "openai", "renew");
/**
 * Ordner, in dem der Runner die Anmeldung erneuert. Codex erneuert von sich aus erst Minuten vor dem Ablauf des Zugangs, dann täten es
 * mehrere gleichzeitig. Ohne lesbaren Zugang und mit altem Datum tut es der nächste Aufruf sofort. Die zentrale Datei bleibt bis zum Erfolg unberührt.
 */
export function renewHome(dataDir: string, uid: number, dir = CODEX_DIR): string {
  const home = renewDir(dataDir), login = JSON.parse(readFileSync(join(dir, "auth.json"), "utf8"));
  rmSync(home, { recursive: true, force: true });
  mkdirSync(home, { recursive: true, mode: 0o700 });
  writeFileSync(join(home, "config.toml"), CODEX_TOML);
  writeFileSync(join(home, "auth.json"), JSON.stringify({ ...login, last_refresh: "2020-01-01T00:00:00Z", tokens: { ...login.tokens, access_token: "erneuern" } }), { mode: 0o600 });
  for (const f of ["", "config.toml", "auth.json"]) chownSync(join(home, f), uid, uid);
  return home;
}
/** Hat Codex dort erneuert, gilt das ab jetzt. Auch nach einem Absturz dazwischen: Das alte Erneuerungs-Token ist dann schon verbraucht. */
export function takeRenewed(dataDir: string, dir = CODEX_DIR): boolean {
  const copy = join(renewDir(dataDir), "auth.json"), master = join(dir, "auth.json");
  let taken = false;
  if (accessExpires(copy) > 0 && Date.parse(lastRefresh(copy)) > (Date.parse(lastRefresh(master)) || 0) && JSON.parse(readFileSync(copy, "utf8")).tokens.refresh_token) {
    const { uid, gid } = statSync(master);
    writeFileSync(master + ".new", readFileSync(copy), { mode: 0o600 });
    chownSync(master + ".new", uid, gid);
    renameSync(master + ".new", master);
    taken = true;
  }
  rmSync(renewDir(dataDir), { recursive: true, force: true });
  return taken;
}

/** Muss die zentrale Anmeldung erneuert werden? Der Zugang gilt etwa 10 Tage, der Runner erneuert vorher und allein. */
export const loginStale = (file: string, now = Date.now(), days = 5) => {
  const r = lastRefresh(file);
  const end = accessExpires(file);
  return !r || now - Date.parse(r) > days * 86400_000 || (end > 0 && end - now < 2 * 86400_000);
};
