// Was nach der Abnahme passiert und wo der Mensch eingreift, aus GitHub: Merges, gemeldete Fehler, Kommentare und Freigaben.
// Der Runner holt es stündlich je Repo nach <dataDir>/signals/<owner>_<repo>.json, beim ersten Mal rückwirkend für die ganze Zeit.
// Gespeichert werden nur Nummern, Zeitpunkte und Art, keine Titel und keine Texte.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

type Gh = (args: string[], input?: string) => Promise<string>;
export type DefectKind = "bug" | "suite" | "followup";
type IssueRow = { t: string; closed: string | null; kind: DefectKind | null };
type PrRow = { issue: number; merged: string | null };
/** kind: comment = Kommentar des Menschen, design = Label design-ok, merge = Pull Request von Hand gemergt (erst mit `prs` auswertbar) */
type TouchRow = { n: number; t: string; kind: "comment" | "design" | "merge" };
export type SignalStore = {
  at: string;
  issues: Record<string, IssueRow>; prs: Record<string, PrRow>; touches: Record<string, TouchRow>;
  /** Pull Requests, die die Factory selbst gemergt hat */
  auto: Record<string, true>;
};
export type Signals = {
  merges: { repo: string; issue: number; t: string }[];
  defects: { repo: string; issue: number; t: string; kind: DefectKind }[];
  interventions: { repo: string; issue: number; t: string }[];
};

const EVERY_MS = 3600_000, OVERLAP_MS = 10 * 60_000, MAX_PAGES = 200;
/** Kommentar, Label und Merge zur selben Aufgabe kurz nacheinander sind ein Eingriff */
const SAME_TOUCH_MS = 30 * 60_000;

/**
 * Fehler nach der Abnahme: Label `bug` oder Titel „Bug…“, ein Issue der vollen Testreihe (Label `nightly`),
 * oder eine „Nacharbeit“ an einem fertigen Schritt. Weitere Teile derselben Nacharbeit („Teil 2“) zählen nicht noch einmal.
 */
export function defectKind(title: string, labels: string[]): DefectKind | null {
  const l = labels.map((x) => x.toLowerCase());
  if (l.includes("bug") || /^\W*bug\b/i.test(title)) return "bug";
  if (l.includes("nightly")) return "suite";
  return /\bNacharbeit\b/i.test(title) && !/\bTeil\s+([2-9]|\d\d)/i.test(title) ? "followup" : null;
}

/** Schreibt hier der Mensch selbst? Nicht die Factory (Marker oder Bot) und nicht Claude in seinem Namen (über eine App oder „🧭 …“). */
export const byHuman = (x: any): boolean => !!x?.user?.login && x.user.type !== "Bot" && !x.performed_via_github_app
  && !/<!-- software-factory:/.test(x.body ?? "") && !/^\s*🧭/u.test(x.body ?? "");

const fileOf = (dataDir: string, repo: string) => join(dataDir, "signals", `${repo.replace("/", "_").toLowerCase()}.json`);
export function readStore(dataDir: string, repo: string): SignalStore | null {
  try { const s = JSON.parse(readFileSync(fileOf(dataDir, repo), "utf8")); return s?.issues && s.prs && s.touches && s.auto ? s : null; } catch { return null; }
}

