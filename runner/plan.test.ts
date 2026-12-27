// Tests für den Abarbeitungsplan (PLAN.md): Parser, Anzeige in der Konsole, Pflicht im Runner.
// Ausführen: node --test runner/plan.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NO_PLAN_TAG, noPlanText, parsePlan, progress } from "./plan.ts";
import { buildPrompt, setFactoryLogin, waitsForPlan, type Config } from "./main.ts";
import { projectView } from "./console.ts";

const PBX = `# Abarbeitungsplan: Praxis-PBX

Kurze Einleitung, wird ignoriert.

## S0 Labor
- [x] L1 Ansible-Grundgerüst
- [x] **L5** Nebenstellen 21–24 und Rufgruppe 20 (ein paar Resttests offen)
  - [ ] Unterpunkt zählt nicht
- [~] L6 Amtsleitung über die FritzBox #14
- [ ] L7b Fax
- [!] L8 Anbindung des Python-Orchestrators (#21)

## S1 Praxis-MVP (aktuell)
- [ ] M1 IVR
* [X] M2 Abarbeitungsliste für die MFA

\`\`\`
- [ ] im Codeblock, kein Schritt
\`\`\`
`;

test("Plan: Titel, Phasen, Status, Issue-Verweise und Schritt-IDs", () => {
  const p = parsePlan(PBX);
  assert.equal(p.title, "Abarbeitungsplan: Praxis-PBX");
  assert.deepEqual(p.phases.map((x) => [x.title, x.current, x.steps.length]), [["S0 Labor", false, 5], ["S1 Praxis-MVP", true, 2]]);
  const s0 = p.phases[0].steps;
  assert.deepEqual(s0.map((s) => s.status), ["done", "done", "doing", "open", "blocked"]);
  assert.deepEqual(s0.map((s) => s.id), ["L1", "L5", "L6", "L7b", "L8"]);
  assert.equal(s0[1].text, "L5 Nebenstellen 21–24 und Rufgruppe 20 (ein paar Resttests offen)");
  assert.equal(s0[2].issue, 14);
  assert.equal(s0[2].text, "L6 Amtsleitung über die FritzBox");
  assert.equal(s0[4].issue, 21);
  assert.equal(p.phases[1].steps[1].status, "done");
  assert.deepEqual(progress(s0), { done: 2, total: 5 });
});

test("Plan: ohne (aktuell) gilt die erste Phase mit offenen Schritten, nur eine Phase ist aktuell", () => {
  const p = parsePlan("## A\n- [x] a\n## B\n- [ ] b\n## C\n- [ ] c\n");
  assert.deepEqual(p.phases.map((x) => x.current), [false, true, false]);
  const q = parsePlan("## A (aktuell)\n- [ ] a\n## B (aktuell)\n- [ ] b\n");
  assert.deepEqual(q.phases.map((x) => x.current), [true, false]);
  const r = parsePlan("- [ ] ohne Phase\n");
  assert.equal(r.phases.length, 1);
  assert.equal(r.phases[0].title, "");
});

test("Konsole: Projektansicht mit Links, Fortschritt der aktuellen Phase und Live-Status", () => {
  const info = { state: "ok" as const, plan: parsePlan(PBX), url: "https://github.com/o/pbx/blob/main/PLAN.md", checkedAt: "" };
  const issues = [{ repo: "o/pbx", number: 21, title: "", url: "", stage: "question" }];
  const v: any = projectView("o/pbx", info, issues, new Set(["o/pbx#14"]));
  assert.equal(v.current, "S1 Praxis-MVP");
  assert.equal(v.planUrl, "https://github.com/o/pbx/blob/main/PLAN.md");
  assert.deepEqual([v.done, v.total], [3, 7]);
  const s0 = v.phases[0].steps;
  assert.equal(s0[2].issueUrl, "https://github.com/o/pbx/issues/14");
  assert.equal(s0[2].live, "Läuft");
  assert.equal(s0[4].live, "Rückfrage");
  assert.equal(s0[4].liveHuman, true);
  assert.equal(s0[0].live, "");
  const missing: any = projectView("o/neu", { state: "missing", checkedAt: "" }, [], new Set());
  assert.equal(missing.state, "missing");
  assert.equal(missing.repoUrl, "https://github.com/o/neu");
});

