// Software Factory – Welches Issue gehört zu welchem Plan-Schritt, und worauf wartet es?

import type { Plan, PlanStep } from "./plan.ts";

/** Offenes Issue eines Repos, auch ohne Label "factory" */
export type OpenIssue = { number: number; title: string; url: string; body: string; labels: { name: string }[] };

/** Steht im Text eines Issues, zu dem die Factory zuerst die Spec schreiben soll */
export const SPEC_TAG = "<!-- software-factory-needs-spec -->";

export const stepKey = (s: PlanStep) => s.id || s.text;
const allSteps = (plan: Plan) => plan.phases.flatMap((p) => p.steps);
const refsOf = (s: PlanStep) => s.issues ?? (s.issue ? [s.issue] : []);
const has = (i: { labels: { name: string }[] }, label: string) => i.labels.some((l) => l.name.toLowerCase() === label.toLowerCase());
const stageOf = (i: OpenIssue) => i.labels.map((l) => l.name).find((n) => n.startsWith("factory:"))?.slice("factory:".length) ?? "";

/**
 * Zu welchem Schritt gehört ein offenes Issue, das in PLAN.md (noch) nicht verlinkt ist?
 * Es zählt die Kennung am Anfang des Titels ("L7d …") oder die erste Kennung in einer Zeile "Spec:" bzw. "Plan-Schritt:".
 */
function guessStep(issue: OpenIssue, steps: PlanStep[]): PlanStep | undefined {
  const byId = (id?: string) => id ? steps.find((s) => s.id === id) : undefined;
  const line = issue.body.match(/^Plan-Schritt:\s*(.+?)\s*$/m)?.[1];
  const exact = line ? steps.find((s) => stepKey(s) === line) : undefined;
  if (exact) return exact;
  const title = byId(issue.title.match(/^([A-Z]{1,3}\d{1,3}[a-z]?)\b/)?.[1]);
  if (title) return title;
  for (const l of issue.body.split("\n")) {
    if (!/^(Spec|Plan-Schritt):/.test(l)) continue;
    for (const m of l.matchAll(/\b[A-Z]{1,3}\d{1,3}[a-z]?\b/g)) { const s = byId(m[0]); if (s) return s; }
  }
  return undefined;
}

/** Alle Issues eines Schritts: die aus PLAN.md in ihrer Reihenfolge, danach offene, die ihn nur nennen */
export function stepIssues(plan: Plan, step: PlanStep, open: OpenIssue[] = []): number[] {
  const steps = allSteps(plan);
  const linked = new Set(steps.flatMap(refsOf));
  const guessed = open.filter((i) => !linked.has(i.number) && guessStep(i, steps) === step).map((i) => i.number).sort((a, b) => a - b);
  return [...refsOf(step), ...guessed];
}

/**
 * Teil-Issues eines Schritts bauen aufeinander auf. Liefert das letzte frühere, noch offene Factory-Issue desselben Schritts,
 * auf dessen Merge dieses Issue wartet.
 */
export function waitsFor(plan: Plan | undefined, number: number, open: OpenIssue[] | undefined, label: string): number | undefined {
  if (!plan || !open) return undefined;
  for (const step of allSteps(plan)) {
    const refs = stepIssues(plan, step, open);
    const at = refs.indexOf(number);
    if (at >= 0) return refs.slice(0, at).findLast((n) => open.some((i) => i.number === n && has(i, label) && stageOf(i) !== "done"));
  }
  return undefined;
}

/** Plan-Schritt, zu dem ein Issue gehört (verknüpft oder über Titel bzw. "Plan-Schritt:" zugeordnet) */
export function stepOf(plan: Plan | undefined, number: number, open: OpenIssue[] = []): PlanStep | undefined {
  return plan ? allSteps(plan).find((s) => stepIssues(plan, s, open).includes(number)) : undefined;
}

/**
 * Vorgänger aus "(braucht: …)", die noch nicht fertig sind. Fertig heißt: in PLAN.md abgehakt oder alle Issues des
 * Schritts geschlossen (gemergt). Ein Vorgänger ohne Issue und ohne Haken zählt als offen. Unbekannte Kennungen werden
 * übergangen, damit ein Tippfehler nichts für immer anhält.
 */
export function unmetNeeds(plan: Plan | undefined, number: number, open: OpenIssue[] | undefined): { id: string; issues: number[] }[] {
  const step = plan && open && stepOf(plan, number, open);
  return step ? openNeeds(plan!, step, open!) : [];
}
/** Wie unmetNeeds, für einen Schritt, der auch noch ohne Issue sein darf */
export function openNeeds(plan: Plan, step: PlanStep, open: OpenIssue[]): { id: string; issues: number[] }[] {
  if (!step.needs?.length) return [];
  const out: { id: string; issues: number[] }[] = [];
  for (const id of step.needs) {
    const need = allSteps(plan).find((s) => s.id === id);
    if (!need || need === step || stepBuilt(plan, need, open)) continue;
    out.push({ id, issues: stepIssues(plan, need, open).filter((n) => open.some((i) => i.number === n)) });
  }
  return out;
}

/** Gebaut: in PLAN.md abgehakt, oder es gibt Issues und alle sind geschlossen */
export function stepBuilt(plan: Plan, step: PlanStep, open: OpenIssue[]): boolean {
  if (step.status === "done") return true;
  const refs = stepIssues(plan, step, open);
  return refs.length > 0 && !refs.some((n) => open.some((i) => i.number === n));
}

/** Hinweis im Issue, solange Vorgänger fehlen */
export const waitText = (needs: { id: string; issues: number[] }[]) => [
  `### ⏳ Wartet auf ${needs.map((n) => n.id).join(", ")}`, ``,
  `Laut \`PLAN.md\` braucht dieser Schritt ${needs.map((n) => n.issues.length ? `${n.id} (${n.issues.map((i) => `#${i}`).join(", ")})` : `${n.id} (noch ohne Issue)`).join(", ")}.`,
  `Die Prüfung startet von selbst, sobald alles davon gemergt bzw. in \`PLAN.md\` abgehakt ist.`,
].join("\n");

type Gh = (args: string[], input?: string) => Promise<string>;

export async function fetchOpenIssues(gh: Gh, repo: string): Promise<OpenIssue[]> {
  return JSON.parse(await gh(["issue", "list", "-R", repo, "--state", "open", "--json", "number,title,url,body,labels", "--limit", "200"]));
}

/** Legt ein Label an, falls es fehlt. Ein vorhandenes bleibt unverändert. */
export async function ensureLabel(gh: Gh, repo: string, name: string, color: string, description: string) {
  try { await gh(["label", "create", name, "-R", repo, "--color", color, "--description", description]); }
  catch (e) { if (!/already exists/i.test(String(e))) throw e; }
}
