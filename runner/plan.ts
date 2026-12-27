// Software Factory – Abarbeitungsplan
// Jedes angebundene Repo hat im Hauptverzeichnis eine PLAN.md. Ohne sie nimmt die Factory dort keine neuen Issues an.
// Format (normales Markdown, auf GitHub lesbar):
//
//   # Abarbeitungsplan: Praxis-PBX
//   ## S0 Labor
//   - [x] L1 Ansible-Grundgerüst
//   - [~] L6 Amtsleitung über die FritzBox #14
//   ## S1 Praxis-MVP (aktuell)
//   - [ ] M1 IVR
//
// [x] fertig, [~] in Arbeit, [ ] offen, [!] blockiert. "#14" am Zeilenende verknüpft den Schritt mit Issue 14 (mehrere: "#14 #15").
// "(braucht: M1, M5c)" vor den Issue-Verweisen nennt Schritte, die vorher fertig sein müssen. Die Factory prüft den Schritt
// erst, wenn sie gemergt sind (siehe unmetNeeds in picks.ts), statt ihn mangels Vorgänger abzulehnen.
// "(aktuell)" an einer Phase markiert, wo das Projekt steht. Fehlt die Markierung, gilt die erste Phase mit offenen Schritten.

export const PLAN_FILE = "PLAN.md";

export type StepStatus = "done" | "doing" | "open" | "blocked";
export type PlanStep = { id: string; text: string; status: StepStatus; issue?: number; issues?: number[]; needs?: string[] };
export type PlanPhase = { title: string; current: boolean; steps: PlanStep[] };
export type Plan = { title: string; phases: PlanPhase[] };

const MARKS: Record<string, StepStatus> = { x: "done", X: "done", "~": "doing", " ": "open", "!": "blocked" };
const CURRENT_RE = /\s*\((aktuell|current)\)\s*$/i;
const NEEDS_RE = /\s*\((?:braucht|needs)\s*:?\s*([^)]+)\)\s*$/i;

export function parsePlan(md: string): Plan {
  const plan: Plan = { title: "", phases: [] };
  let phase: PlanPhase | null = null;
  let inCode = false;
  for (const raw of md.replace(/\r/g, "").split("\n")) {
    if (/^\s*(```|~~~)/.test(raw)) { inCode = !inCode; continue; }
    if (inCode) continue;
    const h1 = raw.match(/^#\s+(.+?)\s*#*\s*$/);
    if (h1 && !plan.title) { plan.title = h1[1]; continue; }
    const h2 = raw.match(/^##\s+(.+?)\s*#*\s*$/);
    if (h2) {
      const current = CURRENT_RE.test(h2[1]);
      phase = { title: h2[1].replace(CURRENT_RE, ""), current, steps: [] };
      plan.phases.push(phase);
      continue;
    }
    // Nur Schritte auf oberster Ebene; eingerückte Unterpunkte sind Notizen
    const item = raw.match(/^[-*+]\s+\[([ xX~!])\]\s+(.+?)\s*$/);
    if (!item) continue;
    if (!phase) { phase = { title: "", current: false, steps: [] }; plan.phases.push(phase); }
    let text = item[2];
    // Ein oder mehrere Issues am Zeilenende: "#36 #37 #38". `issue` ist das letzte (wie bisher), `issues` alle.
    let issue: number | undefined;
    const issues: number[] = [];
    let ref: RegExpMatchArray | null;
    while ((ref = text.match(/\s\(?#(\d{1,7})\)?$/))) { issues.unshift(Number(ref[1])); text = text.slice(0, ref.index).trimEnd(); }
    if (issues.length) issue = issues[issues.length - 1];
    // Vorgänger: "(braucht: M1, M5c)" bzw. "(needs: M1)" am Ende des Texts
    let needs: string[] = [];
    const dep = text.match(NEEDS_RE);
    if (dep) {
      needs = dep[1].split(/[,;\s]+/).map((x) => x.replace(/\*\*/g, "").trim()).filter((x) => /^[A-Z]{1,3}\d{1,3}[a-z]?$/.test(x));
      text = text.slice(0, dep.index).trimEnd();
    }
    const id = text.match(/^\*{0,2}([A-Z]{1,3}\d{1,3}[a-z]?)\b/)?.[1] ?? "";
    phase.steps.push({ id, text: text.replace(/\*\*/g, ""), status: MARKS[item[1]], issue, ...(issues.length > 1 ? { issues } : {}), ...(needs.length ? { needs } : {}) });
  }
  plan.phases = plan.phases.filter((p) => p.steps.length || p.title);
  if (!plan.phases.some((p) => p.current)) {
    const next = plan.phases.find((p) => p.steps.some((s) => s.status !== "done"));
    if (next) next.current = true;
  }
  if (plan.phases.filter((p) => p.current).length > 1) {
    let seen = false; // nur die erste markierte Phase zählt
    for (const p of plan.phases) { if (p.current && seen) p.current = false; else if (p.current) seen = true; }
  }
  return plan;
}

export const progress = (steps: PlanStep[]) => ({ done: steps.filter((s) => s.status === "done").length, total: steps.length });

/** Kommentar, mit dem die Factory ein neues Issue anhält, solange PLAN.md fehlt */
export const NO_PLAN_TAG = "<!-- software-factory-noplan -->";
export const noPlanText = (repo: string) => [
  NO_PLAN_TAG,
  `In \`${repo}\` gibt es noch keinen Abarbeitungsplan. Die Factory nimmt hier erst Issues an, wenn \`${PLAN_FILE}\` im Hauptverzeichnis liegt.`,
  ``,
  `Beispiel:`,
  "```markdown",
  `# Abarbeitungsplan: Projektname`,
  `## S1 MVP (aktuell)`,
  `- [x] M1 Erster Schritt`,
  `- [~] M2 Zweiter Schritt #${"<issue>"}`,
  `- [ ] M3 Dritter Schritt (braucht: M2)`,
  "```",
  `\`[x]\` fertig, \`[~]\` in Arbeit, \`[ ]\` offen, \`[!]\` blockiert. \`(braucht: M2)\` lässt einen Schritt warten, bis M2 gemergt ist. Sobald die Datei da ist, geht es hier von selbst weiter.`,
].join("\n");
