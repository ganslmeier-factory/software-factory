import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { suiteLate, consoleState, setFactoryLogin, tick } from "./main.ts";
import { nightlyView } from "./console.ts";
import { isAcceptanceStep, readSuite, suiteCommand, suiteDue, suiteGate, suiteSummary, writeSuite, type SuiteState } from "./suite.ts";

const NOW = Date.parse("2026-12-28T12:00:00Z");
const run = (extra: Partial<SuiteState> = {}): SuiteState => ({ name: "Volle Testreihe", repo: "o/r", onDemand: true, state: "passed", sha: "alt", startedAt: "2026-12-27T11:00:00Z", finishedAt: "", exitCode: 0, summary: "", ...extra });
const step = (text: string, id = "") => ({ id, text, status: "open" }) as any;

test("Testreihe: fällig nur bei neuem Stand und höchstens einmal in 24 Stunden", () => {
  assert.equal(suiteDue(null, "neu", NOW), true);
  assert.equal(suiteDue(run(), "neu", NOW), true);
  assert.equal(suiteDue(run(), "alt", NOW), false, "nichts geändert");
  assert.equal(suiteDue(run({ startedAt: "2026-12-28T01:00:00Z" }), "neu", NOW), false, "heute schon gelaufen");
  assert.equal(suiteDue(run({ state: "running" }), "neu", NOW), false);
  assert.equal(suiteDue(run({ state: "lost", startedAt: "2026-12-28T11:59:00Z" }), "alt", NOW), true, "abgebrochen zählt nicht");
});

test("Testreihe: Abnahme wartet auf ein grünes oder bewusst abgehaktes Ergebnis", () => {
  const open = (n: number) => n === 50;
  assert.equal(suiteGate(null, "neu", 9, open), "run");
  assert.equal(suiteGate(run({ state: "running" }), "neu", 9, open), "wait");
  assert.equal(suiteGate(run(), "alt", 9, open), "go");
  assert.equal(suiteGate(run(), "neu", 9, open), "run");
  assert.equal(suiteGate(run({ before: 9 }), "neu", 9, open), "go", "Merge während des Laufs startet keinen zweiten");
  assert.equal(suiteGate(run({ state: "failed", issue: 50 }), "alt", 9, open), "wait");
  assert.equal(suiteGate(run({ state: "failed", issue: 51 }), "alt", 9, open), "go", "Issue geschlossen, Stand gleich");
  assert.equal(suiteGate(run({ state: "failed", issue: 51 }), "neu", 9, open), "run", "Issue geschlossen, Fehler behoben");
});

test("Testreihe: Abnahme-Schritt, Befehl und Ergebniszeile", () => {
  assert.equal(isAcceptanceStep(step("M9 Abnahme MVP zu Hause", "M9")), true);
  assert.equal(isAcceptanceStep(step("M8 Rest, danach Abnahme", "M8")), false);
  assert.equal(isAcceptanceStep(undefined), false);
  assert.equal(suiteCommand('{"suite":" pytest "}'), "pytest");
  assert.equal(suiteCommand('{"checks":{}}'), "");
  assert.equal(suiteCommand("{kaputt"), "");
  assert.equal(suiteSummary("FAILED a\n==== 2 failed, 118 passed in 812.34s (0:13:32) ====\nx"), "2 failed, 118 passed in 812.34s (0:13:32)");
});

test("Testreihe: Lauf der Factory hat in der Konsole Vorrang vor einem alten Cronjob und wird nicht überfällig", () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-suite-"));
  writeSuite(dir, run({ state: "failed", startedAt: "2026-12-20T11:00:00Z" }));
  const [v] = nightlyView("/gibt/es/nicht", ["o/r"], new Map(), NOW, dir);
  assert.deepEqual([v.state, v.stale], ["failed", false]);
});

