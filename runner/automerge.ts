// Software Factory – Automerge
// Mergt Umsetzungs-PRs der Factory ohne den Menschen. Dafür müssen zwei Schalter auf Auto stehen:
//   1. Betrieb: automation.merge = "auto" (hat Vorrang, Vorgabe "approve")
//   2. die Aufgabe selbst: Auswahl am Block im Plan, gespeichert in <dataDir>/automerge.json (Vorgabe: manuelles Review)
// Beide setzt nur der Mensch in der Konsole. Die Auswahl liegt deshalb beim Runner und nicht als Label auf GitHub,
// wo sie auch ein Agent im Job-Container setzen könnte.
//
// Gemergt wird nur genau der Stand, den die Abnahme mit grünen Pflicht-Checks bestanden hat. Alles andere bleibt im Review.
// Spec-PRs (factory/spec-<nr>) sind nie dabei.

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SPEC_DIR_RE } from "./specdir.ts";

type Gh = (args: string[], input?: string) => Promise<string>;

// ---------- Auswahl je Aufgabe ----------

const file = (dataDir: string) => join(dataDir, "automerge.json");
const jobKey = (repo: string, n: number) => `${repo.toLowerCase()}#${n}`;

/**
 * Auswahl je Job: "repo#7" = Auto, "!repo#7" = ausdrücklich Review. `defaults` sind Repos, deren Jobs ohne Auswahl auf Auto
 * stehen (automation.mergeRepos), im Ergebnis als "*repo". Ist die Datei kaputt, gilt überall manuelles Review.
 */
export function autoMergeJobs(dataDir: string, defaults: string[] = []): Set<string> {
  try {
    const list = existsSync(file(dataDir)) ? JSON.parse(readFileSync(file(dataDir), "utf8")) : [];
    return new Set([...(Array.isArray(list) ? list.filter((k) => typeof k === "string") : []), ...defaults.map((r) => `*${r.toLowerCase()}`)]);
  } catch { return new Set(); }
}
export const isAutoMergeJob = (jobs: Set<string>, repo: string, n: number) =>
  jobs.has(jobKey(repo, n)) || (jobs.has(`*${repo.toLowerCase()}`) && !jobs.has(`!${jobKey(repo, n)}`));

/** on: true = Auto, false = Review, null = Auswahl vergessen (dann gilt wieder die Vorgabe des Repos) */
export function setAutoMergeJobs(dataDir: string, repo: string, numbers: number[], on: boolean | null) {
  const jobs = autoMergeJobs(dataDir), before = [...jobs].sort().join();
  for (const n of numbers) {
    const key = jobKey(repo, n);
    jobs.delete(key); jobs.delete(`!${key}`);
    if (on !== null) jobs.add(on ? key : `!${key}`);
  }
  if ([...jobs].sort().join() === before) return;
  const tmp = file(dataDir) + ".tmp";
  writeFileSync(tmp, JSON.stringify([...jobs].sort()) + "\n");
  renameSync(tmp, file(dataDir));
}

// ---------- Darf dieser Pull Request gemergt werden? ----------

export type MergePr = {
  number: number; url: string; state: string; isDraft: boolean; isCrossRepository: boolean; baseRefName: string; headRefOid: string;
  mergeable: string; mergeStateStatus: string; reviewDecision: string; statusCheckRollup: any[] | null;
};
/** wait = GitHub rechnet noch, beim nächsten Durchlauf wieder; hold = der Mensch ist dran */
export type MergeDecision = { action: "merge" } | { action: "wait"; reason: string } | { action: "hold"; reason: string };

const HUMAN_FILE_RE = new RegExp(`^(${SPEC_DIR_RE}/(specs/[^/]+/requirements|steering/.+)\\.md|\\.github/workflows/.+)$`);
const CHECK_OK = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);

/** Einziger Halt, den die Factory selbst auflöst: Alle anderen Bedingungen hat mergeDecision vorher geprüft. */
export const CONFLICT_REASON = "Der Pull Request hat Konflikte mit dem Standard-Branch.";

export function mergeDecision(pr: MergePr, files: string[], acceptedSha: string | undefined, defaultBranch: string): MergeDecision {
  const hold = (reason: string): MergeDecision => ({ action: "hold", reason });
  const wait = (reason: string): MergeDecision => ({ action: "wait", reason });
  if (pr.state !== "OPEN" || pr.isCrossRepository) return hold("Der Pull Request ist nicht offen oder kommt aus einem Fork.");
  if (pr.isDraft) return hold("Der Pull Request ist ein Entwurf.");
  if (pr.baseRefName !== defaultBranch) return hold(`Der Pull Request geht nicht gegen \`${defaultBranch}\`.`);
  if (!acceptedSha) return hold("Für diesen Pull Request ist keine bestandene Abnahme mit grünen Pflicht-Checks gespeichert.");
  if (acceptedSha !== pr.headRefOid) return hold(`Geprüft ist \`${acceptedSha.slice(0, 7)}\`, der Pull Request steht aber auf \`${pr.headRefOid.slice(0, 7)}\`.`);
  const human = files.find((f) => HUMAN_FILE_RE.test(f));
  if (human) return hold(`Der Pull Request ändert \`${human}\`. Das gibt nur der Mensch frei.`);
  if (pr.reviewDecision === "CHANGES_REQUESTED") return hold("Im Review sind Änderungen verlangt.");

  const checks = (pr.statusCheckRollup ?? []).map((c) => ({
    name: String(c.name ?? c.context ?? "Check"),
    // CheckRun hat status + conclusion, StatusContext nur state
    state: String(c.state ?? (c.status === "COMPLETED" ? c.conclusion : "PENDING")).toUpperCase(),
  }));
  const pending = (s: string) => s === "PENDING" || s === "EXPECTED";
  const red = checks.find((c) => !pending(c.state) && !CHECK_OK.has(c.state));
  if (red) return hold(`Der GitHub-Check „${red.name}“ ist nicht grün.`);
  if (pr.mergeable === "CONFLICTING") return hold(CONFLICT_REASON);
  if (checks.some((c) => pending(c.state))) return wait("GitHub-Checks laufen noch");
  if (pr.mergeable !== "MERGEABLE" || pr.mergeStateStatus === "UNKNOWN") return wait("GitHub prüft noch auf Konflikte");
  if (pr.mergeStateStatus === "BLOCKED") return hold("Die Branch-Regeln auf GitHub lassen den Merge nicht zu.");
  if (pr.mergeStateStatus === "BEHIND") return hold("Der Branch ist nicht auf dem Stand des Standard-Branches, die Branch-Regeln verlangen das.");
  return { action: "merge" };
}

