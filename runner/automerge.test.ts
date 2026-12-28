// Tests für Automerge. Ausführen: node --test runner/automerge.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { autoMergeJobs, deployRisk, isAutoMergeJob, mergeDecision, setAutoMergeJobs, type MergePr } from "./automerge.ts";
import { consoleState, setFactoryLogin, tick } from "./main.ts";
import { handler } from "./console.ts";

const PR: MergePr = { number: 5, url: "u5", state: "OPEN", isDraft: false, isCrossRepository: false, baseRefName: "main", headRefOid: "abc1234",
  mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: "", statusCheckRollup: [] };
const tmp = () => mkdtempSync(join(tmpdir(), "sf-merge-"));

test("Auswahl je Job: Vorgabe manuell, kaputte Datei zählt als manuell", () => {
  const dir = tmp();
  assert.equal(autoMergeJobs(dir).size, 0);
  setAutoMergeJobs(dir, "O/r", [7, 8], true);
  assert.equal(isAutoMergeJob(autoMergeJobs(dir), "o/R", 7), true);
  setAutoMergeJobs(dir, "o/r", [7], false);
  assert.deepEqual([...autoMergeJobs(dir)].sort(), ["!o/r#7", "o/r#8"]);
  // Vorgabe des Projekts gilt für Jobs ohne eigene Auswahl
  const on = (n: number, repo = "o/r") => isAutoMergeJob(autoMergeJobs(dir, ["O/R"]), repo, n);
  assert.deepEqual([on(7), on(8), on(9), on(9, "o/x")], [false, true, true, false]);
  setAutoMergeJobs(dir, "o/r", [7], null);
  assert.equal(on(7), true, "vergessene Auswahl: wieder die Vorgabe");
  writeFileSync(join(dir, "automerge.json"), "{kaputt");
  assert.equal(isAutoMergeJob(autoMergeJobs(dir, ["o/r"]), "o/r", 9), false);
});

