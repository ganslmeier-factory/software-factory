// Wartungsstopp: Runner, Konsole und der Befehl auf dem Server (GitHub und Docker simuliert).
// Ausführen: node --test runner/maintenance.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { consoleState, setFactoryLogin, tick } from "./main.ts";
import { handler } from "./console.ts";
import { maintenanceOf, maintenanceState, maintenanceView, reportMaintenance, setMaintenance } from "./maintenance.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "sf-wartung-"));
const script = resolve(import.meta.dirname, "../scripts/maintenance.sh");
function cli(dir: string, ...args: string[]) {
  const bin = join(dir, "systemctl");
  writeFileSync(bin, "#!/bin/sh\nexit 0\n"); chmodSync(bin, 0o755);
  return spawnSync(script, args, { encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, FACTORY_DATA_DIR: dir } });
}

test("Runner: startet während der Wartung nichts, bricht nichts ab, meldet den Server erst frei, wenn nichts mehr läuft", async () => {
  setFactoryLogin("bot");
  const dir = tmp(), saved = (globalThis as any).Bun;
  let calls: string[] = [], busy = true, onPlan = () => {};
  const issue = { number: 7, title: "t", body: "Spec: x", url: "u7", labels: [{ name: "factory" }], comments: [] };
  (globalThis as any).Bun = { spawn(cmd: string[]) {
    const a = cmd.join(" ");
    calls.push(a);
    let out = "", err = "";
    if (a.includes("contents/PLAN.md")) { onPlan(); out = JSON.stringify({ type: "file", encoding: "utf8", content: "## S\n- [ ] L1 #7\n" }); }
    else if (a.includes("contents/")) err = "HTTP 404";
    else if (a.startsWith("gh issue list")) out = a.includes("--state open") ? JSON.stringify([issue, { ...issue, number: 8 }]) : "[]";
    else if (a.startsWith("gh issue view")) out = JSON.stringify(issue);
    else if (a.startsWith("gh pr list")) out = "[]";
    else if (a.startsWith("docker ps") && a.includes("software-factory=1") && busy) out = "sf-8\n";
    else if (a.startsWith("docker inspect")) out = JSON.stringify([{ Name: "/sf-8", Config: { Labels: { "sf.repo": "o/r", "sf.issue": "8", "sf.phase": "build", "sf.mode": "new" }, Env: [] },
      State: { Running: true, StartedAt: new Date().toISOString(), FinishedAt: "", ExitCode: 0 } }]);
    return { stdout: new Blob([out]).stream(), stderr: new Blob([err]).stream(), kill() {}, exited: Promise.resolve(err ? 1 : 0) };
  } };
  const cfg = { repos: ["o/r"], label: "factory", maxParallel: 2, model: "opus", workflow: "kiro", pollSeconds: 60, jobTimeoutMinutes: 90, image: "x",
    dataDir: dir, containerMemory: "3g", maxReworks: 2, automation: { mode: "auto" } } as any;
  const run = async () => { calls = []; await tick(cfg); return calls.filter((c) => /^docker (run|kill|stop)/.test(c)); };
  const view = () => maintenanceState(dir, maintenanceOf(dir)!);
  try {
    setMaintenance(dir, true, "O'Brien", "Docker-Update");
    assert.deepEqual(await run(), [], "nichts gestartet, nichts abgebrochen");
    assert.match(consoleState.night.blocked, /^Wartungsstopp seit .* \(O'Brien: Docker-Update\), es startet nichts Neues$/);
    assert.deepEqual([view()!.ready, view()!.running], [false, ["r #8"]]);
    assert.match(maintenanceView(dir)!.text, /Läuft noch zu Ende: r #8\./);
    busy = false;
    assert.deepEqual(await run(), []);
    assert.equal(view()!.ready, true);
    // Gegenprobe: Ohne Stopp startet derselbe Durchlauf einen Lauf
    setMaintenance(dir, false);
    assert.ok((await run()).some((c) => c.startsWith("docker run")), "nach dem Aufheben geht es weiter");
    assert.ok(!existsSync(join(dir, "maintenance-state.json")));
    // Stopp mitten im Durchlauf: startet nichts mehr, gilt aber erst nach dem nächsten Durchlauf als geprüft
    onPlan = () => setMaintenance(dir, true, "x", "y");
    assert.ok(!(await run()).some((c) => c.startsWith("docker run")));
    assert.equal(view(), null);
  } finally { (globalThis as any).Bun = saved; for (const m of [consoleState.plans, consoleState.issues, consoleState.openIssues]) m.clear(); consoleState.night.blocked = ""; }
});

test("Freimeldung gilt nur für genau diesen Stopp, eine unlesbare Datei hält an", () => {
  const dir = tmp();
  setMaintenance(dir, true, "a", "b", new Date("2027-01-01T10:00:00Z"));
  reportMaintenance(dir, maintenanceOf(dir), []);
  assert.equal(maintenanceView(dir)!.ready, true);
  setMaintenance(dir, true, "c", "d");
  assert.equal(maintenanceOf(dir)!.by, "a", "ein bestehender Stopp bleibt");
  setMaintenance(dir, false);
  setMaintenance(dir, true, "c", "d", new Date("2027-01-01T11:00:00Z"));
  assert.equal(maintenanceView(dir)!.ready, false);
  assert.equal(cli(dir, "status").status, 2);
  writeFileSync(join(dir, "maintenance.json"), "{kaputt");
  assert.ok(maintenanceOf(dir));
});

test("factory-maintenance: an, Stand, aus", () => {
  const dir = tmp();
  assert.equal(cli(dir, "status").status, 3);
  for (const a of [[], ["on"], ["on", "O'Brien"], ["on", "O'Brien", " "], ["quatsch"]]) assert.equal(cli(dir, ...a).status, 64, a.join());
  assert.equal(maintenanceOf(dir), null);
  assert.equal(cli(dir, "on", "O'Brien", 'Docker "29"').status, 0);
  const m = maintenanceOf(dir)!;
  assert.deepEqual([m.by, m.reason], ["O'Brien", 'Docker "29"']);
  assert.ok(Date.parse(m.since));
  const again = cli(dir, "on", "Scotty", "x");
  assert.equal(again.status, 1);
  assert.match(again.stderr, /O'Brien: Docker "29"/);
  let s = cli(dir, "status");
  assert.equal(s.status, 2); assert.match(s.stdout, /wird gerade geprüft/);
  reportMaintenance(dir, m, ["r #8"]);
  s = cli(dir, "status");
  assert.equal(s.status, 2); assert.match(s.stdout, /r #8/);
  reportMaintenance(dir, m, []);
  s = cli(dir, "status");
  assert.equal(s.status, 0); assert.match(s.stdout, /Server frei/);
  assert.equal(cli(dir, "off").status, 0);
  assert.equal(maintenanceOf(dir), null);
});

test("Konsole: Knopf setzt und hebt auf, nur angemeldet und von der eigenen Seite", async () => {
  const dir = tmp(), path = join(dir, "config.json");
  writeFileSync(path, JSON.stringify({ repos: ["o/r"], dataDir: dir, console: { password: "pw", statusToken: "nurlesen" } }));
  const before = readFileSync(path, "utf8");
  const post = (body: string, headers: Record<string, string> = {}) => handler(path)(new Request("http://x/api/maintenance", { method: "POST", body,
    headers: { authorization: "Basic " + Buffer.from("factory:pw").toString("base64"), "x-factory-console": "1", ...headers } }));
  assert.equal((await post('{"on":true}', { authorization: "Bearer nurlesen" })).status, 401);
  assert.equal((await post('{"on":true}', { "x-factory-console": "" })).status, 403);
  assert.equal((await post('{"on":"ja"}')).status, 400);
  assert.equal(maintenanceOf(dir), null);
  assert.equal((await post('{"on":true}')).status, 200);
  assert.equal(maintenanceOf(dir)!.by, "Konsole");
  assert.equal((await post('{"on":false}')).status, 200);
  assert.equal(maintenanceOf(dir), null);
  assert.equal(readFileSync(path, "utf8"), before, "die Einstellungen bleiben unberührt");
});