const notFound = (e: unknown) => /HTTP 404|Not Found/i.test(String(e));

/**
 * Löst ein Merge in diesem Repo vermutlich ein Deployment aus? Liefert den Grund oder null.
 * Die Factory deployt nie, also auch nicht über den Umweg eines Merges. Im Zweifel bleibt der Merge beim Menschen.
 */
export async function deployRisk(gh: Gh, repo: string): Promise<string | null> {
  const deployments = JSON.parse(await gh(["api", `repos/${repo}/deployments?per_page=1`]));
  if (Array.isArray(deployments) && deployments.length) return "Das Repo hat Deployments auf GitHub, ein Merge könnte eines auslösen.";
  let flows: any[];
  try { flows = JSON.parse(await gh(["api", `repos/${repo}/contents/.github/workflows`])); }
  catch (e) { if (notFound(e)) return null; throw e; }
  for (const f of flows.filter((f) => f?.type === "file" && /\.ya?ml$/.test(f.name))) {
    const c = JSON.parse(await gh(["api", `repos/${repo}/contents/${f.path}`]));
    const text = f.name + "\n" + Buffer.from(String(c.content ?? ""), "base64").toString("utf8");
    if (/deploy|publish|release|rsync|\bssh\b|ansible-playbook|kubectl|terraform/i.test(text)) return `Der Workflow \`${f.path}\` könnte beim Merge ausrollen.`;
  }
  return null;
}

/**
 * Prüft den Pull Request und mergt ihn, wenn alles passt. `stillOn` wird direkt vor dem Merge gefragt (Not-Aus, Schalter, neue Kommentare).
 * `checkFiles` ersetzt die Regel, dass Spec-Dateien beim Menschen bleiben: Der Projektleiter gibt genau solche frei (lead.ts).
 */
export async function tryMerge(gh: Gh, repo: string, prNumber: number, acceptedSha: string | undefined, stillOn: () => Promise<boolean>,
  checkFiles?: (files: string[]) => string | null):
  Promise<{ action: "merged" | "wait" | "hold"; reason: string; sha: string; url: string }> {
  const nr = String(prNumber);
  const pr: MergePr = JSON.parse(await gh(["pr", "view", nr, "-R", repo, "--json",
    "number,url,state,isDraft,isCrossRepository,baseRefName,headRefOid,mergeable,mergeStateStatus,reviewDecision,statusCheckRollup"]));
  const info = JSON.parse(await gh(["api", `repos/${repo}`]));
  const files = (await gh(["pr", "diff", nr, "-R", repo, "--name-only"])).split("\n").map((f) => f.trim()).filter(Boolean);
  const base = { sha: pr.headRefOid, url: pr.url };
  const bad = checkFiles?.(files);
  if (bad) return { ...base, action: "hold", reason: bad };
  const d = mergeDecision(pr, checkFiles ? [] : files, acceptedSha, info.default_branch);
  if (d.action !== "merge") return { ...base, action: d.action, reason: d.reason };
  let risk: string | null;
  try { risk = await deployRisk(gh, repo); }
  catch (e) {
    if (!/HTTP 40[13]/.test(String(e))) throw e;
    risk = "Das GitHub-Login der Factory darf nicht nachsehen, ob ein Merge ein Deployment auslöst (Recht „Deployments: lesen“ fehlt).";
  }
  if (risk) return { ...base, action: "hold", reason: risk };
  if (!(await stillOn())) return { ...base, action: "wait", reason: "Gerade hat sich etwas geändert (Schalter, Not-Aus oder ein neuer Kommentar)" };
  const how = info.allow_merge_commit !== false ? "--merge" : info.allow_squash_merge ? "--squash" : "--rebase";
  try {
    // --match-head-commit: kommt noch ein Commit dazwischen, lehnt GitHub den Merge ab
    await gh(["pr", "merge", nr, "-R", repo, how, "--match-head-commit", pr.headRefOid]);
  } catch (e) {
    return { ...base, action: "hold", reason: `GitHub hat den Merge abgelehnt: ${String(e).replace(/\s+/g, " ").slice(0, 300)}` };
  }
  return { ...base, action: "merged", reason: "" };
}
