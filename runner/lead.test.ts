// Tests für den Projektleiter. Ausführen: node --test runner/lead.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { automationOf } from "./automation.ts";
import { approvedSha, leadActive, mergeAlerts, mergeApproved, statusBody, syncStatus, watchMerges, type LeadDeps, type LeadStatus } from "./lead.ts";
import { AppAuth } from "./ghapp.ts";
import { applyConfigUpdate } from "./console.ts";
import { buildPrompt, checkSpecFiles, consoleState, isFactoryComment, isTrusted, mayApprove, setApp, setFactoryLogin, stationDir, tick } from "./main.ts";

const SHA = "a".repeat(40), OTHER = "b".repeat(40);
const tmp = () => mkdtempSync(join(tmpdir(), "sf-lead-"));
const say = (login: string, body: string) => ({ author: { login }, body, createdAt: "" });
const ok = (sha = SHA, login = "chef") => say(login, `🧭 Projektleiter: Lücke geschlossen.\nFreigabe: ${sha}`);

/** App, die für das Konto "o" installiert ist */
async function fakeApp() {
  const app = new AppAuth({ clientId: "x", keyFile: "" }, (async () => new Response("{}")) as any);
  (app as any).call = async (p: string) => p === "/app" ? { slug: "fabrik" } : p.startsWith("/app/installations?") ? [{ id: 1, account: { login: "O" } }] : { token: "t", id: 5 };
  await app.refresh();
  return app;
}

test("Projektleiter entscheidet nur mit voller Automatik, ohne Not-Aus und nur in seinen Repos", () => {
  const on = (a: object, repo = "o/r") => leadActive(automationOf({ automation: { mode: "auto", leadRepos: ["O/R"], ...a } } as any), repo);
  assert.deepEqual([on({}), on({ mode: "individual" }), on({ paused: true }), on({}, "o/x"), on({ leadRepos: [] })], [true, false, false, false, false]);
});

test("Freigabe: nur ganze Commits, nur berechtigte Autoren, die letzte zählt", () => {
  const who = (c: any) => c.author?.login === "chef";
  assert.equal(approvedSha([ok()], who), SHA);
  assert.equal(approvedSha([ok(), ok(OTHER)], who), OTHER);
  assert.equal(approvedSha([ok(SHA, "fremd"), say("chef", "Freigabe: abc1234"), say("chef", `Keine Freigabe: ${SHA}`)], who), undefined);
});

test("Wer freigeben darf: nie das Login, unter dem die Stationen arbeiten", async () => {
  setFactoryLogin("chef");
  const cfg = { allowedUsers: ["zweite"] } as any;
  const may = (login: string, repo = "o/r", body = "x") => mayApprove(cfg, repo, say(login, body));
  assert.deepEqual([may("chef"), may("zweite"), may("fremd")], [false, true, false], "ohne App teilen sich alle ein Login");
  setApp(await fakeApp());
  try {
    assert.deepEqual([may("chef"), may("fabrik"), may("app/fabrik"), may("fabrik[bot]"), may("fremd")], [true, false, false, false, false]);
    assert.equal(may("chef", "o/r", "<!-- software-factory:lead -->"), false);
    assert.equal(may("chef", "anderes/r"), false, "dort arbeitet die Factory weiter unter chef");
    const mark = "<!-- software-factory:approved:check -->";
    assert.deepEqual(["fabrik", "app/fabrik", "chef", "fremd"].map((l) => isFactoryComment(say(l, mark))), [true, true, true, false]);
    assert.equal(isTrusted(cfg, "fabrik"), false, "Stationen antworten nicht als Mensch");
  } finally { setApp(null); }
});

