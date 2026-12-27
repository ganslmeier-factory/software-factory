// Tests für die Platzvergabe. Ausführen: node --test runner/schedule.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ancestors, byPriority, fetchDispatch, flagStatus, flagsOf, parseDispatch, setFlag, urgentSteps, validDay } from "./schedule.ts";
import { parsePlan } from "./plan.ts";
import { consoleState, setFactoryLogin } from "./main.ts";

const PLAN = `## S0b
- [x] M1 IVR #1
- [ ] M3 KI #14 (braucht: M1)
- [ ] M8b Sperren #57
- [ ] M8 Umleitung #19
- [ ] M5d Übergabe (braucht: M3) #16
- [ ] M9 Abnahme (braucht: M5d, M8) #18
- [ ] H1 Schutz (braucht: M9) #39
`;
const plan = parsePlan(PLAN.replace("#14 (braucht: M1)", "(braucht: M1) #14"));
const is = (number: number, stage = "new", title = "t") => ({ number, title, url: "", body: "", labels: [{ name: "factory" }, { name: "factory:" + stage }] });
const tmp = () => mkdtempSync(join(tmpdir(), "sf-sched-"));
const at = "2026-12-27T00:00:00Z";

test("Fahnen: setzen, Termin ändern, entfernen, je Repo getrennt, kaputte Datei zählt als leer", () => {
  const dir = tmp();
  setFlag(dir, "O/R", "M9", true);
  setFlag(dir, "o/r", "M9", true, "2027-01-15");
  setFlag(dir, "o/x", "M1", true);
  assert.deepEqual(flagsOf(dir, "o/r").map((f) => [f.step, f.due]), [["M9", "2027-01-15"]]);
  setFlag(dir, "o/r", "M9", false);
  assert.deepEqual([flagsOf(dir, "o/r").length, flagsOf(dir, "o/x").length], [0, 1]);
  writeFileSync(join(dir, "flags.json"), "kaputt");
  assert.deepEqual(flagsOf(dir, "o/x"), []);
  assert.deepEqual(["2027-01-15", "2027-02-30", "morgen"].map(validDay), [true, false, false]);
});

test("Fahne zieht alle offenen Vorgänger mit, Kreise im Plan stören nicht", () => {
  const m9 = plan.phases[0].steps.find((s) => s.id === "M9")!;
  assert.deepEqual(ancestors(plan, m9).map((s) => s.id).sort(), ["M1", "M3", "M5d", "M8"]);
  assert.deepEqual([...urgentSteps(plan, [{ step: "M9", at }]).keys()].map((s) => s.id).sort(), ["M3", "M5d", "M8", "M9"]);
  assert.deepEqual(flagStatus(plan, [{ step: "M9", at }, { step: "M1", at }, { step: "X1", at }]).map((f) => f.step), ["M9"], "fertige und unbekannte fallen weg");
  const loop = parsePlan("## S\n- [ ] A1 a (braucht: A2)\n- [ ] A2 b (braucht: A1)\n");
  assert.deepEqual(ancestors(loop, loop.phases[0].steps[0]).map((s) => s.id), ["A2"]);
});

test("Reihenfolge: Angefangenes, Fahnen, Einsatzplan, Plan, Nummer", () => {
  const open = [is(14), is(19), is(39), is(57), is(88, "accepting"), is(20, "working"), is(12)];
  const go = (o: Partial<Parameters<typeof byPriority>[1]> = {}) => byPriority(open, { plan, open, flags: [], order: [], ...o }).map((i) => i.number);
  assert.deepEqual(go(), [88, 20, 14, 57, 19, 39, 12]);
  assert.deepEqual(go({ order: ["#12", "H1"] }), [88, 20, 12, 39, 14, 57, 19]);
  assert.deepEqual(go({ flags: [{ step: "M9", at }], order: ["M8b", "M8"] }), [88, 20, 19, 14, 57, 39, 12], "Fahne vor Einsatzplan, der ordnet innerhalb der Kette");
  assert.deepEqual(go({ flags: [{ step: "M9", at }, { step: "M8b", due: "2027-01-01", at }] }), [88, 20, 57, 14, 19, 39, 12], "Termin zuerst");
  assert.deepEqual(byPriority(open, { flags: [{ step: "M9", at }], order: [] }).map((i) => i.number), [88, 20, 12, 14, 19, 39, 57], "ohne lesbaren Plan");
});

