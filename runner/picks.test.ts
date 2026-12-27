import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parsePlan } from "./plan.ts";
import { SPEC_TAG, setPick, stepIssues, stepPick, waitsFor, type OpenIssue } from "./picks.ts";
import { STATUS, branchFor, buildPrompt, checkSpecFiles, consoleState, needsSpec, setFactoryLogin } from "./main.ts";
import { handler, nightList, projectView } from "./console.ts";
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

test("Auswahl: Checkbox nur, wo ein Haken etwas bewirkt", () => {
  const p = (id: string, open?: OpenIssue[], run: (n: number) => boolean = none) => stepPick(PLAN, step(id), open, run);
  assert.equal(p("L7", []), null);
  assert.equal(p("L10")!.enabled, false, "Issues noch nicht geladen");
  assert.deepEqual([p("L10", [])!.checked, p("L10", [])!.enabled], [false, true]);
  assert.equal(p("L11", [])!.enabled, false);
  assert.match(p("L8", [])!.hint, /geschlossen/);
  assert.equal(p("L8", [issue(65, "x", "", "factory", "auto", "factory:review")])!.enabled, false);
  assert.deepEqual(p("L8", [issue(65, "x", "", "factory", "auto")], () => true), { checked: true, enabled: false, hint: "Läuft gerade" });
  assert.equal(p("L7c", [issue(36, "a", "", "auto"), issue(37, "b")])!.checked, false, "nur teilweise gewählt");
});