/** Ein Pull Request auf GitHub */
function fakePr(p: { branch?: string; files?: string[]; body?: string; comments?: any[]; head?: string; late?: any; pr?: object } = {}) {
  const merged: string[][] = [], notes: string[] = [];
  const comments = p.comments ?? [ok()];
  const gh = async (args: string[], input?: string) => {
    const a = args.join(" ");
    if (a.startsWith("pr list")) return '[{"number":5}]';
    if (a.includes("--json headRefName")) return JSON.stringify({ headRefName: p.branch ?? "factory/spec-9", headRefOid: p.head ?? SHA, body: p.body ?? "Gehört zu #9", comments });
    if (a.includes("--json labels,comments")) return JSON.stringify(p.late ?? { labels: [{ name: "spec-ok" }], comments });
    if (a.startsWith("pr view")) return JSON.stringify({ number: 5, url: "u", state: "OPEN", isDraft: false, isCrossRepository: false, baseRefName: "main", headRefOid: p.head ?? SHA,
      mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: "", statusCheckRollup: [], ...p.pr });
    if (a.startsWith("pr diff")) return (p.files ?? [".kiro/specs/x/requirements.md", "PLAN.md"]).join("\n") + "\n";
    if (a.startsWith("pr merge")) { merged.push(args); return ""; }
    if (a.startsWith("pr comment")) { notes.push(input!); comments.push(say("bot", input!)); return ""; }
    if (a.includes("/deployments")) return "[]";
    if (a.includes("/contents/")) throw new Error("HTTP 404");
    if (a === "api repos/o/r") return '{"default_branch":"main","allow_merge_commit":true}';
    throw new Error("unerwartet: " + a);
  };
  const deps: LeadDeps = { gh, mark: "<!-- software-factory:", log: () => {}, stillOn: async () => true,
    mayApprove: (c) => c.author?.login === "chef", isFactory: (c) => c.author?.login === "bot",
    checkSpec: (files, body, n) => checkSpecFiles(files, body, n).problem ?? null };
  return { merged, notes, go: (d: Partial<LeadDeps> = {}) => mergeApproved("o/r", { ...deps, ...d }) };
}

test("Freigegebene Spec: gemergt wird genau der freigegebene Stand", async () => {
  const f = fakePr();
  assert.equal(await f.go(), true);
  assert.deepEqual(f.merged[0].slice(-2), ["--match-head-commit", SHA]);
  assert.match(f.notes[0], /Auf Freigabe des Projektleiters gemergt/);
  assert.equal(await fakePr({ branch: "claude/plan", files: ["PLAN.md"], body: "" }).go(), true, "kleine Planänderung");
});

