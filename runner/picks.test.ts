import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parsePlan } from "./plan.ts";
import { SPEC_TAG, stepIssues, waitsFor, type OpenIssue } from "./picks.ts";
import { STATUS, branchFor, buildPrompt, checkSpecFiles, consoleState, needsSpec, setFactoryLogin } from "./main.ts";
import { estimateProgress, phaseDurations } from "./progress.ts";

const PLAN = parsePlan(`# P
## S0 (aktuell)
- [x] L7 AB #21
- [~] L7c AB-Steuerung #36 #37
- [ ] L7d Urlaub (Teil von M6b)
- [~] L8 Orchestrator #65
- [ ] L10 Abschluss
- [!] L11 Blockiert
- [ ] ohne Kennung
## S1
- [ ] M6b Ansagen
`);
const step = (id: string) => PLAN.phases.flatMap((p) => p.steps).find((s) => (s.id || s.text) === id)!;
const issue = (number: number, title: string, body = "", ...labels: string[]): OpenIssue => ({ number, title, body, url: `https://github.com/o/r/issues/${number}`, labels: labels.map((name) => ({ name })) });
const none = () => false;

/** GitHub-Ersatz: hält Issues und wendet create/edit an */
function fakeGh(open: OpenIssue[]) {
  const calls: string[][] = [];
  const gh = async (args: string[], input?: string) => {
    calls.push(args);
    if (args[0] === "label") throw new Error("label with name already exists; use `--force`");
    if (args[1] === "list") return JSON.stringify(open);
    if (args[1] === "create") {
      const labels = args.flatMap((a, i) => args[i - 1] === "--label" ? [a] : []);
      open.push(issue(92, args[args.indexOf("--title") + 1], input!, ...labels));
      return "https://github.com/o/r/issues/92\n";
    }
    if (args[1] === "edit") {
      const it = open.find((i) => i.number === Number(args[2]))!;
      args.forEach((a, i) => {
        if (args[i - 1] === "--add-label" && !it.labels.some((l) => l.name === a)) it.labels.push({ name: a });
        if (args[i - 1] === "--remove-label") it.labels = it.labels.filter((l) => l.name !== a);
      });
    }
    return "";
  };
  return { gh, calls };
}
const deps = (gh: any, isRunning: (n: number) => boolean = none) => ({ gh, label: "factory", isRunning });
const labels = (open: OpenIssue[], n: number) => open.find((i) => i.number === n)!.labels.map((l) => l.name).sort();

test("Auswahl: Issues eines Schritts aus PLAN.md und aus offenen Issues, die ihn nennen", () => {
  const open = [
    issue(91, "Urlaub 3/3", "Spec: x/requirements.md (L7d, M6b)"), issue(90, "Urlaub 2/3", "Text\nSpec: x (L7d)"),
    issue(37, "L7d falsch benannt, aber in PLAN.md bei L7c"), issue(78, "Nightly: Fehler", "betrifft L7d"), issue(93, "L10 Abschluss"),
    issue(94, "Egal", "Plan-Schritt: ohne Kennung"),
  ];
  assert.deepEqual(stepIssues(PLAN, step("L7d"), open), [90, 91]);
  assert.deepEqual(stepIssues(PLAN, step("M6b"), open), []);
  assert.deepEqual(stepIssues(PLAN, step("L7c"), open), [36, 37]);
  assert.deepEqual(stepIssues(PLAN, step("L10"), open), [93]);
  assert.deepEqual(stepIssues(PLAN, step("ohne Kennung"), open), [94]);
});

test("Teil-Issues eines Schritts warten aufeinander", () => {
  const open = [issue(36, "a", "", "factory", "factory:review"), issue(37, "b", "", "factory", "auto")];
  assert.equal(waitsFor(PLAN, 37, open, "factory"), 36);
  assert.equal(waitsFor(PLAN, 36, open, "factory"), undefined);
  assert.equal(waitsFor(PLAN, 37, open.slice(1), "factory"), undefined, "36 ist geschlossen");
  assert.equal(waitsFor(PLAN, 37, [issue(36, "a"), open[1]], "factory"), undefined, "36 ist nicht bei der Factory");
});

