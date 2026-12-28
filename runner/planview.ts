// Software Factory – Was die Startseite der Konsole zeigt: Blöcke im Baum, „Du bist dran“, was als Nächstes startet
import { STATUS, type ConsoleIssue, type PlanInfo } from "./main.ts";
import { PLAN_FILE, type PlanStep } from "./plan.ts";
import { stepIssues, stepKey, stepOf, unmetNeeds, waitsFor, type OpenIssue } from "./picks.ts";
import { DISPATCH_STALE_HOURS, ancestors, byPriority, type Dispatch, type Flag } from "./schedule.ts";
import { isAutoMergeJob } from "./automerge.ts";
import { LEAD_NAME } from "./lead.ts";
import { TEAM } from "./team.ts";
import { layoutTree } from "./tree.ts";

export type Job = { repo: string; issue: number; phase: string; percent?: number | null };
const PHASE: Record<string, string> = { spec: "Spec", check: "Prüfung", design: "Design", build: "Umsetzung", accept: "Abnahme" };

/** Ein frisch ausgewählter Schritt steht kurz auf „Neu“, bis der Runner mit der Spec anfängt */
export const stageName = (i: ConsoleIssue) => i.stage === "new" && i.needsSpec ? "Spec folgt" : STATUS[i.stage]?.name ?? i.stage;

/** Kurztext am Block und Satz im Seitenfeld je Stand */
const STAND: Record<string, [string, string]> = {
  new: ["bereit", "Bereit zur Prüfung."],
  spec: ["Spec entsteht", "Die Factory schreibt die Spec, sobald ein Platz frei ist."],
  spec_review: ["Spec-Freigabe", "Die Spec liegt als Pull Request vor und wartet auf Freigabe."],
  checking: ["wartet auf Platz", "Die Prüfung wurde unterbrochen und startet neu, sobald ein Platz frei ist."],
  question: ["Rückfrage", "Die Factory hat eine Rückfrage gestellt."],
  rejected: ["abgelehnt", "Die Prüfung hat die Spec abgelehnt. Der Grund steht im Issue."],
  approved: ["geprüft", "Geprüft, wartet auf einen freien Platz fürs Design."],
  designing: ["wartet auf Platz", "Das Design wurde unterbrochen und startet neu, sobald ein Platz frei ist."],
  design_review: ["Design-Freigabe", "Das Design wartet auf deine Freigabe (Label design-ok)."],
  designed: ["Design steht", "Bereit zum Bau."],
  working: ["wartet auf Platz", "Wird nachgebessert oder fortgesetzt, sobald ein Platz frei ist."],
  accepting: ["vor Abnahme", "Gebaut. Die Abnahme startet, sobald ein Platz frei ist."],
  review: ["wartet auf Merge", "Abnahme bestanden oder entschieden, der Pull Request wartet auf den Merge."],
  failed: ["fehlgeschlagen", "Der letzte Lauf ist gescheitert. Der Grund steht im Issue."],
};
/** Hier geht es ohne eine Antwort oder Freigabe nicht weiter */
export const STUCK = new Set(["question", "spec_review", "rejected", "design_review", "review", "failed"]);

type Ctx = {
  repo: string; info?: PlanInfo; issues: ConsoleIssue[]; jobs: Job[]; open?: OpenIssue[]; flags: Flag[]; dispatch?: Dispatch | null;
  mergeJobs: Set<string>; label: string;
};

