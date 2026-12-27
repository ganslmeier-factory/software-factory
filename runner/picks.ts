// Software Factory – Plan-Schritte per Checkbox auf die Nachtliste
// Ein Haken in der Konsole setzt am Issue des Schritts die Labels "factory" und "auto", Haken weg entfernt beide.
// Hat der Schritt noch kein Issue, legt die Konsole eines an. Die Factory schreibt dann zuerst die Spec und öffnet
// dafür einen Pull Request; erst wenn der Mensch ihn mergt, kommt das Issue auf die Nachtliste (Phase "spec" in main.ts).
//
// Das Label "factory" fällt beim Abhaken mit weg: Nur ohne "auto" würde das Issue sofort als normales Factory-Issue
// loslaufen. Der Stand (factory:<status>) bleibt am Issue, ein neuer Haken macht dort weiter.

import type { Plan, PlanStep } from "./plan.ts";
import { AUTO_LABEL } from "./automation.ts";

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

export type Pick = { checked: boolean; enabled: boolean; hint: string };

/** Zustand der Checkbox. `open` undefined = offene Issues noch nicht geladen. null = Schritt ist fertig, keine Checkbox. */
export function stepPick(plan: Plan, step: PlanStep, open: OpenIssue[] | undefined, isRunning: (n: number) => boolean): Pick | null {
  if (step.status === "done") return null;
  if (!open) return { checked: false, enabled: false, hint: "Issues noch nicht geladen" };
  const refs = stepIssues(plan, step, open);
  const mine = refs.map((n) => open.find((i) => i.number === n)).filter((i): i is OpenIssue => !!i);
  const free = pickable(mine, isRunning);
  const checked = free.length ? free.every((i) => has(i, AUTO_LABEL)) : mine.some((i) => has(i, AUTO_LABEL));
  if (step.status === "blocked" && !checked) return { checked, enabled: false, hint: "Im Plan als blockiert markiert" };
  if (free.length) return { checked, enabled: true, hint: checked ? "Von der Nachtliste nehmen" : "Auf die Nachtliste setzen" };
  if (mine.some((i) => isRunning(i.number))) return { checked, enabled: false, hint: "Läuft gerade" };
  if (mine.length) return { checked, enabled: false, hint: "Pull Request wartet auf dich" };
  if (refs.length) return { checked, enabled: false, hint: "Alle verknüpften Issues sind geschlossen. Ist noch etwas offen, leg dafür ein Issue an und trag es in PLAN.md ein." };
  return { checked, enabled: true, hint: "Noch kein Issue: Die Factory schreibt zuerst die Spec, du gibst sie frei" };
}

/** Issues, an denen der Haken etwas ändert: nicht, was gerade läuft oder schon als Pull Request bei dir liegt */
const pickable = (issues: OpenIssue[], isRunning: (n: number) => boolean) =>
  issues.filter((i) => !isRunning(i.number) && !["review", "done"].includes(stageOf(i)));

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

export const newIssueText = (step: PlanStep, phase: string) => [
  `Plan-Schritt: ${stepKey(step)}`, ``,
  `${step.text}${phase ? ` (Phase ${phase})` : ""}`, ``,
  `In der Konsole für die Nachtliste ausgewählt. Die Factory schreibt zuerst die Spec und öffnet dafür einen Pull Request.`,
  `Mit dem Merge gibst du sie frei, danach läuft die Umsetzung im Nachtfenster.`, ``,
  SPEC_TAG,
].join("\n");

export type PickDeps = { gh: (args: string[], input?: string) => Promise<string>; label: string; isRunning: (n: number) => boolean };

export async function fetchOpenIssues(gh: PickDeps["gh"], repo: string): Promise<OpenIssue[]> {
  return JSON.parse(await gh(["issue", "list", "-R", repo, "--state", "open", "--json", "number,title,url,body,labels", "--limit", "200"]));
}

