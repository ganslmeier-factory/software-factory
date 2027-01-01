import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { history } from "./history.ts";
import { parseReflog, rollouts, titlesOf } from "./rollouts.ts";
import { byHuman, collectSignals, defectKind, readSignals, readStore } from "./signals.ts";

test("Fehlerart aus Label und Titel", () => {
  assert.equal(defectKind("Bug: page fails", []), "bug");
  assert.equal(defectKind("Seite leer", ["Bug"]), "bug");
  assert.equal(defectKind("Debug-Seite bauen", []), null);
  assert.equal(defectKind("Testreihe rot", ["nightly"]), "suite");
  assert.equal(defectKind("A1 Nacharbeit: Rollen", []), "followup");
  assert.equal(defectKind("A1 Nacharbeit Teil 1: Rollen", []), "followup");
  assert.equal(defectKind("A1 Nacharbeit Teil 2: Rollen", []), null);
});

test("Mensch oder Claude in seinem Namen", () => {
  const user = { login: "mensch", type: "User" };
  assert.equal(byHuman({ user, body: "design-ok" }), true);
  assert.equal(byHuman({ user, body: "ok", performed_via_github_app: { slug: "claude" } }), false);
  assert.equal(byHuman({ user, body: "🧭 Riker: weiter" }), false);
  assert.equal(byHuman({ user, body: "<!-- software-factory:failed:build -->\nText" }), false);
  assert.equal(byHuman({ user: { login: "x[bot]", type: "Bot" }, body: "ok" }), false);
});

const user = { login: "mensch", type: "User" }, bot = { login: "f[bot]", type: "Bot" };
function fakeGh(data: Record<string, any[]>, calls: string[] = []) {
  return async (args: string[]) => {
    calls.push(args[1]);
    const u = new URL("http://x/" + args[1]), kind = u.pathname.replace("/repos/o/r/", ""), page = Number(u.searchParams.get("page"));
    return JSON.stringify(data[kind].slice((page - 1) * 100, page * 100));
  };
}
const data = {
  issues: [
    { number: 1, title: "Schritt", created_at: "2026-12-20T08:00:00Z", labels: [] },
    { number: 2, title: "Testreihe", created_at: "2026-12-22T08:00:00Z", closed_at: "2026-12-24T08:00:00Z", labels: [{ name: "nightly" }] },
    { number: 3, title: "Testreihe", created_at: "2026-12-23T08:00:00Z", closed_at: "2026-12-23T09:00:00Z", labels: [{ name: "nightly" }] }, // derselbe Fehler
    { number: 4, title: "Bug: kaputt", created_at: "2026-12-23T08:00:00Z", labels: [] },
    { number: 10, title: "Bug im Titel eines PR", created_at: "2026-12-23T08:00:00Z", labels: [], pull_request: {} },
  ],
  pulls: [
    { number: 10, head: { ref: "factory/1" }, merged_at: "2026-12-22T10:00:00Z", updated_at: "2026-12-22T10:00:00Z" },
    { number: 11, head: { ref: "factory/spec-5" }, merged_at: "2026-12-22T09:00:00Z", updated_at: "2026-12-22T09:00:00Z" },
    { number: 12, head: { ref: "factory/6" }, merged_at: "2026-12-22T08:30:00Z", updated_at: "2026-12-22T08:30:00Z" },
    { number: 13, head: { ref: "andere" }, merged_at: "2026-12-22T08:00:00Z", updated_at: "2026-12-22T08:00:00Z" },
  ],
  "issues/comments": [
    { id: 1, issue_url: "x/issues/1", created_at: "2026-12-22T09:50:00Z", user, body: "bitte mergen" },
    { id: 2, issue_url: "x/issues/12", created_at: "2026-12-22T08:30:01Z", user, body: "<!-- software-factory:automerge -->\n### 🤖 Automatisch gemergt" },
    { id: 3, issue_url: "x/issues/12", created_at: "2026-12-22T08:30:01Z", user, body: "🧭 Riker: weiter" },
  ],
  "issues/events": [
    { id: 1, event: "merged", issue: { number: 10 }, actor: user, created_at: "2026-12-22T10:00:00Z" }, // 10 min nach dem Kommentar
    { id: 2, event: "merged", issue: { number: 11 }, actor: user, created_at: "2026-12-22T09:00:00Z" },
    { id: 3, event: "merged", issue: { number: 12 }, actor: user, created_at: "2026-12-22T08:30:00Z" }, // Automerge unter dem Login des Menschen
    { id: 4, event: "merged", issue: { number: 13 }, actor: user, created_at: "2026-12-22T08:00:00Z" }, // kein PR der Factory
    { id: 5, event: "labeled", label: { name: "design-ok" }, issue: { number: 7 }, actor: user, created_at: "2026-12-21T08:00:00Z" },
    { id: 6, event: "labeled", label: { name: "design-ok" }, issue: { number: 8 }, actor: user, performed_via_github_app: { slug: "claude" }, created_at: "2026-12-21T08:00:00Z" },
    { id: 7, event: "merged", issue: { number: 11 }, actor: bot, created_at: "2026-12-20T08:00:00Z" },
  ],
};