test("Entscheidung: nur der abgenommene Stand ohne Konflikt und mit grünen Checks", () => {
  const d = (pr: Partial<MergePr> = {}, files = ["src/a.ts", ".factory/setup.json"], sha: string | undefined = "abc1234") => mergeDecision({ ...PR, ...pr }, files, sha, "main").action;
  assert.equal(d(), "merge");
  assert.equal(mergeDecision(PR, [], undefined, "main").action, "hold", "keine Abnahme gespeichert");
  assert.equal(d({ headRefOid: "neu" }), "hold", "Commit nach der Abnahme");
  assert.equal(d({ isDraft: true }), "hold");
  assert.equal(d({ isCrossRepository: true }), "hold");
  assert.equal(d({ state: "CLOSED" }), "hold");
  assert.equal(d({ baseRefName: "anders" }), "hold");
  assert.equal(d({ mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" }), "hold");
  assert.equal(d({ mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN" }), "wait");
  assert.equal(d({ mergeStateStatus: "BLOCKED" }), "hold");
  assert.equal(d({ reviewDecision: "CHANGES_REQUESTED" }), "hold");
  assert.equal(d({ statusCheckRollup: [{ name: "ci", status: "COMPLETED", conclusion: "SUCCESS" }, { context: "x", state: "SUCCESS" }] }), "merge");
  assert.equal(d({ statusCheckRollup: [{ name: "ci", status: "IN_PROGRESS", conclusion: "" }], mergeStateStatus: "BLOCKED" }), "wait");
  assert.equal(d({ statusCheckRollup: [{ name: "ci", status: "COMPLETED", conclusion: "FAILURE" }] }), "hold");
  assert.equal(d({ statusCheckRollup: [{ context: "x", state: "ERROR" }] }), "hold");
  for (const f of [".kiro/specs/x/requirements.md", ".kiro/steering/tech.md", ".DTG-Factory/specs/x/requirements.md", ".DTG-Factory/steering/tech.md", ".github/workflows/ci.yml"]) assert.equal(d({}, [f]), "hold", f);
});

test("Deployment-Risiko: Deployments oder ein passender Workflow halten den Merge an", async () => {
  const fake = (deployments: unknown[], flows?: Record<string, string>) => async (args: string[]) => {
    const p = args[1];
    if (p.includes("/deployments")) return JSON.stringify(deployments);
    if (p.endsWith("/.github/workflows")) {
      if (!flows) throw new Error("gh: Not Found (HTTP 404)");
      return JSON.stringify(Object.keys(flows).map((name) => ({ type: "file", name, path: `.github/workflows/${name}` })));
    }
    return JSON.stringify({ content: Buffer.from(flows![p.split("/").pop()!]).toString("base64") });
  };
  assert.equal(await deployRisk(fake([]), "o/r"), null);
  assert.equal(await deployRisk(fake([], { "ci.yml": "run: npm test" }), "o/r"), null);
  assert.match((await deployRisk(fake([{}]), "o/r"))!, /Deployments/);
  assert.match((await deployRisk(fake([], { "ci.yml": "run: npm test", "prod.yml": "run: rsync -a . host:" }), "o/r"))!, /prod\.yml/);
  await assert.rejects(deployRisk(async () => { throw new Error("HTTP 502"); }, "o/r"));
});

test("Runner: mergt nur, wenn beide Schalter auf Auto stehen, und meldet einen Halt genau einmal", async () => {
  setFactoryLogin("bot");
  const dir = tmp();
  mkdirSync(join(dir, "state"));
  const state = (s: object) => writeFileSync(join(dir, "state", "o__r__7.json"), JSON.stringify(s));
  const cfg = (a = {}) => ({ repos: ["o/r"], label: "factory", maxParallel: 2, model: "opus", workflow: "kiro", pollSeconds: 60, jobTimeoutMinutes: 90, image: "x",
    dataDir: dir, containerMemory: "3g", maxReworks: 2, automation: { mode: "auto", merge: "auto", ...a } }) as any;
  const review = { author: { login: "bot" }, body: "<!-- software-factory:review:accept -->\nok", createdAt: "" };
  const it = (n: number) => ({ number: n, title: "t" + n, body: "", url: "u" + n, labels: ["factory", "factory:review"].map((name) => ({ name })), comments: [review] as any[] });
  let issues = [it(7)], pr = { ...PR }, mergeFails = false, late: any[] = [];
  let merged: string[][] = [], notes: string[] = [];
  const saved = (globalThis as any).Bun;
  (globalThis as any).Bun = { spawn(cmd: string[], opts: any) {
    const a = cmd.join(" ");
    let out = "", err = "";
    if (a.includes("contents/PLAN.md")) out = JSON.stringify({ type: "file", encoding: "utf8", content: "## S\n- [ ] L1 #7\n" });
    else if (a.includes("contents/")) err = "HTTP 404";
    else if (a.includes("/deployments")) out = "[]";
    else if (a === "gh api repos/o/r") out = '{"default_branch":"main","allow_merge_commit":true}';
    else if (a.startsWith("gh issue list") && a.includes("--state open")) out = JSON.stringify(issues);
    else if (a.startsWith("gh issue list")) out = "[]";
    else if (a.startsWith("gh issue view")) out = JSON.stringify({ labels: issues[0].labels, comments: [...issues[0].comments, ...late] });
    else if (a.startsWith("gh pr list")) out = a.includes("--state open") ? JSON.stringify([{ number: 5, url: "u5", state: "OPEN" }]) : "[]";
    else if (a.startsWith("gh pr view")) out = JSON.stringify(pr);
    else if (a.startsWith("gh pr diff")) out = "src/a.ts\n";
    else if (a.startsWith("gh pr merge")) { if (mergeFails) err = "HTTP 403: Resource not accessible"; else merged.push(cmd); }
    return { stdout: new Blob([out]).stream(), stderr: new Blob([err]).stream(), kill() {},
      exited: (async () => { if (a.startsWith("gh pr comment")) notes.push(await opts.stdin.text()); return err ? 1 : 0; })() };
  } };
  const go = async (a = {}) => { merged = []; notes = []; await tick(cfg(a)); return [merged.length, notes.length]; };
  try {
    state({ acceptedSha: "abc1234" });
    assert.deepEqual(await go(), [0, 0], "Job steht auf Review");
    setAutoMergeJobs(dir, "o/r", [7], true);
    assert.deepEqual(await go({ merge: "approve" }), [0, 0], "Betrieb hat Vorrang");
    assert.deepEqual(await go({ merge: undefined }), [0, 0], "Config von vor dem Update");
    assert.deepEqual(await go({ paused: true }), [0, 0], "Not-Aus");
    late = [{ author: { login: "bot" }, body: "Bitte noch ändern", createdAt: "" }];
    assert.deepEqual(await go(), [0, 0], "Kommentar kam während des Durchlaufs");
    late = [];

    pr = { ...PR, mergeable: "CONFLICTING" };
    state({ acceptedSha: "abc1234", merges: 3 });
    assert.deepEqual(await go(), [0, 1], "dreimal selbst versucht, jetzt der Mensch");
    assert.match(notes[0], /wartet auf dich[\s\S]*Konflikte/);
    assert.match(consoleState.issues.get("o/r")![0].mergeNote!, /Konflikte/);
    assert.deepEqual(await go(), [0, 0], "derselbe Grund wird nicht wiederholt");
    pr = { ...PR }; mergeFails = true;
    assert.deepEqual(await go(), [0, 1]);
    assert.match(notes[0], /GitHub hat den Merge abgelehnt/);
    mergeFails = false;

    assert.deepEqual(await go(), [1, 1]);
    assert.deepEqual(merged[0], ["gh", "pr", "merge", "5", "-R", "o/r", "--merge", "--match-head-commit", "abc1234"]);
    assert.match(notes[0], /Automatisch gemergt/);

    issues = [it(7), it(8)];
    setAutoMergeJobs(dir, "o/r", [8], true);
    writeFileSync(join(dir, "state", "o__r__8.json"), JSON.stringify({ acceptedSha: "abc1234" }));
    assert.equal((await go())[0], 1, "höchstens ein Merge je Durchlauf");
  } finally { (globalThis as any).Bun = saved; consoleState.plans.clear(); consoleState.issues.clear(); consoleState.openIssues.clear(); }
});

test("Konsole: Merge-Auswahl nur mit eigenem Kopf und für Aufgaben der Factory, Hinweis auf den Vorrang", async () => {
  const dir = tmp(), path = join(dir, "config.json");
  writeFileSync(path, JSON.stringify({ repos: ["o/r"], dataDir: dir, console: { password: "pw" } }));
  consoleState.issues.set("o/r", [{ repo: "o/r", number: 7, title: "", url: "", stage: "review", }]);
  try {
    const post = (body: unknown, h: Record<string, string> = { "x-factory-console": "1" }) => handler(path)(new Request("http://x/api/plan/merge", { method: "POST", headers: { authorization: "Basic " + btoa("factory:pw"), ...h }, body: JSON.stringify(body) }));
    const ok = { repo: "o/r", issues: [7], auto: true };
    assert.equal((await post(ok, {})).status, 403);
    assert.equal((await post({ ...ok, repo: "x/y" })).status, 400);
    assert.equal((await post({ ...ok, issues: [] })).status, 400);
    assert.equal((await post({ ...ok, issues: [9] })).status, 409, "keine Aufgabe der Factory");
    assert.equal(existsSync(join(dir, "automerge.json")), false);
    const r = await post(ok);
    assert.equal(r.status, 200);
    assert.match((await r.json()).message, /Betrieb.*Freigabe.*manuellen Review/);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "automerge.json"), "utf8")), ["o/r#7"]);
  } finally { consoleState.issues.clear(); }
});
