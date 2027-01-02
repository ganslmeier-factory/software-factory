// Tests für den Kurzweg bei Konflikten, das Zeitlimit ohne Wartezeit und den Neustart-Zähler (GitHub und Docker simuliert).
// Ausführen: node --test runner/merge.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentKind, checkMinutes, placeFor, consoleState, finish, overTime, queuedMinutes, setApp, setBootedAt, setFactoryLogin, stationDir, tick, waitedMinutes } from "./main.ts";
import { syncWorkers, resetWorkers } from "./workers.ts";

setBootedAt(() => 0); // der Server läuft in den Tests schon immer, außer wo es um seinen Ausfall geht
const OLD = "aaaaaaa1", HEAD = "bbbbbbb2", MAIN = "ccccccc3";
const tmp = () => mkdtempSync(join(tmpdir(), "sf-konflikt-"));

function world() {
  setFactoryLogin("bot");
  const dir = tmp(), job = join(dir, "jobs", "o__r__7"), stateFile = join(dir, "state", "o__r__7.json");
  mkdirSync(join(dir, "state")); mkdirSync(job, { recursive: true });
  const cfg = (a = {}) => ({ repos: ["o/r"], label: "factory", maxParallel: 2, model: "opus", workflow: "kiro", pollSeconds: 60, jobTimeoutMinutes: 90, image: "x",
    dataDir: dir, containerMemory: "3g", maxReworks: 2, automation: { mode: "auto", merge: "auto", mergeRepos: ["o/r"], ...a } }) as any;
  const w = {
    dir, job, cfg, stage: "review", mergeable: "CONFLICTING", head: OLD, parents: [OLD, MAIN], where: "behind", prFiles: "src/a.ts\n",
    comments: [{ author: { login: "bot" }, body: "<!-- software-factory:review:accept -->\nok", createdAt: "" }] as any[],
    /** Eigene Antwort auf einen Aufruf, sonst gelten die unten */
    answer: (_a: string) => undefined as string | undefined,
    runs: [] as string[][], notes: [] as string[], issueNotes: [] as string[],
    state: (s?: object) => { if (s) writeFileSync(stateFile, JSON.stringify(s)); return existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : {}; },
    file: (name: string, v: unknown) => writeFileSync(join(job, name), typeof v === "string" ? v : JSON.stringify(v)),
    metric: () => JSON.parse(readFileSync(join(dir, "metrics.jsonl"), "utf8").trim().split("\n").pop()!),
    mode: () => w.runs[0]?.find((x) => x.startsWith("MODE="))?.slice(5),
    async tick(a = {}) { w.runs = []; w.notes = []; w.issueNotes = []; await tick(cfg(a)); },
    async finish(mode: string, phase = "build", reason?: string, stopped = false, exitCode = 0) {
      w.notes = []; w.issueNotes = [];
      await finish(cfg(), { name: "c", repo: "o/r", issue: 7, phase, mode, running: false, startedAt: "2026-12-28T10:00:00Z", finishedAt: "2026-12-28T11:00:00Z", exitCode } as any, reason, stopped);
    },
  };
  const issue = () => ({ number: 7, title: "t", body: "Spec: x", url: "u7", labels: ["factory", "factory:" + w.stage].map((name) => ({ name })), comments: w.comments });
  (globalThis as any).Bun = { spawn(cmd: string[], opts: any) {
    const a = cmd.join(" ");
    let out = "", err = "";
    const own = w.answer(a);
    if (own !== undefined) out = own;
    else if (a.includes("contents/PLAN.md")) out = JSON.stringify({ type: "file", encoding: "utf8", content: "## S\n- [ ] L1 #7\n" });
    else if (a.includes("contents/")) err = "HTTP 404";
    else if (a.includes("/git/ref/heads/")) out = w.head + "\n";
    else if (a.includes("/commits/")) out = w.parents.join("\n") + "\n";
    else if (a.includes("/compare/main...")) out = w.where + "\n";
    else if (a === "gh api repos/o/r") out = '{"default_branch":"main","allow_merge_commit":true}';
    else if (a.startsWith("gh issue list") && a.includes("--state open")) out = JSON.stringify([issue()]);
    else if (a.startsWith("gh issue list")) out = "[]";
    else if (a.startsWith("gh issue view")) out = JSON.stringify(issue());
    else if (a.startsWith("gh issue edit")) w.stage = cmd[cmd.indexOf("--add-label") + 1]?.replace("factory:", "") ?? w.stage;
    else if (a.startsWith("gh pr list")) out = a.includes("--state open") ? JSON.stringify([{ number: 5, url: "u5", state: "OPEN" }]) : "[]";
    else if (a.startsWith("gh pr view")) out = JSON.stringify({ number: 5, url: "u5", state: "OPEN", isDraft: false, isCrossRepository: false, baseRefName: "main",
      headRefOid: w.head, mergeable: w.mergeable, mergeStateStatus: "DIRTY", reviewDecision: "", statusCheckRollup: [] });
    else if (a.startsWith("gh pr diff")) out = w.prFiles;
    else if (a.startsWith("docker run")) w.runs.push(cmd);
    return { stdout: new Blob([out]).stream(), stderr: new Blob([err]).stream(), kill() {},
      exited: (async () => {
        if (a.startsWith("gh pr comment")) w.notes.push(await opts.stdin.text());
        if (a.startsWith("gh issue comment")) w.issueNotes.push(await opts.stdin.text());
        return err ? 1 : 0;
      })() };
  } };
  return w;
}
const green = (sha: string) => ({ sha, ok: true, results: [{ name: "test", exit: 0 }] });
const clean = () => { consoleState.plans.clear(); consoleState.issues.clear(); consoleState.openIssues.clear(); };