test("Signale: abrufen, auswerten, nur Neues nachladen", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-sig-")), t0 = Date.parse("2026-12-24T12:00:00Z");
  assert.equal(readSignals(dir, ["o/r"]), null);
  assert.equal(await collectSignals(fakeGh(data), dir, "o/r", t0), true);
  const s = readSignals(dir, ["o/r"])!;
  assert.deepEqual(s.merges.map((m) => m.issue).sort(), [1, 6]);
  assert.deepEqual(s.defects.map((d) => [d.issue, d.kind]), [[2, "suite"], [4, "bug"]]);
  assert.deepEqual(s.interventions.map((i) => i.issue), [7, 5, 1]);
  assert.ok(!JSON.stringify(readStore(dir, "o/r")).includes("kaputt")); // keine Inhalte
  assert.equal(readSignals(dir, ["o/r", "o/neu"]), null);
  // Innerhalb einer Stunde kein Abruf, danach nur seit dem letzten
  assert.equal(await collectSignals(fakeGh(data), dir, "o/r", t0 + 60_000), false);
  const calls: string[] = [];
  const next = { ...data, issues: [{ ...data.issues[3], title: "Kein Fehler" }], "issues/comments": [] };
  assert.equal(await collectSignals(fakeGh(next, calls), dir, "o/r", t0 + 2 * 3600_000), true);
  assert.ok(calls[0].includes("since=2026-12-24T11:50:00.000Z"));
  assert.deepEqual(readSignals(dir, ["o/r"])!.defects.map((d) => d.issue), [2]);
  assert.equal(readSignals(dir, ["o/r"])!.interventions.length, 3);
  // Ein Fehler mittendrin lässt den alten Stand stehen
  await assert.rejects(collectSignals(async () => { throw new Error("502"); }, dir, "o/r", t0 + 9 * 3600_000));
  assert.equal(readStore(dir, "o/r")!.at, "2026-12-24T14:00:00.000Z");
});

test("Kernzahlen: je Woche aus Läufen und Signalen", () => {
  const row = (t: string, issue: number, phase: string, status: string, costUsd: number | null = 0, repo = "o/r") => JSON.stringify({ t, repo, issue, phase, status, seconds: 0, costUsd });
  const metrics = [
    row("2026-12-21T10:00:00Z", 1, "check", "approved", 1, "alt/R"), // vor dem Umzug des Repos
    row("2026-12-21T12:00:00Z", 1, "accept", "interrupted", null),
    row("2026-12-21T13:00:00Z", 1, "accept", "review", 2),
    row("2026-12-21T12:00:00Z", 6, "build", "accepting", 5), // Anfang fehlt
    row("2026-12-21T14:00:00Z", 6, "accept", "working", 5),
  ].join("\n");
  const signals = {
    merges: [{ repo: "o/r", issue: 1, t: "2026-12-21T20:00:00Z" }, { repo: "o/r", issue: 6, t: "2026-12-22T20:00:00Z" }],
    defects: [{ repo: "o/r", issue: 9, t: "2026-12-23T08:00:00Z", kind: "bug" as const }],
    interventions: [1, 2, 3].map((issue) => ({ repo: "o/r", issue, t: "2026-12-23T08:00:00Z" })),
  };
  const now = Date.parse("2026-12-29T15:00:00Z");
  const h = history(metrics, now, { signals, rollouts: [{ at: "2026-12-22T23:30:00Z", titles: ["A"] }, { at: "2026-11-01T00:00:00Z", titles: ["alt"] }] });
  assert.deepEqual(h.weeks[0].kpi, { firstPassPct: 50, defectsPerMerge: 0.5, interventionsPerMerge: 1.5, costPerMerge: 3, leadMedian: 10, leadP90: 10 });
  assert.deepEqual([h.weeks[0].merged, h.weeks[0].mergeCosts.length], [2, 1]);
  assert.deepEqual(h.weeks[1].kpi, { firstPassPct: null, defectsPerMerge: null, interventionsPerMerge: null, costPerMerge: null, leadMedian: null, leadP90: null });
  assert.deepEqual(h.rollouts.map((r) => [r.day, r.part]), [["2026-12-23", 0.02]]); // 00:30 in Berlin
  // Ohne Abruf ist die Zahl unbekannt, nicht null Fehler
  assert.deepEqual([history(metrics, now).weeks[0].defects, history(metrics, now).weeks[0].interventions], [null, null]);
});

test("Updates: Rücksprünge und Zweigwechsel zählen nicht", () => {
  const [a, b, c, d] = ["a", "b", "c", "d"].map((x) => x.repeat(40)), line = (f: string, t: string, s: number, m: string) => `${f} ${t} root <root@x> ${s} +0000\t${m}`;
  const log = [line("0".repeat(40), a, 1, "clone: from x"), line(a, b, 1000, "pull --ff-only: Fast-forward"), line(b, c, 2000, "merge origin/main: Fast-forward"), line(c, b, 2100, "reset: moving to " + b),
    line(b, d, 3000, "merge origin/main: Fast-forward"), line(d, a, 4000, "checkout: moving from main to x")].join("\n");
  assert.deepEqual(parseReflog(log).map((x) => [x.to[0], x.at]), [["b", "1970-01-01T00:16:40.000Z"], ["d", "1970-01-01T00:50:00.000Z"]]);
  assert.deepEqual(titlesOf("Merge pull request #2 from x/y\x1fZweiter\n\x1e\nDirekt\x1f\x1e"), ["Direkt", "Zweiter"]);
});

test("Updates: aus einem echten Repo", () => {
  const up = mkdtempSync(join(tmpdir(), "sf-up-")), srv = join(mkdtempSync(join(tmpdir(), "sf-srv-")), "r");
  const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@x", ...a], { cwd, stdio: "pipe" });
  git(up, "init", "-q", "-b", "main"); git(up, "commit", "-q", "--allow-empty", "-m", "Start");
  git(up, "clone", "-q", up, srv);
  git(up, "commit", "-q", "--allow-empty", "-m", "Merge pull request #1 from a/b", "-m", "Schneller bauen");
  git(srv, "pull", "-q", "--ff-only");
  assert.deepEqual(rollouts(srv).map((r) => r.titles), [["Schneller bauen"]]);
  assert.deepEqual(rollouts("/gibt/es/nicht"), []);
});
