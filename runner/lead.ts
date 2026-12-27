// Software Factory – Projektleiter
// Je Vorhaben kann ein Claude-Projekt als Projektleiter arbeiten (docs/projektleiter.md). Er erreicht die Factory nur über GitHub:
//   - Freigabe: Label "spec-ok" am Pull Request und dort ein Kommentar mit der Zeile "Freigabe: <commit>".
//     Die Factory prüft das und mergt. So mergt der Projektleiter nie selbst, und Not-Aus und Automatik gelten auch für ihn.
//     Erlaubt sind Spec-PRs (factory/spec-<nr>) und Pull Requests, die nur PLAN.md ändern.
//   - Stand: Ein Issue "Factory-Status" zeigt Automatik, Not-Aus und Verbrauch. Es ist nur eine Anzeige, nichts liest es zurück.
//   - Aufsicht: Umsetzungs-PRs, die ohne bestandene Abnahme gemergt wurden, meldet die Factory.
// Aktiv nur für Repos in automation.leadRepos. Den Schalter setzt der Mensch in der Konsole.

import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tryMerge } from "./automerge.ts";
import { listed, type Automation } from "./automation.ts";
import { ensureLabel } from "./picks.ts";
import { PLAN_FILE } from "./plan.ts";

type Gh = (args: string[], input?: string) => Promise<string>;
type Comment = { author: { login: string } | null; body: string };

/** Name des Projektleiters. Gehört zur Rolle und bleibt auch bei einem anderen KI-Anbieter gleich. */
export const LEAD_NAME = "Riker";
export const SPEC_OK_LABEL = "spec-ok";
const APPROVAL_RE = /^Freigabe:\s*`?([0-9a-f]{40})`?\s*$/gm;

/** Der Projektleiter entscheidet nur, solange die volle Automatik läuft. Das Nachtfenster spielt keine Rolle. */
export const leadActive = (a: Automation, repo: string) => a.mode === "auto" && !a.paused && listed(a.leadRepos, repo);

/** Zuletzt freigegebener Commit. Es zählen nur Kommentare, deren Autor freigeben darf. */
export function approvedSha(comments: Comment[], mayApprove: (c: Comment) => boolean): string | undefined {
  return comments.filter(mayApprove).flatMap((c) => [...c.body.matchAll(APPROVAL_RE)].map((m) => m[1])).pop();
}

export type LeadDeps = {
  gh: Gh; mark: string;
  mayApprove: (c: Comment) => boolean;
  isFactory: (c: Comment) => boolean;
  /** Regeln für Spec-PRs aus main.ts: Dateien und Text des Pull Requests */
  checkSpec: (files: string[], body: string, issue: number) => string | null;
  /** Direkt vor dem Merge: gilt die Freigabe noch? */
  stillOn: () => Promise<boolean>;
  log: (event: string, data: Record<string, unknown>) => void;
};