test("Spec: Pull Request darf nur Spec-Ordner und PLAN.md ändern und das Issue nicht schließen", () => {
  const f = ".kiro/specs/abschluss/requirements.md";
  assert.deepEqual(checkSpecFiles([f, "PLAN.md", ".kiro/specs/abschluss/assets/a.png"], "Gehört zu #92", 92), { path: f });
  const neu = ".DTG-Factory/specs/abschluss/requirements.md";
  assert.deepEqual(checkSpecFiles([neu, "PLAN.md"], "Gehört zu #92", 92), { path: neu });
  assert.match(checkSpecFiles(["PLAN.md"], "", 92).problem!, /keine/);
  assert.match(checkSpecFiles([f, "src/a.ts"], "", 92).problem!, /src\/a\.ts/);
  assert.match(checkSpecFiles([f], "Closes #92", 92).problem!, /schließen/);
  assert.equal(checkSpecFiles([f], "Closes #921", 92).problem, undefined);
});

test("Spec: eigener Branch, eigener Prompt, bis zur Freigabe nötig", () => {
  setFactoryLogin("bot");
  const i = { ...issue(92, "L10 Abschluss", SPEC_TAG), comments: [] as any[] };
  assert.equal(needsSpec(i), true);
  i.comments.push({ author: { login: "fremd" }, body: "<!-- software-factory:spec_ok -->", createdAt: "" });
  assert.equal(needsSpec(i), true, "nur die Factory selbst zählt");
  i.comments.push({ author: { login: "bot" }, body: "<!-- software-factory:spec_ok -->\nSpec: x", createdAt: "" });
  assert.equal(needsSpec(i), false);
  assert.equal(branchFor(92, "spec"), "factory/spec-92");
  assert.equal(branchFor(92, "build"), "factory/92");
  const p = buildPrompt({ workflow: "kiro" } as any, "o/r", i, "spec", "new");
  assert.ok(p.includes("Branch: factory/spec-92") && p.includes("Phase: Spec") && p.includes("spec_review"));
  assert.match(p, /auch, wenn CLAUDE\.md/, "Praxis-PBX behält requirements.md dem Menschen vor");
  // Keine neuen Board-Spalten, sonst verlieren vorhandene Karten ihre Zuordnung
  const names = Object.values(STATUS).filter((s) => !s.column).map((s) => s.name);
  for (const s of Object.values(STATUS)) if (s.column) assert.ok(names.includes(s.column));
  const est = estimateProgress({ phase: "spec", elapsedSeconds: 60, stats: phaseDurations("") });
  assert.deepEqual(est.phases.map((x) => x.key), ["spec"]);
});