test("Konflikt nach bestandener Abnahme: Lauf ohne Agent und ohne Anmeldung, kein Hinweis an den Menschen", async () => {
  const w = world();
  w.state({ acceptedSha: OLD, designSha: "d" });
  await w.tick({ merge: "approve" });
  assert.equal(w.runs.length, 0, "ohne Automerge bleibt der Pull Request beim Menschen");
  await w.tick({ paused: true });
  assert.equal(w.runs.length, 0, "Not-Aus");
  w.state({ acceptedSha: "anders" });
  await w.tick();
  assert.equal(w.runs.length, 0, "anderer Stand als der abgenommene");
  w.state({ acceptedSha: OLD, designSha: "d" });
  await w.tick({ maxRunsPerDay: 1, maxCostPerDay: 1 });
  assert.equal(w.runs.length, 1);
  assert.equal(w.mode(), "merge");
  assert.ok(!w.runs[0].some((x) => /CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY|CODEX_API_KEY/.test(x)), "keine Anmeldung im Container");
  assert.deepEqual(w.notes, []);
  assert.deepEqual(w.state(), { acceptedSha: OLD, designSha: "d", merging: "auto", merges: 1 });
  clean();
});

test("Zusammengeführt und grün: Abnahme gilt für den neuen Stand weiter, kein Fehlschlag", async () => {
  const w = world();
  w.stage = "working"; w.head = HEAD;
  w.state({ acceptedSha: OLD, merging: "auto", merges: 1 });
  w.file("status.json", { status: "merged" }); w.file("verify.json", green(HEAD));
  await w.finish("merge");
  assert.deepEqual(w.state(), { acceptedSha: HEAD, merges: 1 });
  assert.equal(w.stage, "review");
  assert.match(w.notes[0], /eine zweite Abnahme gab es nicht/);
  assert.deepEqual(w.issueNotes, []);
  assert.equal(w.metric().phase, "merge");
  clean();
});

test("Zusammengeführt, aber nicht nachweisbar: Abnahme gilt nicht weiter, der Mensch ist dran", async () => {
  for (const [name, change] of Object.entries({
    "Checks auf anderem Stand": (w: any) => w.file("verify.json", green(OLD)),
    "Checks rot": (w: any) => w.file("verify.json", { ...green(HEAD), ok: false }),
    "kein Merge": (w: any) => { w.parents = [OLD]; },
    "zusätzlicher Commit": (w: any) => { w.parents = ["fremd", MAIN]; },
    "Stand nicht von main": (w: any) => { w.where = "diverged"; },
    "Spec geändert": (w: any) => { w.prFiles = ".kiro/specs/x/requirements.md\n"; },
  })) {
    const w = world();
    w.stage = "working"; w.head = HEAD;
    w.state({ acceptedSha: OLD, merging: "auto", merges: 1 });
    w.file("status.json", { status: "merged" }); w.file("verify.json", green(HEAD));
    change(w);
    await w.finish("merge");
    assert.deepEqual(w.state(), { acceptedSha: OLD, merges: 3 }, name);
    assert.equal(w.stage, "review", name);
    assert.equal(w.metric().status, "failed", name);
  }
  const w = world();
  w.state({ acceptedSha: OLD, merging: "auto", merges: 2 });
  await w.finish("merge", "build", "Not-Aus in der Konsole.", true, 137);
  assert.deepEqual(w.state(), { acceptedSha: OLD, merges: 1 }, "Not-Aus verbraucht keinen Versuch");
  clean();
});