/** Mergt höchstens einen freigegebenen Spec- oder Plan-PR. Warum einer liegen bleibt, steht einmal je Stand an ihm. */
export async function mergeApproved(repo: string, d: LeadDeps): Promise<boolean> {
  const list: { number: number }[] = JSON.parse(await d.gh(["pr", "list", "-R", repo, "--label", SPEC_OK_LABEL, "--state", "open", "--json", "number", "--limit", "20"]));
  for (const { number } of list.sort((a, b) => a.number - b.number)) {
    const pr = JSON.parse(await d.gh(["pr", "view", String(number), "-R", repo, "--json", "headRefName,headRefOid,body,comments"]));
    const sha = approvedSha(pr.comments, d.mayApprove);
    const issue = Number(String(pr.headRefName).match(/^factory\/spec-(\d+)$/)?.[1] ?? 0);
    const checkFiles = (files: string[]) => {
      if (!sha) return "Es fehlt ein Kommentar mit der Zeile `Freigabe: <Commit>`, geschrieben von jemandem, der freigeben darf.";
      if (issue) return d.checkSpec(files, String(pr.body ?? ""), issue);
      return files.length === 1 && files[0] === PLAN_FILE ? null : `Mit \`${SPEC_OK_LABEL}\` mergt die Factory nur Spec-PRs und Pull Requests, die allein \`${PLAN_FILE}\` ändern.`;
    };
    const stillLabeled = async () => {
      const now = JSON.parse(await d.gh(["pr", "view", String(number), "-R", repo, "--json", "labels,comments"]));
      return now.labels.some((l: { name: string }) => l.name === SPEC_OK_LABEL) && approvedSha(now.comments, d.mayApprove) === sha && await d.stillOn();
    };
    const r = await tryMerge(d.gh, repo, number, sha, stillLabeled, checkFiles);
    if (r.action === "wait") continue;
    const text = r.action === "merged"
      ? `### 🧭 Auf Freigabe des Projektleiters gemergt\n\nFreigegeben und gemergt ist \`${r.sha.slice(0, 7)}\`. Die Begründung steht im Kommentar mit der Freigabe.`
      : `### ✋ Noch nicht gemergt\n\n${r.reason}\n\n_Stand \`${r.sha.slice(0, 7)}\`_`;
    const known = pr.comments.some((c: Comment) => d.isFactory(c) && c.body.includes(text));
    if (!known) {
      d.log(r.action === "merged" ? "lead:merged" : "lead:hold", { repo, pr: number, sha: r.sha, reason: r.reason });
      await d.gh(["pr", "comment", String(number), "-R", repo, "--body-file", "-"], `${d.mark}lead -->\n${text}`)
        .catch((e) => d.log("lead:comment-error", { repo, pr: number, error: String(e).slice(0, 200) }));
    }
    if (r.action === "merged") return true;
  }
  return false;
}

// ---------- Aufsicht: Merge ohne bestandene Abnahme ----------

export type MergeAlert = { pr: number; url: string; issue: number; by: string; at: string };
type Merges = Record<string, { seen: number[]; alerts: MergeAlert[] }>;
const mergesFile = (dataDir: string) => join(dataDir, "merges.json");
const readMerges = (dataDir: string): Merges => { try { return JSON.parse(readFileSync(mergesFile(dataDir), "utf8")) ?? {}; } catch { return {}; } };

/**
 * Vergleicht neu gemergte Umsetzungs-PRs mit dem Stand, den die Abnahme bestanden hat. Beim ersten Mal wird nur gemerkt,
 * was schon gemergt ist. Muss laufen, bevor der Runner den Zustand erledigter Issues wegräumt.
 */
export async function watchMerges(gh: Gh, dataDir: string, repo: string, acceptedSha: (issue: number) => string | undefined): Promise<MergeAlert[]> {
  const prs: any[] = JSON.parse(await gh(["pr", "list", "-R", repo, "--state", "merged", "--limit", "50", "--json", "number,url,headRefName,headRefOid,mergedAt,mergedBy"]));
  const all = readMerges(dataDir), key = repo.toLowerCase(), old = all[key];
  const fresh: MergeAlert[] = [];
  for (const pr of prs) {
    const issue = Number(String(pr.headRefName).match(/^factory\/(\d+)$/)?.[1] ?? 0);
    if (!old || !issue || old.seen.includes(pr.number) || acceptedSha(issue) === pr.headRefOid) continue;
    fresh.push({ pr: pr.number, url: pr.url, issue, by: pr.mergedBy?.login ?? "unbekannt", at: pr.mergedAt });
  }
  const week = Date.now() - 7 * 86400_000;
  const seen = [...new Set([...prs.map((p) => p.number as number), ...(old?.seen ?? [])])].slice(0, 200);
  const next = { ...all, [key]: { seen, alerts: [...(old?.alerts ?? []), ...fresh].filter((a) => Date.parse(a.at) > week) } };
  if (JSON.stringify(next) !== JSON.stringify(all)) {
    writeFileSync(mergesFile(dataDir) + ".tmp", JSON.stringify(next) + "\n");
    renameSync(mergesFile(dataDir) + ".tmp", mergesFile(dataDir));
  }
  return fresh;
}
export const mergeAlerts = (dataDir: string, repo: string): MergeAlert[] => readMerges(dataDir)[repo.toLowerCase()]?.alerts ?? [];

// ---------- Status-Issue ----------

export const STATUS_LABEL = "factory-status";
const STATUS_TITLE = "Factory-Status";
/** Spätestens so oft wird die Uhrzeit aufgefrischt. Ab zwei Stunden gilt der Stand für den Projektleiter als veraltet. */
const REFRESH_MS = 30 * 60_000;