test("Runner: Spec wartet auf Freigabe, danach startet die Prüfung von selbst, auch ohne Label auto", async () => {
  const { tick } = await import("./main.ts");
  setFactoryLogin("bot");
  const cfg = () => ({ repos: ["o/r"], label: "factory", maxParallel: 2, model: "opus", workflow: "kiro", pollSeconds: 60, jobTimeoutMinutes: 90, image: "x",
    dataDir: mkdtempSync(join(tmpdir(), "sf-tick-")), containerMemory: "3g", maxReworks: 2, automation: { mode: "auto" } }) as any;
  const it = { ...issue(92, "L10 Abschluss", SPEC_TAG, "factory", "factory:new"), comments: [] as any[] };
  let merged = false;
  const ran: string[][] = [];
  const saved = (globalThis as any).Bun;
  (globalThis as any).Bun = { spawn(cmd: string[], opts: any) {
    ran.push(cmd);
    const a = cmd.join(" ");
    let out = "", code = 0;
    if (a.includes("contents/PLAN.md")) out = JSON.stringify({ type: "file", encoding: "utf8", content: "## S\n- [ ] L10 Abschluss\n" });
    else if (a.includes("contents/.factory") || a.includes("/branches/")) code = 1;
    else if (a.startsWith("gh issue list") && a.includes("--state open")) out = JSON.stringify([it]);
    else if (a.startsWith("gh issue list")) out = "[]";
    else if (a.startsWith("gh pr list")) out = merged && a.includes("factory/spec-92 --state merged") ? '[{"number":5,"url":"u5","state":"MERGED"}]' : "[]";
    else if (a.startsWith("gh pr view")) out = JSON.stringify({ files: [{ path: ".kiro/specs/abschluss/requirements.md" }, { path: "PLAN.md" }], body: "Gehört zu #92" });
    else if (a.startsWith("gh issue edit")) cmd.forEach((x, i) => {
      if (cmd[i - 1] === "--remove-label") it.labels = it.labels.filter((l) => l.name !== x);
      if (cmd[i - 1] === "--add-label") it.labels = it.labels.filter((l) => l.name !== x).concat({ name: x });
    });
    return { stdout: new Blob([out]).stream(), stderr: new Blob([code ? "HTTP 404" : ""]).stream(), kill() {},
      exited: (async () => { if (a.startsWith("gh issue comment")) it.comments.push({ author: { login: "bot" }, body: await opts.stdin.text(), createdAt: "" }); return code; })() };
  } };
  const jobs = () => ran.filter((c) => c[0] === "docker" && c[1] === "run").map((c) => c.find((x) => x.startsWith("PHASE="))! + " " + c.find((x) => x.startsWith("BRANCH="))! + " " + c.find((x) => x.startsWith("sf.auto="))!);
  const stage = () => it.labels.map((l) => l.name).filter((n) => n.startsWith("factory:"));
  try {
    await tick(cfg());
    assert.deepEqual(jobs(), ["PHASE=spec BRANCH=factory/spec-92 sf.auto=0"]);
    assert.deepEqual(stage(), ["factory:spec"]);

    // Spec liegt vor: Ohne Merge passiert auch bei voller Automatik nichts
    it.labels = it.labels.filter((l) => !l.name.startsWith("factory:")).concat({ name: "factory:spec_review" });
    ran.length = 0;
    await tick(cfg());
    assert.deepEqual([jobs(), stage()], [[], ["factory:spec_review"]]);

    merged = true;
    await tick(cfg());
    assert.deepEqual(jobs(), ["PHASE=check BRANCH=factory/92 sf.auto=1"]);
    assert.match(it.comments.at(-1).body, /spec_ok -->[\s\S]*^Spec: \.kiro\/specs\/abschluss\/requirements\.md$/m);
  } finally { (globalThis as any).Bun = saved; consoleState.plans.clear(); consoleState.issues.clear(); consoleState.openIssues.clear(); }
});

test("Vorgänger: wartet, bis die Issues des Vorgängers geschlossen oder der Schritt abgehakt ist", async () => {
  const { unmetNeeds, waitText } = await import("./picks.ts");
  const { parsePlan } = await import("./plan.ts");
  const plan = parsePlan("## S\n- [~] M1 Basis #10\n- [ ] M2 Aufbau (braucht: M1, M9, X5) #11\n- [x] M9 fertig\n- [ ] M5 ohne Issue\n- [ ] M6 (braucht: M5) #12\n");
  const issue = (n: number) => ({ number: n, title: "", url: "", body: "", labels: [{ name: "factory" }] });
  // M1 noch offen, M9 abgehakt, X5 unbekannt
  assert.deepEqual(unmetNeeds(plan, 11, [issue(10), issue(11)]), [{ id: "M1", issues: [10] }]);
  // #10 geschlossen: kein Vorgänger mehr offen
  assert.deepEqual(unmetNeeds(plan, 11, [issue(11)]), []);
  // Vorgänger ohne Issue und ohne Haken bleibt offen
  assert.deepEqual(unmetNeeds(plan, 12, [issue(12)]), [{ id: "M5", issues: [] }]);
  // Ohne geladene Issues oder ohne Plan hält nichts an
  assert.deepEqual(unmetNeeds(plan, 11, undefined), []);
  assert.deepEqual(unmetNeeds(undefined, 11, []), []);
  assert.match(waitText([{ id: "M1", issues: [10] }, { id: "M5", issues: [] }]), /M1 \(#10\), M5 \(noch ohne Issue\)/);
});
