import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parsePlan } from "./plan.ts";
import { BLOCK, layoutTree } from "./tree.ts";
import { ESCALATE_HOURS, nextUp, treeView, yourTurn } from "./planview.ts";
import { applyConfigUpdate, handler } from "./console.ts";
import { consoleState, type ConsoleIssue } from "./main.ts";
import { flagsOf } from "./schedule.ts";

const REPO = "a/b", NOW = Date.parse("2026-12-27T12:00:00Z");
const ago = (h: number) => new Date(NOW - h * 3600_000).toISOString();
const open = (number: number, title: string, ...labels: string[]) => ({ number, title, url: `https://github.com/a/b/issues/${number}`, body: "", labels: labels.map((name) => ({ name })) });
const issue = (number: number, stage: string, extra: Partial<ConsoleIssue> = {}): ConsoleIssue => ({ repo: REPO, number, title: `Aufgabe ${number}`, url: `u${number}`, stage, auto: true, since: ago(1), ...extra }) as ConsoleIssue;
const PLAN = `# Plan
## Phase A (aktuell)
- [x] A0 Fertig
- [ ] A1 Anfang: erster Teil (Notiz) #1
- [ ] A2 Mitte (braucht: A1) #2
- [ ] A3 Ende (braucht: A1, A2) #3
- [ ] A4 Allein #4
## Phase B
- [ ] B1 Später (braucht: A3)
`;
const plan = parsePlan(PLAN), all = [1, 2, 3, 4].map((n) => open(n, `Aufgabe ${n}`, "factory"));
const ctx = (extra: object = {}) => ({ repo: REPO, info: { state: "ok", plan, checkedAt: "" } as any, issues: [] as ConsoleIssue[], jobs: [], open: all, flags: [], mergeJobs: new Set<string>(), label: "factory", ...extra });

function overlaps(t: ReturnType<typeof layoutTree>) {
  return t.nodes.flatMap((a, i) => t.nodes.slice(i + 1).filter((b) => Math.abs(a.x - b.x) < BLOCK.w && Math.abs(a.y - b.y) < BLOCK.h).map((b) => `${a.key}/${b.key}`));
}

test("Baum: Fertiges fehlt, Nachfolger stehen unter ihren Vorgängern", () => {
  const t = layoutTree(plan, all), at = (k: string) => t.nodes.find((n) => n.key === k)!;
  assert.deepEqual(t.nodes.map((n) => n.key), ["A1", "A2", "A3", "A4", "B1"]);
  assert.equal(t.built, 1);
  assert.ok(at("A1").y < at("A2").y && at("A2").y < at("A3").y);
  assert.equal(at("A4").y, at("A1").y);
  assert.deepEqual(t.edges.map((e) => `${e.from}>${e.to}`).sort(), ["A1>A2", "A1>A3", "A2>A3"]);
  assert.deepEqual(at("B1").needs, ["A3"], "Vorgänger aus einer anderen Phase stehen als Text am Block");
  assert.deepEqual(overlaps(t), []);
});

test("Baum: volle Ebenen brechen um, Kreise hängen nicht", () => {
  const wide = layoutTree(parsePlan("# P\n## X\n" + Array.from({ length: 15 }, (_, i) => `- [ ] W${i + 1} Schritt`).join("\n")), []);
  assert.equal(wide.nodes.length, 15);
  assert.deepEqual(overlaps(wide), []);
  assert.ok(wide.nodes.every((n) => n.x >= 0 && n.x + BLOCK.w <= wide.width));
  const loop = layoutTree(parsePlan("# P\n## X\n- [ ] K1 Eins (braucht: K2)\n- [ ] K2 Zwei (braucht: K1)"), []);
  assert.equal(loop.nodes.length, 2);
  assert.deepEqual(overlaps(loop), []);
});

test("Blöcke: Stand, Kurztitel und Fahne samt Vorgängern", () => {
  const v = treeView(ctx({
    issues: [issue(1, "working"), issue(2, "new"), issue(4, "failed")], jobs: [{ repo: REPO, issue: 1, phase: "build", percent: 40 }],
    flags: [{ step: "A2", due: "2027-01-15", at: "" }],
  }) as any);
  const b = (k: string) => v.tree!.nodes.find((n) => n.key === k)!;
  assert.deepEqual([b("A1").kind, b("A1").short, b("A1").name], ["run", "Umsetzung, 40 %", "Anfang"]);
  assert.deepEqual([b("A2").kind, b("A2").short, b("A2").flag, b("A2").due], ["wait", "nach A1", true, "2027-01-15"]);
  assert.equal(b("A4").kind, "stuck");
  assert.equal(b("B1").kind, "wait");
  assert.deepEqual(v.tree!.nodes.filter((n) => n.urgent).map((n) => n.key), ["A1", "A2"]);
});

test("Blöcke: ohne lesbaren Plan gibt es keinen Baum", () => {
  assert.equal(treeView(ctx({ info: undefined }) as any).tree, null);
  assert.equal(treeView(ctx({ open: undefined }) as any).tree, null);
});