test("Freigabe reicht nicht: Grund steht einmal am Pull Request, gemergt wird nichts", async () => {
  const cases: [string, Parameters<typeof fakePr>[0], RegExp][] = [
    ["nur Label", { comments: [] }, /fehlt ein Kommentar/],
    ["Station gibt sich selbst frei", { comments: [ok(SHA, "bot")] }, /fehlt ein Kommentar/],
    ["neuer Commit nach der Freigabe", { head: OTHER }, /Geprüft ist/],
    ["Code im Spec-PR", { files: [".kiro/specs/x/requirements.md", "src/a.ts"] }, /./],
    ["Umsetzungs-PR", { branch: "factory/9", files: ["src/a.ts"] }, /nur Spec-PRs/],
    ["Plan plus andere Datei", { branch: "claude/x", files: ["PLAN.md", "REQUIREMENTS.md"] }, /nur Spec-PRs/],
    ["Konflikt", { pr: { mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" } }, /./],
  ];
  for (const [name, p, reason] of cases) {
    const f = fakePr(p);
    assert.equal(await f.go(), false, name);
    assert.equal(await f.go(), false, name);
    assert.equal(f.merged.length, 0, name);
    assert.equal(f.notes.length, 1, name);
    assert.match(f.notes[0], reason, name);
  }
  // Während der Prüfung zurückgezogen oder Not-Aus gedrückt
  for (const [p, d] of [[{ late: { labels: [], comments: [ok()] } }, {}], [{}, { stillOn: async () => false }]] as any) {
    const f = fakePr(p);
    assert.equal(await f.go(d), false);
    assert.equal(f.merged.length, 0);
  }
});

test("Merge ohne Abnahme: Altbestand zählt nicht, abgenommene und fremde PRs auch nicht", async () => {
  const dir = tmp(), at = new Date().toISOString();
  const pr = (number: number, headRefName: string, headRefOid = SHA) => ({ number, url: "u" + number, headRefName, headRefOid, mergedAt: at, mergedBy: { login: "chef" } });
  let prs = [pr(1, "factory/1")];
  const go = () => watchMerges(async () => JSON.stringify(prs), dir, "O/r", (n) => (n === 2 ? SHA : undefined));
  assert.deepEqual(await go(), []);
  prs = [pr(5, "factory/spec-5"), pr(4, "claude/x"), pr(3, "factory/3"), pr(2, "factory/2"), ...prs];
  assert.deepEqual((await go()).map((a) => [a.pr, a.by]), [[3, "chef"]]);
  assert.deepEqual(await go(), [], "nur einmal melden");
  prs = [pr(6, "factory/2", OTHER), ...prs];
  assert.deepEqual((await go()).map((a) => a.pr), [6], "anderer Stand als der abgenommene");
  assert.deepEqual(mergeAlerts(dir, "o/R").map((a) => a.pr), [3, 6]);
});

const status: LeadStatus = { automatic: true, paused: false, mode: "auto", window: { from: "22:00", to: "06:00" }, insideWindow: false, mergeAuto: true, mergeDefault: true,
  runs: 3, maxRuns: 10, costUsd: 1.5, maxCostUsd: 25, blocked: "", flags: [{ step: "M9", due: "2027-01-15", pull: ["M5d", "M8"] }], waiting: [{ issue: 7, reason: "Konflikte" }], alerts: [] };

test("Status-Issue: anlegen, bei Änderung und spätestens nach 30 Minuten auffrischen, fremde Issues bleiben unberührt", async () => {
  const ran: string[][] = [], bodies: string[] = [];
  let list: any[] = [{ number: 3, author: { login: "fremd" } }];
  const gh = async (a: string[], input?: string) => { ran.push(a); if (input) bodies.push(input); return a[1] === "list" ? JSON.stringify(list) : ""; };
  const go = (s: LeadStatus, min: number) => { ran.length = 0; return syncStatus(gh, "o/status", s, (l) => l === "bot", new Date(Date.UTC(2026, 0, 1, 0, min))).then(() => ran.filter((c) => c[0] === "issue").map((c) => c[1])); };
  assert.deepEqual(await go(status, 0), ["list", "create"]);
  list = [...list, { number: 4, author: { login: "bot" } }];
  assert.deepEqual(await go(status, 1), []);
  assert.deepEqual(await go({ ...status, paused: true, automatic: false }, 2), ["list", "edit"]);
  assert.ok(ran.at(-1)!.includes("4"));
  assert.deepEqual(await go({ ...status, paused: true, automatic: false }, 33), ["list", "edit"]);
  assert.match(bodies.at(-1)!, /Automatik \| \*\*aus\*\* \(Not-Aus\)/);
  assert.match(bodies.at(-1)!, /- M9, Wunschtermin 2027-01-15, davor noch: M5d, M8/);
  const data = JSON.parse(statusBody(status, new Date(0)).match(/```json\n(.*)\n```/)![1]);
  assert.deepEqual([data.at, data.automatic, data.runs, data.waiting[0].issue], ["1970-01-01T00:00:00.000Z", true, 3, 7]);
});

test("Arbeitsordner: jede Station beginnt leer, nur die eigene Arbeit geht nach Antwort oder Fehler weiter", () => {
  const cfg = { dataDir: tmp() } as any, uid = process.getuid!();
  const run = (phase: any, mode: string) => {
    const dir = stationDir(cfg, "o/r", 7, phase, mode, uid), hook = join(dir, "repo/.git/hooks/post-checkout"), kept = existsSync(hook);
    mkdirSync(join(dir, "repo/.git/hooks"), { recursive: true }); writeFileSync(hook, "x");
    return kept;
  };
  assert.deepEqual([run("build", "new"), run("build", "retry"), run("build", "answer"), run("build", "change-request")], [false, true, true, false]);
  assert.deepEqual([run("accept", "new"), run("accept", "retry"), run("build", "rework")], [false, false, false]);
  assert.equal(run("design", "retry"), false, "andere Station");
});

test("Design-Halt: Automatik hebt nur die Einstellung auf, nicht die Vorgabe der Spec", () => {
  const cfg = (designGate: string) => ({ repos: ["o/r"], label: "factory", model: "opus", workflow: "kiro", designGate }) as any;
  const issue = { number: 7, title: "t", body: "", url: "", labels: [], comments: [] };
  const p = (gate: string, auto: boolean) => buildPrompt(cfg(gate), "o/r", issue, "design", "new", undefined, undefined, auto);
  assert.equal(p("always", true), p("spec", true));
  assert.notEqual(p("always", false), p("spec", false));
});

test("Runner: Design-Review wartet auch bei voller Automatik auf design-ok, und das nicht von der App", async () => {
  setFactoryLogin("chef");
  setApp(await fakeApp());
  const dir = tmp(), env: any[] = [], ran: string[][] = [];
  const cfg = { repos: ["o/r"], label: "factory", maxParallel: 0, model: "opus", workflow: "kiro", pollSeconds: 60, jobTimeoutMinutes: 90, image: "x", dataDir: dir, containerMemory: "3g", maxReworks: 2,
    automation: { mode: "auto", window: null, leadRepos: ["o/r"] } } as any;
  let labels = ["factory", "auto", "factory:design_review"], actor = "fabrik[bot]";
  const saved = (globalThis as any).Bun;
  (globalThis as any).Bun = { spawn(cmd: string[], opts: any) {
    ran.push(cmd); env.push([cmd.slice(0, 3).join(" "), opts.env.GH_TOKEN]);
    const a = cmd.join(" ");
    let out = "", err = "";
    if (a.includes("contents/PLAN.md")) out = JSON.stringify({ type: "file", encoding: "utf8", content: "## S\n- [ ] L1 #7\n" });
    else if (a.includes("contents/")) err = "HTTP 404";
    else if (a.includes("/events")) out = JSON.stringify([{ event: "labeled", label: { name: "design-ok" }, actor: { login: actor } }]);
    else if (a.startsWith("gh issue list") && a.includes("--label factory --state open")) out = JSON.stringify([{ number: 7, title: "t", body: "", url: "u", labels: labels.map((name) => ({ name })), comments: [] }]);
    else if (cmd[0] === "gh" && cmd[2] === "list") out = "[]";
    return { stdout: new Blob([out]).stream(), stderr: new Blob([err]).stream(), kill() {}, exited: Promise.resolve(err ? 1 : 0) };
  } };
  const designed = async () => { ran.length = 0; await tick(cfg); return ran.some((c) => c.includes("factory:designed")); };
  try {
    assert.equal(await designed(), false);
    labels.push("design-ok");
    assert.equal(await designed(), false, "eine Station hat das Label selbst gesetzt");
    actor = "chef";
    assert.equal(await designed(), true);
    assert.ok(env.filter(([c]) => c.startsWith("gh issue")).every(([, t]) => t === "t"), "Aufrufe fürs Repo laufen als App");
  } finally { (globalThis as any).Bun = saved; setApp(null); consoleState.plans.clear(); consoleState.issues.clear(); consoleState.openIssues.clear(); }
});

test("Konsole: Projektleiter und Automerge-Vorgabe nur für angebundene Projekte", () => {
  const cfg = { repos: ["o/r"] };
  const r = applyConfigUpdate(cfg, { automation: { leadRepos: ["o/r"], mergeRepos: ["o/r"] } });
  assert.deepEqual([r.errors, r.config.automation.leadRepos, r.config.automation.mergeRepos], [[], ["o/r"], ["o/r"]]);
  assert.equal(applyConfigUpdate(cfg, { automation: { leadRepos: ["x/y"] } }).errors.length, 1);
  assert.equal(applyConfigUpdate(cfg, { automation: { mergeRepos: "o/r" } }).errors.length, 1);
});