/** Startseite je Projekt: Baum mit allem, was ein Block und sein Seitenfeld zeigen */
export function treeView(c: Ctx) {
  const repoUrl = `https://github.com/${c.repo}`, plan = c.info?.state === "ok" ? c.info.plan : undefined;
  const base = { repo: c.repo, repoUrl, planUrl: c.info?.url ?? `${repoUrl}/blob/HEAD/${PLAN_FILE}` };
  if (!plan) return { ...base, state: c.info?.state ?? "error", error: c.info?.error ?? "", title: "", tree: null };
  if (!c.open) return { ...base, state: "error", error: "Issues noch nicht geladen", title: plan.title, tree: null };
  const open = c.open, tree = layoutTree(plan, open), steps = plan.phases.flatMap((p) => p.steps);
  const urgent = new Set<string>();
  const flagged = new Map(c.flags.map((f) => [f.step, f]));
  for (const s of steps) if (flagged.has(stepKey(s))) for (const x of [s, ...ancestors(plan, s)]) urgent.add(stepKey(x));
  const blocks = tree.nodes.map((n) => {
    const step = steps.find((s) => stepKey(s) === n.key)!;
    return { ...n, ...describe(c, step, open, n.needs), id: step.id, title: titleOf(step), name: nameOf(step), flag: flagged.has(n.key), due: flagged.get(n.key)?.due ?? "", urgent: urgent.has(n.key),
      pull: ancestors(plan, step).map(stepKey).filter((k) => tree.nodes.some((x) => x.key === k)) };
  });
  return { ...base, state: "ok", error: "", title: plan.title, tree: { ...tree, nodes: blocks } };
}

const titleOf = (s: PlanStep) => (s.id ? s.text.slice(s.id.length).trim() : s.text);
/** Kurztitel am Block: bis zum Doppelpunkt und ohne Klammern. Der ganze Text steht im Seitenfeld. */
const nameOf = (s: PlanStep) => titleOf(s).replace(/\s*\([^)]*\)/g, "").split(/:\s/)[0].trim() || titleOf(s);

function describe(c: Ctx, step: PlanStep, open: OpenIssue[], needs: string[]) {
  const plan = c.info!.plan!, refs = stepIssues(plan, step, open);
  const live = refs.map((n) => open.find((i) => i.number === n)).filter((i): i is OpenIssue => !!i);
  const mine = live.map((i) => c.issues.find((x) => x.number === i.number)).filter((i): i is ConsoleIssue => !!i && i.stage !== "done");
  const job = c.jobs.find((j) => refs.includes(j.issue));
  const jobs = mine.map((i) => i.number);
  const common = {
    refs: live.map((i) => ({ number: i.number, url: i.url || `https://github.com/${c.repo}/issues/${i.number}`, title: i.title })),
    mergeJobs: jobs, mergeAuto: jobs.length > 0 && jobs.every((n) => isAutoMergeJob(c.mergeJobs, c.repo, n)),
  };
  if (job) return { ...common, kind: "run", short: (PHASE[job.phase] ?? job.phase) + (job.percent != null ? `, ${job.percent} %` : ""), stand: `Läuft gerade: ${job.phase in TEAM ? `${TEAM[job.phase as keyof typeof TEAM]}, ` : ""}${PHASE[job.phase] ?? job.phase} von #${job.issue}.` };
  const stuck = mine.find((i) => STUCK.has(i.stage)), cur = stuck ?? mine[0];
  if (needs.length && (!cur || ["new", "rejected"].includes(cur.stage))) {
    return { ...common, kind: "wait", short: `nach ${needs.slice(0, 2).join(", ")}${needs.length > 2 ? " …" : ""}`, stand: cur ? "Startet von selbst, sobald die Vorgänger fertig sind." : "Noch nicht gestartet." };
  }
  if (step.status === "blocked") return { ...common, kind: "stuck", short: "blockiert", stand: `In ${PLAN_FILE} als blockiert markiert.` };
  if (!live.length) return { ...common, kind: "idle", short: "noch ohne Issue", stand: `${LEAD_NAME} legt das Issue an, wenn der Schritt an der Reihe ist.` };
  if (!cur) {
    const stage = live.flatMap((i) => i.labels).map((l) => l.name).find((n) => n.startsWith("factory:"))?.slice("factory:".length) ?? "";
    return { ...common, kind: "idle", short: stage && stage !== "new" ? "pausiert" : "nicht vorgemerkt", stand: `${stage && stage !== "new" && STATUS[stage] ? `Stand: ${STATUS[stage].name}. ` : ""}Gerade nicht für die Factory vorgemerkt (Label ${c.label} fehlt).` };
  }
  const [short, stand] = cur.stage === "new" && cur.needsSpec ? ["Spec folgt", "Die Factory schreibt zuerst die Spec."] : STAND[cur.stage] ?? [stageName(cur), stageName(cur)];
  return { ...common, kind: stuck ? "stuck" : "ready", short, stand: stand + (cur.mergeNote ? ` Automerge wartet: ${cur.mergeNote}` : "") };
}