test("Nächste Plätze: Wartendes und Stockendes fehlt, Einsatzplan ordnet", () => {
  const issues = [issue(1, "new"), issue(2, "new"), issue(3, "question"), issue(4, "new")];
  assert.deepEqual(nextUp(ctx({ issues }) as any).map((i) => i.number), [1, 4]);
  assert.deepEqual(nextUp(ctx({ issues, dispatch: { number: 9, url: "", updatedAt: ago(0), sections: [], questions: [], order: ["A4"] } }) as any).map((i) => i.number), [4, 1]);
});

test("Du bist dran: Riker hat 24 Stunden Zeit, Design-Freigaben kommen sofort", () => {
  const dispatch = { number: 9, url: "e", updatedAt: ago(1), sections: [], questions: ["Darf ich?"], order: [] };
  const issues = [issue(1, "question"), issue(4, "rejected", { since: ago(ESCALATE_HOURS + 1) }), issue(5, "design_review"), issue(6, "review"), issue(2, "rejected", { since: ago(99) })];
  const c = { ...ctx({ issues, dispatch, mergeJobs: new Set<string>() }), lead: true, mergeOn: true } as any;
  const r = yourTurn(c, NOW);
  assert.deepEqual(r.turns.map((t) => t.text), ["Darf ich?", "#4 Aufgabe 4", "#5 Aufgabe 5", "#6 Aufgabe 6"], "#2 wartet nur auf A1");
  assert.equal(r.withLead, 1);
  assert.equal(yourTurn({ ...c, lead: false }, NOW).withLead, 0);
  assert.ok(yourTurn({ ...c, lead: false }, NOW).turns.some((t) => t.text.startsWith("#1 ")));
});

test("Du bist dran: alter oder fehlender Einsatzplan fällt auf", () => {
  const c = { ...ctx(), lead: true, mergeOn: true } as any;
  const old = { number: 9, url: "e", updatedAt: ago(9), sections: [], questions: [], order: [] };
  assert.match(yourTurn({ ...c, dispatch: old }, NOW).turns[0].text, /Riker meldet sich nicht/);
  assert.match(yourTurn({ ...c, dispatch: null }, NOW).turns[0].text, /noch keinen Einsatzplan/);
  assert.equal(yourTurn({ ...c, dispatch: undefined }, NOW).turns.length, 0, "noch nicht geladen");
  assert.equal(yourTurn({ ...c, dispatch: null, lead: false }, NOW).turns.length, 0);
});

test("Fahne setzen: nur mit Kopfzeile, gültigem Schritt und Datum", async () => {
  const dir = mkdtempSync(join(tmpdir(), "flag-")), path = join(dir, "config.json");
  writeFileSync(path, JSON.stringify({ repos: [REPO], label: "factory", dataDir: dir, model: "opus", maxParallel: 1, console: { password: "pw" } }));
  consoleState.plans.set(REPO, { state: "ok", plan, checkedAt: "" } as any);
  consoleState.openIssues.set(REPO, all as any);
  const h = handler(path);
  const post = (body: object, own = true) => h(new Request("http://x/api/plan/flag", { method: "POST", body: JSON.stringify(body), headers: { authorization: "Basic " + btoa("factory:pw"), ...(own ? { "x-factory-console": "1" } : {}) } }));
  const flag = { repo: REPO, step: "A2", on: true, due: "2027-01-15" };
  assert.equal((await post(flag, false)).status, 403);
  assert.equal((await post({ ...flag, due: "2027-02-31" })).status, 400);
  assert.equal((await post({ ...flag, repo: "x/y" })).status, 400);
  assert.equal((await post({ ...flag, step: "A0" })).status, 409, "schon fertig");
  assert.equal((await post(flag)).status, 200);
  assert.deepEqual(flagsOf(dir, REPO).map((f) => [f.step, f.due]), [["A2", "2027-01-15"]]);
  assert.equal((await post({ repo: REPO, step: "A2", on: false })).status, 200);
  assert.deepEqual(flagsOf(dir, REPO), []);
});

test("Projektleiter je Projekt: nur bekannte Repos, nur https", () => {
  const cfg = { repos: [REPO], model: "opus", maxParallel: 1 };
  assert.equal(applyConfigUpdate(cfg, { leads: { [REPO]: { provider: "claude", chatUrl: "https://claude.ai/x" } } }).config.leads[REPO].chatUrl, "https://claude.ai/x");
  assert.equal(applyConfigUpdate(cfg, { leads: { [REPO]: { chatUrl: "javascript:alert(1)" } } }).errors.length, 1);
  assert.equal(applyConfigUpdate(cfg, { leads: { "x/y": { chatUrl: "" } } }).errors.length, 1);
  assert.equal(applyConfigUpdate(cfg, { leads: { [REPO]: { provider: "openai" } } }).errors.length, 1);
});