test("Runner: Testreihe läuft vor der Abnahme, ohne Zugangsdaten, ein Fehler wird ein Issue und hält die Abnahme an", async () => {
  setFactoryLogin("bot");
  const dir = mkdtempSync(join(tmpdir(), "sf-suite-"));
  const cfg = { repos: ["o/r"], label: "factory", maxParallel: 2, model: "opus", workflow: "kiro", pollSeconds: 60, jobTimeoutMinutes: 90, image: "x", dataDir: dir, containerMemory: "3g", maxReworks: 2, automation: { mode: "auto" } } as any;
  const m9 = { number: 9, title: "M9 Abnahme", body: "", url: "u9", labels: [{ name: "factory" }, { name: "factory:new" }], comments: [] as any[] };
  let head = "aaaaaaaaaa", box: null | { running: boolean; exit: number } = null, log = "", state = "open", ran: string[][] = [], bodies: string[] = [];
  const extra: any[] = [], saved = (globalThis as any).Bun;
  (globalThis as any).Bun = { spawn(cmd: string[], opts: any) {
    ran.push(cmd);
    const a = cmd.join(" ");
    let out = "", code = 0;
    if (a.includes("contents/PLAN.md")) out = JSON.stringify({ type: "file", encoding: "utf8", content: "## S\n- [ ] M9 Abnahme MVP #9\n" });
    else if (a.includes("contents/.factory/setup.json")) out = JSON.stringify({ content: Buffer.from('{"suite":"pytest -m lang"}').toString("base64") });
    else if (a.includes("contents/") || a.includes("/branches/")) code = 1;
    else if (a.includes("commits/HEAD")) out = head;
    else if (a.includes("issues/50")) out = state;
    else if (a.startsWith("gh issue list") && a.includes("--label factory --state open")) out = JSON.stringify([m9]);
    else if (a.startsWith("gh issue list") && a.includes("--state open")) out = JSON.stringify([m9, ...extra]);
    else if (a.startsWith("gh issue list") || a.startsWith("gh pr list")) out = "[]";
    else if (a.startsWith("gh issue create")) { out = "https://github.com/o/r/issues/50"; extra.push({ number: 50, title: "Fehler", url: "", body: "", labels: [] }); }
    else if (a.startsWith("gh issue close")) { state = "closed"; extra.length = 0; }
    else if (a.startsWith("docker ps") && a.includes("sf.suite=1")) out = box ? "sf-suite-o-r" : "";
    else if (a.startsWith("docker inspect")) out = JSON.stringify([{ Config: { Labels: { "sf.repo": "o/r" } }, State: { Running: box!.running, StartedAt: new Date().toISOString(), ExitCode: box!.exit } }]);
    else if (a.startsWith("docker logs")) out = log;
    else if (a.startsWith("docker rm") && a.includes("sf-suite")) box = null;
    else if (a.includes("rev-parse HEAD")) out = head;
    else if (a.startsWith("docker run -d --name sf-suite")) box = { running: true, exit: 0 };
    return { stdout: new Blob([out]).stream(), stderr: new Blob([code ? "HTTP 404" : ""]).stream(), kill() {},
      exited: (async () => { if (opts?.stdin?.text) bodies.push(await opts.stdin.text()); return code; })() };
  } };
  const go = async () => { ran = []; bodies = []; await tick(cfg); };
  const jobs = () => ran.filter((c) => c[0] === "docker" && c.some((x) => x.startsWith("PHASE="))).length;
  const suites = () => ran.filter((c) => c[1] === "run" && c.includes("sf.suite=1"));
  try {
    await go();
    assert.deepEqual([jobs(), suites().length], [0, 1], "zuerst die Testreihe");
    assert.ok(!suites()[0].includes("-e"), "keine Zugangsdaten im Container");
    assert.match(suites()[0].at(-1)!, /pytest -m lang/);
    assert.ok(suites()[0].includes(join(dir, "locks", "checks.lock") + ":/run/factory/checks.lock:ro"), "Testsperre, nur lesbar");
    assert.match(suites()[0].at(-1)!, /flock 9[\s\S]*touch \/state\/started[\s\S]*9<&-/);
    assert.deepEqual([80, 100, 271].map((m) => suiteLate(cfg, "o/r", 0, m * 60_000)), [false, false, true], "wartet noch auf die Sperre");
    const started = join(dir, "suites", "sf-suite-o-r", "state", "started");
    writeFileSync(started, ""); utimesSync(started, 6000, 6000); // Sperre nach 100 Minuten bekommen
    assert.deepEqual([189, 191].map((m) => suiteLate(cfg, "o/r", 0, m * 60_000)), [false, true]);
    rmSync(started);
    await go();
    assert.deepEqual([jobs(), suites().length, consoleState.suites], [0, 0, 1], "läuft noch, belegt einen Platz");

    box = { running: false, exit: 1 }; log = "FAILED tests/a.py::b\n1 failed, 3 passed in 2.0s\n";
    await go();
    assert.deepEqual([jobs(), readSuite(dir, "o/r")!.state, readSuite(dir, "o/r")!.issue], [0, "failed", 50]);
    assert.ok(bodies.some((b) => b.includes("FAILED tests/a.py::b")));
    head = "bbbbbbbbbb";
    await go();
    assert.deepEqual([jobs(), suites().length], [0, 0], "Issue offen: Riker klärt erst");

    extra.length = 0;
    await go();
    assert.equal(suites().length, 1, "Issue zu, neuer Stand: noch einmal");
    state = "open"; box = { running: false, exit: 0 }; log = "4 passed in 2.0s\n";
    await go();
    assert.ok(ran.some((c) => c[1] === "issue" && c[2] === "close"), "wieder grün: Issue zu");
    assert.equal(jobs(), 1, "Abnahme startet");
  } finally { (globalThis as any).Bun = saved; for (const m of [consoleState.plans, consoleState.issues, consoleState.openIssues, consoleState.nightlyIssues]) m.clear(); consoleState.suites = 0; }
});