/** Bereite Issues in der Reihenfolge, in der sie die nächsten freien Plätze bekommen */
export function nextUp(c: Ctx, limit = 4) {
  const plan = c.info?.plan, open = c.open;
  if (!plan || !open) return [];
  const ready = open.filter((o) => {
    const i = c.issues.find((x) => x.number === o.number);
    return i && i.stage !== "done" && !STUCK.has(i.stage) && !c.jobs.some((j) => j.issue === o.number)
      && !(i.stage === "new" && (unmetNeeds(plan, o.number, open).length || waitsFor(plan, o.number, open, c.label)));
  });
  return byPriority(ready, { plan, open, flags: c.flags, order: c.dispatch?.order ?? [] }).slice(0, limit)
    .map((i) => ({ number: i.number, url: i.url, title: i.title, step: stepOf(plan, i.number, open)?.id ?? "" }));
}

// ---------- Du bist dran ----------

/** So lange hat der Projektleiter Zeit, bevor eine stockende Aufgabe beim Menschen erscheint */
export const ESCALATE_HOURS = 24;
export type Turn = { text: string; why: string; url: string; since?: string };

/**
 * Was der Mensch entscheiden muss. `lead`: Der Projektleiter ist in diesem Repo zuständig, dann gehen Rückfragen, Ablehnungen,
 * Fehlschläge und Spec-Freigaben zuerst an ihn und erscheinen hier erst nach 24 Stunden. `mergeOn`: Automerge ist im Betrieb an.
 */
export function yourTurn(c: Ctx & { lead: boolean; mergeOn: boolean }, now = Date.now()): { turns: Turn[]; withLead: number } {
  const turns: Turn[] = [], plan = c.info?.plan;
  let withLead = 0;
  for (const q of c.dispatch?.questions ?? []) turns.push({ text: q, why: `Frage von ${LEAD_NAME}`, url: c.dispatch!.url });
  for (const i of c.issues) {
    if (!STUCK.has(i.stage) || c.jobs.some((j) => j.issue === i.number)) continue;
    // Wartet nur auf Vorgänger: läuft von selbst weiter
    if (i.stage === "rejected" && unmetNeeds(plan, i.number, c.open).length) continue;
    const item = (why: string) => turns.push({ text: `#${i.number} ${i.title}`, why, url: i.url, since: i.since });
    if (i.stage === "design_review") { item("Design freigeben: Label design-ok setzen oder im Issue kommentieren"); continue; }
    if (i.stage === "review") {
      if (!c.mergeOn || !isAutoMergeJob(c.mergeJobs, c.repo, i.number)) item("Pull Request prüfen und mergen");
      else if (i.mergeNote) item(`Automerge wartet: ${i.mergeNote.replace(/`/g, "")}`);
      continue;
    }
    const hours = i.since ? (now - Date.parse(i.since)) / 3600_000 : 0;
    if (c.lead && hours < ESCALATE_HOURS) { withLead++; continue; }
    item(`${stageName(i)}${c.lead ? `, liegt seit über ${ESCALATE_HOURS} Stunden bei ${LEAD_NAME}` : ""}`);
  }
  if (c.lead && c.dispatch !== undefined) {
    const age = c.dispatch ? (now - Date.parse(c.dispatch.updatedAt)) / 3600_000 : Infinity;
    if (age > DISPATCH_STALE_HOURS) turns.push({
      text: c.dispatch ? `${LEAD_NAME} meldet sich nicht` : `${LEAD_NAME} hat noch keinen Einsatzplan geschrieben`,
      why: c.dispatch ? `Letzter Einsatzplan vor ${Math.round(age)} Stunden. Freigegebenes läuft weiter.` : "Freigegebenes läuft trotzdem, in der Reihenfolge des Plans.", url: c.dispatch?.url ?? "",
    });
  }
  return { turns, withLead };
}