test("Einsatzplan: Reihenfolge, Abschnitte, Fragen, nur von berechtigten Autoren", async () => {
  const body = "Stand: heute\n\n## Reihenfolge\n1. M11a wird nachgebessert\n2. **#188** Abnahme\n- M3: danach\n- Unklar\n## Jetzt\nM11a läuft.\n\n## Fragen an dich\n- M8 teilen? Empfehlung: ja\n## Leer\n";
  const d = parseDispatch(body);
  assert.deepEqual(d, { order: ["M11a", "#188", "M3"], sections: [{ title: "Jetzt", text: "M11a läuft." }], questions: ["M8 teilen? Empfehlung: ja"] });
  assert.deepEqual(parseDispatch("## Fragen an dich\n- keine\n").questions, []);
  const list = [{ number: 1, url: "u1", body, author: { login: "fremd" }, updatedAt: "2026-12-28" }, { number: 2, url: "u2", body, author: { login: "ich" }, updatedAt: "2026-12-27" }];
  assert.equal((await fetchDispatch(async () => JSON.stringify(list), "o/r", (l) => l === "ich"))?.number, 2);
  assert.equal(await fetchDispatch(async () => "[]", "o/r", () => true), null);
});

test("Runner: Abnahme bekommt den Platz vor neuem Bau, Fahne schlägt Nummer, Pausen starten nichts", async () => {
  const { tick } = await import("./main.ts");
  setFactoryLogin("bot");
  const dir = tmp();
  const cfg = (extra = {}) => ({ repos: ["o/r"], label: "factory", maxParallel: 1, model: "opus", workflow: "kiro", pollSeconds: 60, jobTimeoutMinutes: 90, image: "x",
    dataDir: dir, containerMemory: "3g", maxReworks: 2, automation: { mode: "auto", scope: "all", window: null }, ...extra }) as any;
  let issues = [is(14), is(57), is(88, "accepting")].map((i) => ({ ...i, comments: [] }));
  const ran: string[][] = [], saved = (globalThis as any).Bun;
  (globalThis as any).Bun = { spawn(cmd: string[]) {
    ran.push(cmd);
    const a = cmd.join(" ");
    let out = "", code = 0;
    if (a.includes("contents/PLAN.md")) out = JSON.stringify({ type: "file", encoding: "utf8", content: PLAN });
    else if (a.includes("contents/") || a.includes("/branches/")) code = 1;
    else if (a.includes("--label einsatzplan")) out = "[]";
    else if (a.startsWith("gh issue list") && a.includes("--state open")) out = JSON.stringify(issues);
    else if (a.startsWith("gh issue list") || a.startsWith("gh pr list")) out = "[]";
    return { stdout: new Blob([out]).stream(), stderr: new Blob([code ? "HTTP 404" : ""]).stream(), kill() {}, exited: Promise.resolve(code) };
  } };
  const go = async (c = cfg()) => { ran.length = 0; await tick(c); return ran.filter((c) => c[0] === "docker" && c[1] === "run").map((c) => c.find((x) => x.startsWith("ISSUE="))); };
  try {
    assert.deepEqual(await go(), ["ISSUE=88"]);
    issues = [is(14), is(57)].map((i) => ({ ...i, comments: [] }));
    setFlag(dir, "o/r", "M8b", true);
    assert.deepEqual(await go(), ["ISSUE=57"]);

    const fresh = () => { issues = [is(14), is(57)].map((i) => ({ ...i, comments: [] })); };
    fresh();
    writeFileSync(join(dir, "rollout-pending"), "");
    assert.deepEqual(await go(), []);
    assert.match(consoleState.night.blocked, /Neue Version/);
    const { rmSync } = await import("node:fs");
    rmSync(join(dir, "rollout-pending"));

    writeFileSync(join(dir, "claude-limit.json"), JSON.stringify({ opus: { until: new Date(Date.now() + 3600_000).toISOString(), reason: "Claude-Kontingent für Opus leer" } }));
    assert.deepEqual(await go(), []);
    assert.match(consoleState.night.blocked, /Opus leer, weiter ab \d\d:\d\d Uhr/);
    assert.deepEqual(await go(cfg({ models: { check: "sonnet" } })), ["ISSUE=57"], "andere Modelle laufen weiter");
  } finally { (globalThis as any).Bun = saved; consoleState.plans.clear(); consoleState.issues.clear(); consoleState.openIssues.clear(); consoleState.dispatch.clear(); }
});