test("Runner: Issue wartet auf PLAN.md nur, solange der Plan-Hinweis der letzte Factory-Kommentar ist", () => {
  setFactoryLogin("factory-bot");
  const c = (login: string, body: string) => ({ author: { login }, body, createdAt: "2026-12-13T10:00:00Z" });
  const issue = (comments: any[]) => ({ number: 7, title: "T", body: "B", url: "u", labels: [], comments });
  const hint = c("factory-bot", `<!-- software-factory:question -->\n${noPlanText("o/r")}`);
  assert.ok(hint.body.includes(NO_PLAN_TAG));
  assert.equal(waitsForPlan(issue([hint])), true);
  assert.equal(waitsForPlan(issue([hint, c("mensch", "Plan kommt")])), true);
  assert.equal(waitsForPlan(issue([hint, c("factory-bot", "<!-- software-factory:checking -->\nPrüfe")])), false);
  assert.equal(waitsForPlan(issue([c("fremd", NO_PLAN_TAG)])), false); // nur echte Factory-Kommentare zählen
});

test("Prompt: Prüfung ordnet einem Plan-Schritt zu, Umsetzung pflegt PLAN.md im PR", () => {
  const cfg: Config = { repos: [], label: "factory", maxParallel: 1, model: "opus", workflow: "kiro", pollSeconds: 60,
    jobTimeoutMinutes: 90, image: "x", dataDir: mkdtempSync(join(tmpdir(), "sf-")), containerMemory: "3g", maxReworks: 2 };
  const issue = { number: 14, title: "T", body: "B", url: "u", labels: [], comments: [] };
  assert.match(buildPrompt(cfg, "o/r", issue, "check", "new"), /Plan-Schritt/);
  assert.match(buildPrompt(cfg, "o/r", issue, "build", "new"), /`#14`/);
  assert.doesNotMatch(buildPrompt(cfg, "o/r", issue, "accept", "new"), /PLAN\.md/);
});

test("Plan: mehrere Issues am Zeilenende, Markierung für die Automatik", async () => {
  const { projectView } = await import("./console.ts");
  const plan = parsePlan("# P\n## S0 (aktuell)\n- [~] L7c Web-UI #36 #37 #38\n- [ ] L8 Orchestrator #65\n- [x] L1 Fertig #1\n");
  const s = plan.phases[0].steps;
  assert.equal(s[0].text, "L7c Web-UI");
  assert.equal(s[0].issue, 38);
  assert.deepEqual(s[0].issues, [36, 37, 38]);
  assert.equal(s[1].issues, undefined);
  const issues = [
    { repo: "o/pbx", number: 37, title: "", url: "", stage: "working", auto: true },
    { repo: "o/pbx", number: 1, title: "", url: "", stage: "done", auto: true },
  ];
  const v: any = projectView("o/pbx", { state: "ok", plan, checkedAt: "" }, issues, new Set());
  const st = v.phases[0].steps;
  assert.equal(st[0].auto, true, "ein verknüpftes Issue mit Label auto genügt");
  assert.deepEqual(st[0].refs.map((r: any) => r.number), [36, 37, 38]);
  assert.equal(st[1].auto, false);
  assert.equal(st[2].auto, false, "fertige Schritte werden nicht markiert");
});

test("Plan: Vorgänger mit (braucht: …) vor den Issue-Verweisen", () => {
  const p = parsePlan("## S0b\n- [x] M1 IVR #10\n- [ ] M2 Ansagen (braucht: M1) #11\n- [ ] M3 Rückruf (braucht: M1, **M2**) #12 #13\n- [ ] M4 ohne Vorgänger (Klammer bleibt)\n");
  const [m1, m2, m3, m4] = p.phases[0].steps;
  assert.equal(m1.needs, undefined);
  assert.deepEqual(m2.needs, ["M1"]);
  assert.equal(m2.text, "M2 Ansagen");
  assert.equal(m2.issue, 11);
  assert.deepEqual(m3.needs, ["M1", "M2"]);
  assert.deepEqual(m3.issues, [12, 13]);
  assert.equal(m4.text, "M4 ohne Vorgänger (Klammer bleibt)");
});