export type LeadStatus = {
  automatic: boolean; paused: boolean; mode: string; window: Automation["window"]; insideWindow: boolean; mergeAuto: boolean; mergeDefault: boolean;
  runs: number; maxRuns: number; costUsd: number; maxCostUsd: number; blocked: string;
  /** Fahnen des Menschen: zeitlich wichtig. pull = Vorgänger, die dafür noch fehlen */
  flags: { step: string; due?: string; pull: string[] }[];
  waiting: { issue: number; reason: string }[]; alerts: MergeAlert[];
};

export function statusBody(s: LeadStatus, at: Date): string {
  const yes = (b: boolean) => (b ? "an" : "aus");
  return [
    `Stand: ${at.toISOString()}`, ``,
    `| | |`, `|---|---|`,
    `| Automatik | **${yes(s.automatic)}**${s.automatic ? "" : s.paused ? " (Not-Aus)" : " (einzelne Rollen warten auf Freigabe)"} |`,
    `| Not-Aus | ${yes(s.paused)} |`,
    `| Nachtfenster | ${s.window ? `${s.window.from} bis ${s.window.to}, gerade ${s.insideWindow ? "offen" : "zu"}` : "rund um die Uhr"} |`,
    `| Verbrauch in 24 Stunden | ${s.runs} von ${s.maxRuns} Läufen, ${s.costUsd.toFixed(2)} $ von ${s.maxCostUsd} $${s.blocked ? ` (${s.blocked})` : ""} |`,
    `| Automerge | ${yes(s.mergeAuto)}, neue Nachtjobs: ${s.mergeDefault ? "Auto" : "Review"} |`, ``,
    `**Dem Menschen zeitlich wichtig**`, ...(s.flags.length ? s.flags.map((f) => `- ${f.step}${f.due ? `, Wunschtermin ${f.due}` : ""}${f.pull.length ? `, davor noch: ${f.pull.join(", ")}` : ""}`) : ["- nichts markiert"]), ``,
    ...(s.waiting.length ? [`**Automerge wartet**`, ...s.waiting.map((w) => `- #${w.issue}: ${w.reason}`), ``] : []),
    ...(s.alerts.length ? [`**Ohne bestandene Abnahme gemergt (7 Tage)**`, ...s.alerts.map((a) => `- #${a.pr} für #${a.issue}, gemergt von \`${a.by}\``), ``] : []),
    "```json", JSON.stringify({ at: at.toISOString(), ...s }), "```", ``,
    `_Die Factory schreibt dieses Issue selbst. Es ist nur eine Anzeige: Änderungen hier bewirken nichts. Ist der Stand älter als zwei Stunden, gilt die Automatik als aus._`,
  ].join("\n");
}

const posted = new Map<string, { key: string; at: number }>();

/** Schreibt den Stand, wenn sich etwas geändert hat oder die Uhrzeit alt wird. */
export async function syncStatus(gh: Gh, repo: string, s: LeadStatus, isOwn: (login: string) => boolean, now = new Date()) {
  const key = JSON.stringify(s), last = posted.get(repo);
  if (last && last.key === key && now.getTime() - last.at < REFRESH_MS) return;
  const list: any[] = JSON.parse(await gh(["issue", "list", "-R", repo, "--label", STATUS_LABEL, "--state", "open", "--json", "number,author", "--limit", "20"]));
  const mine = list.filter((i) => isOwn(i.author?.login ?? "")).sort((a, b) => a.number - b.number)[0];
  if (mine) await gh(["issue", "edit", String(mine.number), "-R", repo, "--body-file", "-"], statusBody(s, now));
  else {
    await ensureLabel(gh, repo, STATUS_LABEL, "EDEDED", "Factory: Stand für den Projektleiter, nur Anzeige");
    await ensureLabel(gh, repo, SPEC_OK_LABEL, "0E8A16", "Projektleiter: Spec oder Plan freigegeben, die Factory mergt");
    await gh(["issue", "create", "-R", repo, "--title", STATUS_TITLE, "--label", STATUS_LABEL, "--body-file", "-"], statusBody(s, now));
  }
  posted.set(repo, { key, at: now.getTime() });
}