test("Konflikt im Code: Agent bekommt nur diese Aufgabe, danach kurze Abnahme", async () => {
  const w = world();
  w.stage = "working";
  w.state({ acceptedSha: OLD, merging: "auto", merges: 1 });
  w.file("status.json", { status: "conflict", summary: "Konflikte in: src/a.ts" });
  await w.finish("merge");
  assert.equal(w.state().merging, "agent-next");
  await w.tick();
  assert.equal(w.mode(), "conflict");
  assert.match(readFileSync(join(w.job, "prompt.md"), "utf8"), /löse nur die Konflikte[\s\S]*Konflikte in: src\/a\.ts/);
  assert.equal(w.state().merging, "agent");

  // Zeitlimit: Der nächste Versuch bleibt beim Konflikt und wird kein neuer Bau
  await w.finish("conflict", "build", "Zeitlimit von 90 Minuten überschritten.", false, 137);
  assert.equal(w.stage, "failed");
  w.comments.push({ author: { login: "bot" }, body: "<!-- software-factory:failed:build -->\nx", createdAt: "" });
  await w.tick();
  assert.equal(w.mode(), "conflict");
  assert.equal(w.state().autoRetries, 1);

  w.head = HEAD;
  w.file("status.json", { status: "accepting", pr: "u5" }); w.file("verify.json", green(HEAD));
  w.file("claude.jsonl", { type: "result", result: "ok" });
  await w.finish("conflict");
  assert.deepEqual(w.state(), { mergeFrom: OLD, merges: 1 });
  w.stage = "accepting";
  await w.tick();
  assert.match(readFileSync(join(w.job, "prompt.md"), "utf8"), /Kurze Abnahme[\s\S]*aaaaaaa1/);
  const handed = JSON.parse(readFileSync(join(w.job, "verify.json"), "utf8"));
  assert.deepEqual([handed.sha, handed.ok, handed.results], [HEAD, true, [{ name: "test", exit: 0, station: "build" }]], "Ergebnis des Baus liegt der Abnahme vor");
  w.file("status.json", { status: "review", pr: "u5" }); w.file("verify.json", green(HEAD)); w.file("claude.jsonl", { type: "result", result: "ok" });
  await w.finish("new", "accept");
  assert.deepEqual(w.state(), { acceptedSha: HEAD, merges: 1 });
  clean();
});

test("Lauf ohne Agent verloren: zurück ins Review statt neuer Bau", async () => {
  const w = world();
  w.stage = "working";
  w.state({ acceptedSha: OLD, merging: "auto", merges: 1 });
  await w.tick();
  assert.equal(w.runs.length, 0);
  assert.equal(w.stage, "review");
  assert.deepEqual(w.state(), { acceptedSha: OLD, merges: 1 });
  clean();
});

test("Selbst gemeldeter Fehlschlag: nur ein automatischer Neustart", async () => {
  const w = world();
  w.stage = "failed";
  w.comments.push({ author: { login: "bot" }, body: "<!-- software-factory:failed:build -->\nx", createdAt: "" });
  await w.tick();
  assert.equal(w.mode(), "retry");
  w.file("status.json", { status: "failed" }); w.file("claude.jsonl", { type: "result", result: "ok" });
  await w.finish("retry");
  assert.equal(w.state().autoRetries, 1, "Zähler bleibt");
  w.stage = "failed";
  await w.tick();
  assert.equal(w.runs.length, 0, "kein zweiter Neustart");
  clean();
});