/** Setzt oder entfernt den Haken an einem Schritt. Liefert die Meldung für die Konsole und den neuen Stand der offenen Issues. */
export async function setPick(repo: string, plan: Plan, key: string, on: boolean, deps: PickDeps): Promise<{ message: string; open: OpenIssue[] } | { error: string }> {
  const steps = allSteps(plan).filter((s) => stepKey(s) === key);
  if (steps.length !== 1) return { error: steps.length ? `„${key}“ steht mehrfach in PLAN.md` : `„${key}“ steht nicht mehr in PLAN.md` };
  const step = steps[0];
  // Frisch laden: Der Stand aus dem letzten Durchlauf kann eine Minute alt sein, und ein doppeltes Issue wäre ärgerlich
  const open = await fetchOpenIssues(deps.gh, repo);
  const pick = stepPick(plan, step, open, deps.isRunning);
  if (!pick) return { error: `${key} ist schon fertig` };
  if (!pick.enabled) return { error: `${key}: ${pick.hint}` };
  if (pick.checked === on) return { message: on ? `${key} steht schon auf der Nachtliste.` : `${key} steht nicht auf der Nachtliste.`, open };

  const name = step.id || `„${step.text}“`;
  const refs = stepIssues(plan, step, open);
  if (on) await ensureLabel(deps.gh, repo, AUTO_LABEL, "FFC700", "Nachtliste: die Factory arbeitet das Issue im Nachtfenster mit Automatik ab");
  if (!refs.length) {
    await ensureLabel(deps.gh, repo, "factory:spec", "EDEDED", "Factory: schreibt die Spec");
    await ensureLabel(deps.gh, repo, "factory:spec_review", "EDEDED", "Factory: Spec liegt als PR vor, Merge gibt frei");
    const labels = [deps.label, AUTO_LABEL, "factory:new"];
    const phase = plan.phases.find((p) => p.steps.includes(step))?.title ?? "";
    const body = newIssueText(step, phase);
    const url = (await deps.gh(["issue", "create", "-R", repo, "--title", step.text, "--body-file", "-", ...labels.flatMap((l) => ["--label", l])], body)).trim().split("\n").pop()!;
    const number = Number(url.match(/\/issues\/(\d+)$/)?.[1]);
    if (!number) return { error: `Issue angelegt, aber die Antwort von GitHub war unerwartet: ${url.slice(0, 120)}` };
    open.push({ number, title: step.text, url, body, labels: labels.map((l) => ({ name: l })) });
    return { message: `${name}: Issue #${number} angelegt. Die Factory schreibt jetzt die Spec, dein Merge gibt sie frei.`, open };
  }
  const changed: number[] = [];
  for (const i of pickable(refs.map((n) => open.find((i) => i.number === n)).filter((i): i is OpenIssue => !!i), deps.isRunning)) {
    if (on === has(i, AUTO_LABEL) && on === has(i, deps.label)) continue;
    const want = [deps.label, AUTO_LABEL];
    const isWanted = (l: { name: string }) => want.some((w) => w.toLowerCase() === l.name.toLowerCase());
    const present = want.filter((l) => has(i, l));
    if (!on && !present.length) continue;
    // Nur vorhandene Labels entfernen
    await deps.gh(["issue", "edit", String(i.number), "-R", repo, ...(on ? want : present).flatMap((l) => [on ? "--add-label" : "--remove-label", l])]);
    i.labels = i.labels.filter((l) => !isWanted(l)).concat(on ? want.map((l) => ({ name: l })) : []);
    changed.push(i.number);
  }
  const list = changed.map((n) => `#${n}`).join(", ");
  return { message: on ? `${name} steht auf der Nachtliste (${list}).` : `${name} ist von der Nachtliste genommen (${list}).`, open };
}

/** Legt ein Label an, falls es fehlt. Ein vorhandenes bleibt unverändert. */
export async function ensureLabel(gh: PickDeps["gh"], repo: string, name: string, color: string, description: string) {
  try { await gh(["label", "create", name, "-R", repo, "--color", color, "--description", description]); }
  catch (e) { if (!/already exists/i.test(String(e))) throw e; }
}