test("Auswahl: Haken setzt factory und auto, Haken weg entfernt beide und lässt den Stand stehen", async () => {
  const open = [issue(36, "a", "", "factory", "factory:approved"), issue(37, "b")];
  const { gh, calls } = fakeGh(open);
  const on: any = await setPick("o/r", PLAN, "L7c", true, deps(gh));
  assert.match(on.message, /#36, #37/);
  assert.deepEqual(labels(open, 36), ["auto", "factory", "factory:approved"]);
  assert.deepEqual(labels(open, 37), ["auto", "factory"]);
  assert.ok(!calls.some((c) => c[1] === "create" && c[0] === "issue"));
  await setPick("o/r", PLAN, "L7c", false, deps(gh));
  assert.deepEqual(labels(open, 36), ["factory:approved"], "ohne factory läuft es nicht tagsüber los");
  assert.deepEqual(labels(open, 37), []);
});

test("Auswahl: laufendes Teil-Issue bleibt unberührt", async () => {
  const open = [issue(36, "a", "", "factory", "factory:working"), issue(37, "b")];
  const { gh } = fakeGh(open);
  await setPick("o/r", PLAN, "L7c", true, deps(gh, (n) => n === 36));
  assert.deepEqual(labels(open, 36), ["factory", "factory:working"]);
  assert.deepEqual(labels(open, 37), ["auto", "factory"]);
});

test("Auswahl: Schritt ohne Issue bekommt genau eines, mit Auftrag für die Spec", async () => {
  const open: OpenIssue[] = [];
  const { gh, calls } = fakeGh(open);
  const r: any = await setPick("o/r", PLAN, "L10", true, deps(gh));
  assert.match(r.message, /#92/);
  assert.deepEqual(labels(open, 92), ["auto", "factory", "factory:new"]);
  assert.ok(open[0].body.startsWith("Plan-Schritt: L10\n") && open[0].body.includes(SPEC_TAG));
  await setPick("o/r", PLAN, "L10", true, deps(gh));
  await setPick("o/r", PLAN, "L10", false, deps(gh));
  await setPick("o/r", PLAN, "L10", true, deps(gh));
  assert.equal(calls.filter((c) => c[0] === "issue" && c[1] === "create").length, 1);
  assert.deepEqual(labels(open, 92), ["auto", "factory", "factory:new"]);
});

test("Auswahl: unbekannte, fertige und gesperrte Schritte ändern nichts", async () => {
  for (const key of ["X9", "L7", "L8", "L11"]) {
    const { gh, calls } = fakeGh([]);
    assert.ok("error" in await setPick("o/r", PLAN, key, true, deps(gh)), key);
    assert.ok(calls.every((c) => c[1] === "list"), key);
  }
});

test("Nachtliste: Teil-Issues eines Schritts warten aufeinander", () => {
  const open = [issue(36, "a", "", "factory", "factory:review"), issue(37, "b", "", "factory", "auto")];
  assert.equal(waitsFor(PLAN, 37, open, "factory"), 36);
  assert.equal(waitsFor(PLAN, 36, open, "factory"), undefined);
  assert.equal(waitsFor(PLAN, 37, open.slice(1), "factory"), undefined, "36 ist geschlossen");
  assert.equal(waitsFor(PLAN, 37, [issue(36, "a"), open[1]], "factory"), undefined, "36 ist nicht bei der Factory");
  const list = nightList([{ repo: "o/r", number: 37, title: "b", url: "", stage: "new", auto: true }], new Map([["o/r", { state: "ok", plan: PLAN, checkedAt: "" }]]) as any, new Set(), new Map([["o/r", open]]));
  assert.equal(list[0].waitsFor, 36);
  assert.equal(list[0].step!.id, "L7c");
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

test("Konsole: Plan zeigt Checkbox-Zustand, Auswahl nur mit Anmeldung, eigenem Kopf und bekanntem Repo", async () => {
  const open = [issue(90, "Urlaub", "Spec: x (L7d)", "factory", "auto")];
  const v: any = projectView("o/r", { state: "ok", plan: PLAN, checkedAt: "" }, [{ repo: "o/r", number: 90, title: "", url: "", stage: "new", auto: true }], new Set(), open);
  const s = v.phases[0].steps;
  assert.equal(s[0].pick, null);
  assert.deepEqual([s[2].pick.checked, s[2].auto, s[2].refs[0].number], [true, true, 90]);

  const dir = mkdtempSync(join(tmpdir(), "sf-pick-")), path = join(dir, "config.json");
  writeFileSync(path, JSON.stringify({ repos: ["o/r"], dataDir: dir, console: { password: "pw", statusToken: "t" } }));
  consoleState.plans.set("o/r", { state: "ok", plan: PLAN, checkedAt: "" });
  const saved = (globalThis as any).Bun, ran: string[][] = [];
  (globalThis as any).Bun = { spawn(cmd: string[]) {
    ran.push(cmd);
    const out = cmd[0] === "gh" && cmd[2] === "list" ? JSON.stringify([issue(93, "L10 Abschluss")]) : "";
    return { stdout: new Blob([out]).stream(), stderr: new Blob([""]).stream(), kill() {}, exited: Promise.resolve(0) };
  } };
  try {
    const post = (body: unknown, headers: Record<string, string>) => handler(path)(new Request("http://x/api/plan/pick", { method: "POST", headers, body: JSON.stringify(body) }));
    const auth = { authorization: "Basic " + btoa("factory:pw") }, own = { ...auth, "x-factory-console": "1" };
    const ok = { repo: "o/r", step: "L10", on: true };
    assert.equal((await post(ok, { "x-factory-console": "1" })).status, 401);
    assert.equal((await post(ok, { authorization: "Bearer t", "x-factory-console": "1" })).status, 401);
    assert.equal((await post(ok, auth)).status, 403);
    assert.equal((await post({ ...ok, repo: "fremd/repo" }, own)).status, 400);
    assert.equal((await post({ ...ok, step: "L7" }, own)).status, 409);
    assert.ok(!ran.some((c) => c[2] === "edit"));
    assert.equal((await post(ok, own)).status, 200);
    assert.deepEqual(ran.find((c) => c[2] === "edit")!.slice(3), ["93", "-R", "o/r", "--add-label", "factory", "--add-label", "auto"]);
    assert.equal(consoleState.issues.get("o/r")![0].auto, true);
  } finally { (globalThis as any).Bun = saved; consoleState.plans.clear(); consoleState.issues.clear(); consoleState.openIssues.clear(); }
});

test("Runner: Spec entsteht außerhalb des Nachtfensters, nach dem Merge wartet die Umsetzung auf die Nacht", async () => {
  const { tick } = await import("./main.ts");
  setFactoryLogin("bot");
  const h = new Date().getHours(), hh = (n: number) => `${String((n + 24) % 24).padStart(2, "0")}:00`;
  const cfg = (extra = {}) => ({ repos: ["o/r"], label: "factory", maxParallel: 2, model: "opus", workflow: "kiro", pollSeconds: 60, jobTimeoutMinutes: 90, image: "x",
    dataDir: mkdtempSync(join(tmpdir(), "sf-tick-")), containerMemory: "3g", maxReworks: 2, automation: { mode: "auto", window: { from: hh(h + 3), to: hh(h + 5) }, ...extra } }) as any;
  const it = { ...issue(92, "L10 Abschluss", SPEC_TAG, "factory", "auto", "factory:new"), comments: [] as any[] };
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

    // Spec liegt vor: Ohne Merge passiert auch bei voller Automatik im Nachtfenster nichts
    it.labels = it.labels.filter((l) => !l.name.startsWith("factory:")).concat({ name: "factory:spec_review" });
    ran.length = 0;
    await tick(cfg({ window: null }));
    assert.deepEqual([jobs(), stage()], [[], ["factory:spec_review"]]);

    merged = true;
    await tick(cfg());
    assert.deepEqual([jobs(), stage()], [[], ["factory:new"]], "freigegeben, wartet auf die Nacht");
    assert.match(it.comments.at(-1).body, /spec_ok -->[\s\S]*^Spec: \.kiro\/specs\/abschluss\/requirements\.md$/m);

    await tick(cfg({ window: null }));
    assert.deepEqual(jobs(), ["PHASE=check BRANCH=factory/92 sf.auto=1"]);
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