test("Abgebrochener Lauf: ein Neustart von selbst, gemeldeter Bau wird weitergeprüft, danach entscheidet der Mensch", async () => {
  const w = world(), verifying = () => { w.file("status.json", { status: "working", step: "verifying" }); w.file("built.json", { summary: "s", pr: "u5", sha: HEAD }); w.file("claude.jsonl", { type: "result", result: "gemeldet" }); };
  const resumed = () => w.runs[0]?.includes("RESUME_BUILT=1");
  // Bau nach einer Rückgabe: Der Ordner bliebe sonst nicht erhalten
  w.stage = "working"; w.comments = [{ author: { login: "bot" }, body: "<!-- software-factory:rework:accept -->\nBefund", createdAt: "" }];
  writeFileSync(join(w.dir, "state", "o__r__7.station"), "build"); // schreibt der Runner beim Start
  w.state({ designSha: "d" }); verifying(); w.file("verify.json", green(HEAD));
  await w.finish("rework", "build", undefined, false, 137);
  assert.deepEqual([w.stage, w.issueNotes, w.metric().status, w.metric().exitCode], ["working", [], "interrupted", 137]);
  await w.tick();
  assert.ok(resumed() && existsSync(join(w.job, "built.json")) && existsSync(join(w.job, "verify.json")));
  assert.ok(!existsSync(join(w.job, "claude.jsonl")), "alte Ausgabe weg");
  assert.equal(w.state().interrupted, "used");

  // Zweiter Abbruch: kein Neustart mehr, auch nicht über die Automatik
  verifying();
  await w.finish("rework", "build", undefined, false, 137);
  assert.equal(w.stage, "failed");
  assert.match(w.issueNotes[0], /kein Ergebnis gemeldet \(Exit-Code 137, von außen beendet/);
  w.comments.push({ author: { login: "bot" }, body: "<!-- software-factory:failed:build -->\nx", createdAt: "2026-12-31T17:00:00Z" });
  await w.tick();
  assert.equal(w.runs.length, 0);

  // Der Mensch startet neu: Der Agent liest den Kommentar, und dieser Lauf darf wieder einmal abbrechen
  w.comments.push({ author: { login: "bot" }, body: "bitte weiter", createdAt: "2026-12-31T18:00:00Z" });
  await w.tick();
  assert.equal(w.mode(), "retry");
  assert.ok(!resumed() && !existsSync(join(w.job, "built.json")));
  await w.finish("retry", "build", undefined, false, 1);
  assert.deepEqual([w.stage, w.state().interrupted], ["working", "next"]);
  clean();
});

test("Ausfall des Servers: zählt nicht als Versuch, auch nach einem früheren Abbruch, aber nicht endlos", async () => {
  const w = world();
  w.stage = "accepting";
  w.state({ designSha: "d", interrupted: "used" });
  setBootedAt(() => Date.parse("2026-12-28T10:30:00Z")); // der Lauf begann um 10:00
  try {
    for (const n of [1, 2, 3]) {
      w.file("status.json", { status: "accepting" });
      await w.finish("new", "accept", undefined, false, 137);
      assert.deepEqual([w.stage, w.issueNotes, w.metric().status, w.state().outages], ["accepting", [], "host-lost", n]);
      await w.tick();
      assert.equal(w.runs.length, 1, "startet von selbst neu");
      assert.deepEqual(w.state(), { designSha: "d", interrupted: "used", outages: n, runStart: "2026-12-28T10:00:00Z" });
    }
    await w.finish("new", "accept", undefined, false, 137);
    assert.equal(w.stage, "failed", "danach entscheidet der Mensch");

    // Das Zusammenführen ohne Agent verbraucht ebenfalls keinen Versuch
    w.stage = "working"; w.state({ acceptedSha: OLD, merging: "auto", merges: 2 }); w.file("status.json", { status: "working" });
    await w.finish("merge", "build", undefined, false, 137);
    assert.equal(w.state().merges, 1);

    // Nach dem Systemstart begonnen: ein gewöhnlicher Abbruch. Fertig gemeldet: kein Ausfall
    setBootedAt(() => Date.parse("2026-12-28T09:00:00Z"));
    w.stage = "accepting"; w.state({}); w.file("status.json", { status: "accepting" });
    await w.finish("new", "accept", undefined, false, 137);
    assert.equal(w.metric().status, "interrupted");
    setBootedAt(() => Date.parse("2026-12-28T10:30:00Z"));
    w.file("status.json", { status: "question" }); w.file("claude.jsonl", { type: "result", result: "ok" });
    await w.finish("new", "accept");
    assert.equal(w.metric().status, "question");
  } finally { setBootedAt(() => 0); clean(); }
});

test("Endet ein Lauf mitten im Durchlauf, startet die nächste Station erst nach seiner Auswertung", async () => {
  const w = world();
  w.stage = "accepting"; w.head = HEAD; // der Bau hat das Label schon gesetzt
  w.state({ designSha: "d", interrupted: "used" });
  w.file("status.json", { status: "accepting", pr: "u5" }); w.file("verify.json", green(HEAD)); w.file("claude.jsonl", { type: "result", result: "ok" });
  let inspected = 0, gone = false;
  w.answer = (a) => {
    if (a.startsWith("docker rm -f")) gone = true;
    if (a.startsWith("docker ps") && a.includes("label=software-factory=1")) return gone ? "" : "sf-o-r-7\n";
    if (a === "docker inspect sf-o-r-7") return JSON.stringify([{ Config: { Labels: { "sf.repo": "o/r", "sf.issue": "7", "sf.phase": "build", "sf.mode": "change-request" } },
      State: { Running: inspected++ === 0, ExitCode: 0, StartedAt: new Date(Date.now() - 60_000).toISOString(), FinishedAt: new Date().toISOString() } }]);
  };
  await w.tick();
  assert.equal(w.runs.length, 0, "noch nicht ausgewertet");
  assert.ok(!gone, "der Container bleibt für die Auswertung");
  await w.tick();
  assert.equal(w.metric().status, "accepting", "der Bau steht in den Kennzahlen");
  assert.equal(w.runs.length, 1);
  assert.ok(w.runs[0].includes("PHASE=accept"));
  assert.ok(!w.state().interrupted, "die Abnahme hat wieder einen eigenen Neustart");
  clean();
});

test("Umzug: Ein gemeldeter Bau, der nur auf die Testsperre wartet, holt die Checks auf dem Zuarbeiter nach", async () => {
  setApp({ slug: "app", covers: () => true, token: async () => "t", gitAuthor: async () => ({ name: "b", email: "b" }), refresh: async () => {} } as any);
  const run = async (o: { waiting?: number; built?: boolean; testing?: boolean; paused?: boolean; away?: boolean; done?: boolean; broken?: boolean; here?: number; there?: number; runs?: number; movedSha?: string } = {}) => {
    resetWorkers(); clean();
    const w = world(), since = Math.round(Date.now() / 1000) - (o.waiting ?? 600), there: string[] = [];
    const workers = [{ name: "TAROX", host: "ssh://f@t", slots: 2, repos: ["o/r"], testAccess: ["o/r"] }];
    w.stage = "working"; w.state({ designSha: "d", interrupted: "used" });
    writeFileSync(join(w.dir, "state", "o__r__7.station"), "build");
    w.file("status.json", { status: "working", step: "verifying" }); w.file("queue.json", { seconds: 0, since }); w.file("waiting.json", { seconds: 0, since });
    // Die Checks laufen schon seit o.runs Minuten, vorher übliche Dauer (Minuten) auf dem Master und auf dem TAROX
    if (o.runs !== undefined) {
      w.file("queue.json", { seconds: 300 }); w.file("waiting.json", { seconds: 0, since: Math.round(Date.now() / 1000) - 300 - o.runs * 60 });
      w.state({ designSha: "d", interrupted: "used", movedSha: o.movedSha });
      const row = (min: number, host?: string) => JSON.stringify({ repo: "o/r", phase: "build", status: "accepting", checkSeconds: min * 60 + 300, queueSeconds: 300, host }) + "\n";
      writeFileSync(join(w.dir, "metrics.jsonl"), (o.here ? row(o.here) : "") + (o.there ? row(o.there, "TAROX") : ""));
    }
    w.file("claude.jsonl", { type: "result", result: "ok", total_cost_usd: 2 }); w.file("verify.json", { ...green(HEAD), ok: false });
    if (o.built !== false) w.file("built.json", { summary: "s", pr: "u5", sha: HEAD });
    const other = { name: "sf-o-r-8", repo: "o/r", issue: 8, phase: "build", mode: "new", running: true, startedAt: new Date().toISOString(), finishedAt: "", exitCode: 0, host: "TAROX" };
    if (o.testing) {
      writeFileSync(join(w.dir, "workers.json"), JSON.stringify({ TAROX: { jobs: { "sf-o-r-8": other }, homes: {} } }));
      mkdirSync(join(w.dir, "jobs", "o__r__8")); writeFileSync(join(w.dir, "jobs", "o__r__8", "waiting.json"), JSON.stringify({ seconds: 0, since }));
    }
    let running = true, gone = false;
    const box = (issue: number, run: boolean) => ({ Name: `/sf-o-r-${issue}`, Config: { Labels: { "sf.repo": "o/r", "sf.issue": String(issue), "sf.phase": "build", "sf.mode": "rework", "sf.model": "opus", "sf.auto": "1" } },
      State: { Running: run, ExitCode: run ? 0 : 137, StartedAt: new Date(Date.now() - 1200_000).toISOString(), FinishedAt: new Date().toISOString() } });
    w.answer = (a) => {
      if (o.testing && a.startsWith("gh issue list") && a.includes("--state open") && !a.includes("factory-status"))
        return JSON.stringify([7, 8].map((number) => ({ number, title: "t", body: "Spec: x", url: "u" + number, labels: ["factory", "factory:working"].map((name) => ({ name })), comments: w.comments })));
      if (o.testing && a.includes("holen-")) throw new Error("gerade nicht abholbar");
      if (a.includes("docker -H")) {
        if (a.includes(" info")) return o.away ? "" : JSON.stringify({ ServerVersion: "29", SystemTime: new Date().toISOString(), NCPU: 8, MemTotal: 12e9 });
        if (a.includes(" images")) return "sf-job-base:0123456789ab\n";
        if (a.includes(" ps ")) return o.testing ? "sf-o-r-8\n" : "";
        if (a.includes(" inspect ")) return JSON.stringify([box(8, true)]);
        if (/ (run|create) /.test(a) && a.includes("sf-o-r-7")) { if (o.broken) throw new Error("SSH weg"); there.push(a); }
        return "";
      }
      if (a.includes("{{.Id}}")) return "sha256:0123456789abcdef\n";
      if (a === "docker kill sf-o-r-7") { running = false; if (o.done) w.file("status.json", { status: "accepting", pr: "u5" }); return ""; }
      if (a === "docker rm -f sf-o-r-7") { gone = true; return ""; }
      if (a.startsWith("docker ps") && a.includes("label=software-factory=1")) return gone ? "" : "sf-o-r-7\n";
      if (a === "docker inspect sf-o-r-7") return JSON.stringify([box(7, running)]);
    };
    await tick({ ...w.cfg({ paused: !!o.paused }), maxParallel: 1, workers });
    return { w, there, moved: there.length > 0, running, metric: () => w.metric() };
  };
  try {
    const r = await run();
    assert.ok(r.moved && !r.running);
    assert.ok(r.there.some((a) => a.includes("RESUME_BUILT=1") && a.includes("MODE=rework")), "ohne Agent, nur die Checks");
    assert.deepEqual([r.metric().status, r.metric().costUsd, r.metric().host], ["moved", 2, undefined], "Kosten des Agenten bleiben gezählt");
    assert.ok(existsSync(join(r.w.job, "verify.json")), "grüne Checks gehen mit");
    assert.deepEqual([r.w.stage, r.w.issueNotes, r.w.state().interrupted, r.w.state().serverLost], ["working", [], "used", undefined], "kein Versuch verbraucht");

    for (const [why, o] of Object.entries({ "wartet erst kurz": { waiting: 60 }, "Agent arbeitet noch": { built: false }, "dort testet schon jemand": { testing: true }, "TAROX aus": { away: true } }))
      assert.deepEqual([(await run(o)).moved, (await run(o)).running], [false, true], why);
    assert.equal((await run({ paused: true })).moved, false, "Not-Aus");

    // Checks laufen schon: Umzug nur, wenn er nach den gemessenen Zeiten deutlich spart, und nur einmal je Stand
    for (const [why, o, moves] of [["Master langsam", { here: 60, there: 5, runs: 5 }, true], ["bald fertig", { here: 60, there: 5, runs: 50 }, false], ["Master wieder schnell", { here: 8, there: 5, runs: 0 }, false],
      ["dort nie gemessen", { here: 60, runs: 5 }, false], ["hier nie gemessen", { there: 5, runs: 5 }, false], ["schon einmal umgezogen", { here: 60, there: 5, runs: 5, movedSha: HEAD }, false], ["dort testet jemand", { here: 60, there: 5, runs: 5, testing: true }, false]] as const)
      assert.equal((await run(o)).moved, moves, why);
    const rows = [[90, "accepting"], [50, "accepting"], [60, "accepting"], [1, "moved"], [55, "accepting"], [58, "accepting"], [57, "accepting"]].map(([m, status]) => JSON.stringify({ repo: "o/r", phase: "build", status, checkSeconds: (m as number) * 60 })).join("\n");
    assert.deepEqual([checkMinutes(rows, "o/r"), checkMinutes(rows, "o/r", "TAROX"), checkMinutes(rows, "o/x")], [57, null, null]);

    const done = await run({ done: true });
    assert.ok(!done.moved && !existsSync(join(done.w.dir, "metrics.jsonl")), "gerade fertig geworden: der nächste Durchlauf wertet aus");

    const broken = await run({ broken: true });
    assert.deepEqual([broken.w.stage, broken.w.state().serverLost, broken.w.state().interrupted], ["working", true, "used"], "Start dort scheitert: geht beim nächsten Durchlauf weiter");
    assert.ok(existsSync(join(broken.w.job, "built.json")));
  } finally { setApp(null as any); resetWorkers(); clean(); }
});

test("Zuarbeiter: Läufe über ChatGPT Plus dürfen dorthin, der API-Schlüssel nicht", async () => {
  setApp({ slug: "app", covers: () => true, token: async () => "t", gitAuthor: async () => ({ name: "b", email: "b" }), refresh: async () => {} } as any);
  try {
    resetWorkers();
    const w = world(), cfg = { ...w.cfg(), workers: [{ name: "TAROX", host: "ssh://f@t", slots: 2, repos: ["o/r"] }] } as any;
    w.answer = (a) => a.includes(" info") ? JSON.stringify({ ServerVersion: "29", SystemTime: new Date().toISOString(), NCPU: 8, MemTotal: 12e9 })
      : a.includes("{{.Id}}") ? "sha256:0123456789abcdef\n" : a.includes(" images") ? "sf-job-base:0123456789ab\n" : a.includes("docker -H") ? "" : undefined;
    await syncWorkers(cfg, () => {});
    const where = async (agent: string, auth: string) => (await placeFor(cfg, "o/r", 7, "accept", "new", agentKind({ agent, auth }), 0))?.worker?.name;
    assert.deepEqual([await where("codex", "plus"), await where("claude", "claude"), await where("codex", "key")], ["TAROX", "TAROX", undefined]);
  } finally { setApp(null as any); resetWorkers(); clean(); }
});

test("Abgebrochener Lauf: Nur ein Kommentar, den er nicht kannte, holt den Agenten zurück", async () => {
  const start = async (at: string) => {
    const w = world(); w.stage = "working"; writeFileSync(join(w.dir, "state", "o__r__7.station"), "build");
    w.comments = [{ author: { login: "bot" }, body: "<!-- software-factory:failed:build -->\nx", createdAt: "2026-12-28T08:00:00Z" }, { author: { login: "bot" }, body: "bitte weiter", createdAt: at }];
    w.file("status.json", { status: "working", step: "verifying" }); w.file("built.json", { summary: "s", pr: "u5", sha: HEAD });
    await w.finish("retry", "build", undefined, false, 137); // Lauf begann um 10:00
    await w.tick(); clean();
    return w.runs[0].includes("RESUME_BUILT=1");
  };
  assert.deepEqual([await start("2026-12-28T09:00:00Z"), await start("2026-12-28T10:30:00Z")], [true, false]);
});

test("Claude-Kontingent leer beim Neustart nach einem Abbruch: wartet und läuft weiter, statt als verloren zu gelten", async () => {
  const w = world(); w.stage = "working"; w.comments = [];
  w.state({ interrupted: "used", autoRetries: 1 });
  w.file("status.json", { status: "working" });
  w.file("claude.jsonl", { type: "result", is_error: true, result: "You've hit your session limit · resets 3pm" });
  await w.finish("retry", "build", undefined, false, 1);
  assert.deepEqual([w.metric().status, w.state().interrupted, w.stage], ["limit", "next", "working"]);
  clean();
});

test("Kein Abbruch: Agent endet still oder mit Fehler, Zeitlimit, Not-Aus", async () => {
  const end = async (exitCode: number, claude: object, reason?: string, stopped = false) => {
    const w = world(); w.stage = "working"; w.file("status.json", { status: "working" }); w.file("claude.jsonl", { type: "result", result: "x", ...claude });
    await w.finish("new", "build", reason, stopped, exitCode);
    return [w.stage, w.metric().status];
  };
  for (const r of [await end(0, {}), await end(1, { is_error: true }), await end(137, {}, "Zeitlimit"), await end(137, {}, "Not-Aus", true)]) assert.deepEqual(r, ["failed", "failed"]);
});

test("Container angelegt, aber nie gestartet (Exit-Code 0): gilt als Abbruch, beim zweiten Mal entscheidet der Mensch", async () => {
  const w = world(); w.stage = "checking"; w.comments = [];
  const end = () => finish(w.cfg(), { name: "c", repo: "o/r", issue: 7, phase: "check", mode: "new", running: false,
    startedAt: "0001-01-01T00:00:00Z", finishedAt: "0001-01-01T00:00:00Z", exitCode: 0 } as any);
  await end();
  assert.deepEqual([w.stage, w.metric().status, w.metric().seconds, w.issueNotes], ["checking", "interrupted", 0, []]);
  await w.tick();
  assert.equal(w.runs.length, 1);
  await end();
  assert.equal(w.stage, "failed");
  assert.match(w.issueNotes.at(-1)!, /angelegt, aber nie gestartet/);
  clean();
});

test("Abbruch in der Prüfung: startet einmal neu und gilt nicht als verlorener Lauf", async () => {
  const w = world(); w.stage = "checking"; w.comments = [];
  await w.finish("new", "check", undefined, false, 255);
  assert.equal(w.stage, "checking");
  await w.tick();
  assert.equal(w.runs.length, 1);
  assert.deepEqual([w.state().interrupted, w.state().lostRetries], ["used", undefined]);
  await w.tick(); // Container spurlos weg: Der eine Neustart ist verbraucht
  assert.equal(w.runs.length, 0);
  assert.equal(w.stage, "failed");
  clean();
});

test("Zeitlimit zählt nur die Arbeit des Agenten, die Gesamtdauer ist trotzdem begrenzt", () => {
  const dir = tmp(), now = 1_800_000_000_000;
  assert.equal(waitedMinutes(dir, now), 0);
  writeFileSync(join(dir, "waiting.json"), JSON.stringify({ seconds: 600, since: now / 1000 - 1200 }));
  assert.equal(waitedMinutes(dir, now), 30);
  writeFileSync(join(dir, "waiting.json"), JSON.stringify({ seconds: 600 }));
  assert.equal(waitedMinutes(dir, now), 10);
  assert.equal(overTime(95, 10, 90), null);
  assert.match(overTime(101, 10, 90)!, /Zeitlimit von 90/);
  assert.match(overTime(271, 271, 90)!, /Gesamtdauer von 270/);
  writeFileSync(join(dir, "queue.json"), JSON.stringify({ seconds: 60, since: now / 1000 - 540 }));
  assert.equal(queuedMinutes(dir, now), 10);
  assert.equal(overTime(279, 279, 90, 10), null, "Warten auf die Testsperre zählt nicht");
  assert.match(overTime(281, 281, 90, 10)!, /Gesamtdauer von 270/);
  assert.match(overTime(541, 541, 90, 1e9)!, /Gesamtdauer/, "auch das Warten ist begrenzt");
});

test("Arbeitsordner: Nach dem Lauf ohne Agent beginnt jede Station leer", () => {
  const dir = tmp(), uid = process.getuid!(), cfg = { dataDir: dir } as any;
  const kept = (mode: string) => { const d = stationDir(cfg, "o/r", 7, "build", mode, uid), f = join(d, "x"), had = existsSync(f); writeFileSync(f, ""); return had; };
  assert.deepEqual([kept("new"), kept("retry"), kept("merge"), kept("retry"), kept("conflict")], [false, true, false, false, false]);
});

test("Firmenhandbuch und Sprache: nur mit Eintrag in der Config, Handbuch nur für private Repos, Lauf ohne Agent braucht beides nicht", async () => {
  const start = async (extra: object, priv: string, mode = "conflict") => {
    const w = world(), base = w.cfg, sha = "1".repeat(40), asked: string[] = [];
    w.cfg = ((a = {}) => ({ ...base(a), ...extra })) as any;
    w.answer = (a) => {
      if (a.includes("o/handbook")) asked.push(a);
      if (a === "gh api repos/o/r --jq .private") return priv;
      if (a.includes("repos/o/handbook/commits/HEAD")) return sha;
      if (a.includes("repos/o/handbook/git/trees/")) return JSON.stringify({ tree: [{ path: "README.md", type: "blob", mode: "100644", sha: "2".repeat(40), size: 5 }] });
      if (a.includes("repos/o/handbook/git/blobs/")) return Buffer.from("Regeln").toString("base64");
    };
    if (mode === "conflict") {
      w.stage = "working"; w.state({ acceptedSha: OLD, merging: "auto", merges: 1 });
      w.file("status.json", { status: "conflict", summary: "Konflikte in: src/a.ts" });
      await w.finish("merge");
    } else w.state({ acceptedSha: OLD, designSha: "d" });
    await tick(w.cfg());
    assert.equal(w.mode(), mode);
    clean();
    return { mount: w.runs[0].find((x) => x.endsWith(":/handbook:ro")), prompt: readFileSync(join(w.job, "prompt.md"), "utf8"), asked, w };
  };
  const on = { handbookRepo: "o/handbook", language: "en" };
  const both = await start(on, "true\n");
  assert.equal(readFileSync(join(both.mount!.split(":")[0], "README.md"), "utf8"), "Regeln");
  assert.match(both.prompt, /\/handbook\/README\.md[\s\S]*auf Englisch/);
  assert.ok(!both.w.runs[0].some((x) => x.includes("o/handbook")), "der Container erfährt weder Repo noch Zugang");

  const open = await start(on, "false\n");
  assert.equal(open.mount, undefined);
  assert.deepEqual(open.asked, []);
  assert.doesNotMatch(open.prompt, /\/handbook/);
  assert.match(open.prompt, /auf Englisch/, "die Sprache gilt trotzdem");

  const off = await start({}, "true\n");
  assert.equal(off.mount, undefined);
  assert.doesNotMatch(off.prompt, /Firmenhandbuch|Englisch/);

  const merge = await start(on, "true\n", "merge");
  assert.equal(merge.mount, undefined);
  assert.deepEqual(merge.asked, []);
});