/** Holt alles seit dem letzten Abruf dazu. Nur nach vollständigem Abruf wird gespeichert. */
export async function collectSignals(gh: Gh, dataDir: string, repo: string, now = Date.now()): Promise<boolean> {
  const old = readStore(dataDir, repo);
  if (old && now - Date.parse(old.at) < EVERY_MS) return false;
  const since = old ? new Date(Date.parse(old.at) - OVERLAP_MS).toISOString() : "";
  const s: SignalStore = { at: new Date(now).toISOString(), issues: { ...old?.issues }, prs: { ...old?.prs }, touches: { ...old?.touches }, auto: { ...old?.auto } };
  /** Seitenweise. `before`: Die Liste ist absteigend sortiert und endet beim ersten Eintrag vor dem letzten Abruf */
  const pages = async (path: string, before?: (x: any) => string) => {
    const out: any[] = [];
    for (let page = 1; ; page++) {
      if (page > MAX_PAGES) throw new Error(`${path}: mehr als ${MAX_PAGES} Seiten`);
      const list: any[] = JSON.parse(await gh(["api", `repos/${repo}/${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`]));
      out.push(...list);
      if (list.length < 100 || (since && before && before(list[list.length - 1]) < since)) return out;
    }
  };
  const from = since ? `&since=${since}` : "";
  for (const i of await pages(`issues?state=all&sort=updated&direction=asc${from}`)) {
    if (!i.pull_request) s.issues[i.number] = { t: i.created_at, closed: i.closed_at ?? null, kind: defectKind(i.title ?? "", (i.labels ?? []).map((l: any) => String(l.name ?? l))) };
  }
  for (const p of await pages("pulls?state=closed&sort=updated&direction=desc", (x) => x.updated_at)) {
    const issue = Number(String(p.head?.ref).match(/^factory\/(?:spec-)?(\d+)$/)?.[1] ?? 0);
    if (issue) s.prs[p.number] = { issue: p.head.ref.startsWith("factory/spec-") ? -issue : issue, merged: p.merged_at ?? null };
  }
  for (const c of await pages(`issues/comments?sort=updated&direction=asc${from}`)) {
    const n = Number(String(c.issue_url).split("/").pop());
    if (/^<!-- software-factory:(automerge|lead) -->\s*### (🤖|🧭)/u.test(c.body ?? "")) s.auto[n] = true;
    if (byHuman(c)) s.touches[`c${c.id}`] = { n, t: c.created_at, kind: "comment" }; else delete s.touches[`c${c.id}`];
  }
  for (const e of await pages("issues/events", (x) => x.created_at)) {
    const kind = e.event === "merged" ? "merge" : e.event === "labeled" && e.label?.name === "design-ok" ? "design" : null;
    if (kind && e.issue?.number && e.actor?.type !== "Bot" && !e.performed_via_github_app) s.touches[`e${e.id}`] = { n: e.issue.number, t: e.created_at, kind };
  }
  const f = fileOf(dataDir, repo);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f + ".tmp", JSON.stringify(s) + "\n");
  renameSync(f + ".tmp", f);
  return true;
}

/** Auswertung eines Repos. Spec-Pull-Requests stehen in `prs` mit negativer Issue-Nummer. */
export function signalsOf(repo: string, s: SignalStore): Signals {
  const merged = new Map<number, string>();
  for (const p of Object.values(s.prs)) if (p.issue > 0 && p.merged && p.merged > (merged.get(p.issue) ?? "")) merged.set(p.issue, p.merged);

  const defects: Signals["defects"] = [];
  let suiteOpenUntil = "";
  for (const [n, i] of Object.entries(s.issues).sort(([, a], [, b]) => a.t.localeCompare(b.t))) {
    if (!i.kind) continue;
    // Solange ein Issue der Testreihe offen ist, meldet ein weiteres denselben Fehler
    if (i.kind === "suite") {
      const same = i.t < suiteOpenUntil, until = i.closed ?? "9999";
      if (until > suiteOpenUntil) suiteOpenUntil = until;
      if (same) continue;
    }
    defects.push({ repo, issue: Number(n), t: i.t, kind: i.kind });
  }

  const interventions: Signals["interventions"] = [], last = new Map<number, number>();
  for (const x of Object.values(s.touches).sort((a, b) => a.t.localeCompare(b.t))) {
    const pr = s.prs[x.n];
    if (x.kind === "merge" && (!pr || s.auto[x.n])) continue; // kein Pull Request der Factory, oder sie hat selbst gemergt
    const issue = pr ? Math.abs(pr.issue) : x.n, t = Date.parse(x.t);
    if (t - (last.get(issue) ?? -Infinity) > SAME_TOUCH_MS) interventions.push({ repo, issue, t: x.t });
    last.set(issue, t);
  }
  return { merges: [...merged].map(([issue, t]) => ({ repo, issue, t })), defects, interventions };
}

/** Alle Repos zusammen. null, solange eines noch nie abgerufen wurde: Dann wären die Zahlen zu klein. */
export function readSignals(dataDir: string, repos: string[]): Signals | null {
  const all: Signals = { merges: [], defects: [], interventions: [] };
  for (const repo of repos) {
    const s = readStore(dataDir, repo);
    if (!s) return null;
    const x = signalsOf(repo, s);
    all.merges.push(...x.merges); all.defects.push(...x.defects); all.interventions.push(...x.interventions);
  }
  return repos.length ? all : null;
}
