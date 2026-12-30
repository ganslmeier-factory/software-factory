// Tests für die tägliche Auswertung durch Data (GitHub und Docker simuliert).
// Ausführen: node --test runner/improve.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { improveAt, improveDue, inboxRepo, lastReport, parseRequests, readInbox, saveReport, sendRequests } from "./improve.ts";
import { applyConfigUpdate } from "./console.ts";
import { tick } from "./main.ts";

const at = (s: string) => Date.parse(s);
const row = (t: string, phase = "build") => JSON.stringify({ t, repo: "o/r", issue: 1, phase, status: "accepting", seconds: 60 }) + "\n";

test("Fällig einmal am Tag ab der Uhrzeit (deutsche Zeit) und nur mit neuen Zahlen", () => {
  const m = row("2026-12-30T01:00:00Z"), last = at("2026-12-29T04:10:00Z");
  assert.equal(improveDue({}, m, last, at("2026-12-30T03:59:00Z")), false); // 04:59 in Berlin
  assert.equal(improveDue({}, m, last, at("2026-12-30T04:00:00Z")), true);
  assert.equal(improveDue({ everyDays: 0 }, m, last, at("2026-12-30T04:00:00Z")), true); // alte Beispiel-Config
  assert.equal(improveDue({}, m, null, at("2026-12-30T12:00:00Z")), true);
  assert.equal(improveDue({}, m, at("2026-12-30T04:00:00Z"), at("2026-12-30T20:00:00Z")), false); // heute schon
  assert.equal(improveDue({}, row("2026-12-28T01:00:00Z"), last, at("2026-12-30T04:00:00Z")), false); // nichts Neues
  assert.equal(improveDue({}, row("2026-12-30T01:00:00Z", "improve"), last, at("2026-12-30T04:00:00Z")), false); // nur er selbst
  assert.equal(improveDue({ everyDays: 3 }, m, last, at("2026-12-30T04:00:00Z")), false);
  assert.equal(improveDue({ at: "" }, m, last, at("2026-12-30T12:00:00Z")), false);
  assert.equal(improveAt({ at: "25:00" }), "05:00");
});

test("Konsole: Uhrzeit setzen, ausschalten, Unsinn ablehnen, übrige Felder behalten", () => {
  assert.deepEqual(applyConfigUpdate({ improve: { inboxRepo: "o/x" } }, { improveAt: "06:15" }).config.improve, { inboxRepo: "o/x", at: "06:15" });
  assert.equal(applyConfigUpdate({}, { improveAt: "" }).config.improve.at, "");
  assert.equal(applyConfigUpdate({}, { improveAt: "7" }).errors.length, 1);
});

test("Anfragen: Unbekanntes aus dem Container wird verworfen", () => {
  assert.deepEqual(parseRequests({ an: "obrien" }), []);
  assert.deepEqual(parseRequests([null, { an: "toString", titel: "x", text: "y" }, { an: "obrien", titel: "x" }, { issue: "3; rm", text: "y" }, { an: "obrien", titel: " CPU\n Last ", text: " t " }, { issue: 4, text: "ok", erledigt: true }]),
    [{ an: "obrien", titel: "CPU Last", text: "t" }, { issue: 4, text: "ok", erledigt: true }]);
});

function github(priv = true) {
  const calls: { a: string; input?: string }[] = [];
  const gh = async (args: string[], input?: string) => {
    const a = args.join(" "); calls.push({ a, input });
    if (a.startsWith("api repos/")) return `${priv}\n`;
    if (a.startsWith("issue list") && a.includes("fuer-obrien")) return JSON.stringify([
      { number: 4, title: "RAM", body: "b", state: "OPEN", updatedAt: "2026-12-29T00:00:00Z", comments: [{ author: { login: "obrien" }, createdAt: "x", body: "5,8 GB" }] },
      { number: 2, title: "Alt", body: "b", state: "CLOSED", updatedAt: "2026-11-01T00:00:00Z", comments: [] }]);
    if (a.startsWith("issue list")) return "[]";
    return "";
  };
  return { gh, calls };
}

test("Postfach: offene Anfragen samt Antworten, alte erledigte nicht, nie aus einem öffentlichen Repo", async () => {
  const items = await readInbox(github().gh, "o/factory", at("2026-12-30T00:00:00Z"));
  assert.deepEqual(items.map((i) => [i.issue, i.an, i.offen, i.antworten[0].text]), [[4, "obrien", true, "5,8 GB"]]);
  await assert.rejects(readInbox(github(false).gh, "o/factory"), /nicht privat/);
  assert.equal(inboxRepo(undefined, "o/software-factory"), "o/factory");
});

test("Anfragen senden: höchstens drei neue, keine doppelten, Antworten nur im Postfach, Geheimes entfernt", async () => {
  const { gh, calls } = github(), neu = (titel: string) => ({ an: "obrien" as const, titel, text: "geheim" });
  const r = await sendRequests(gh, "o/factory", [neu("ram"), neu("A"), neu("B"), neu("C"), neu("D"), { issue: 4, text: "danke", erledigt: true }, { issue: 99, text: "fremd", erledigt: true }],
    (s) => s.replace("geheim", "***"));
  assert.deepEqual(r, { created: 3, answered: 1 });
  const created = calls.filter((c) => c.a.startsWith("issue create"));
  assert.deepEqual(created.map((c) => c.a.match(/--title (\S+)/)![1]), ["A", "B", "C"]);
  assert.match(created[0].input!, /^\*\*\*/);
  assert.ok(calls.some((c) => c.a === "issue close 4 -R o/factory"));
  assert.ok(!calls.some((c) => c.a.includes("99")));
  const pub = github(false);
  await assert.rejects(sendRequests(pub.gh, "o/factory", [neu("A")]), /nicht privat/);
  assert.ok(!pub.calls.some((c) => c.a.startsWith("issue create")));
});

test("Ganzer Tag im Runner: startet vor den Projekten, legt Zahlen bereit, übernimmt Bericht und Anfragen", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-data-")), work = join(dir, "improve-work");
  mkdirSync(work);
  writeFileSync(join(dir, "metrics.jsonl"), row(new Date(Date.now() - 60_000).toISOString()));
  writeFileSync(join(work, "bericht.md"), "von gestern");
  const calls: string[][] = [], bodies: string[] = [];
  let ended = false;
  (globalThis as any).Bun = { spawn(cmd: string[], opts: any) {
    const a = cmd.join(" "); calls.push(cmd);
    let out = "";
    if (a.startsWith("gh api repos/o/factory")) out = "true\n";
    else if (a.startsWith("gh issue list")) out = "[]";
    else if (a.startsWith("docker ps") && a.includes("sf.improve") && ended) out = "sf-improve|exited|1 minute ago\n";
    return { stdout: new Blob([out]).stream(), stderr: new Blob([""]).stream(), kill() {},
      exited: (async () => { if (a.startsWith("gh issue create")) bodies.push(await opts.stdin.text()); return 0; })() };
  } };
  const cfg: any = { repos: [], label: "factory", maxParallel: 1, model: "opus", workflow: "kiro", pollSeconds: 60, jobTimeoutMinutes: 90, image: "x", dataDir: dir,
    containerMemory: "3g", maxReworks: 2, factoryRepo: "o/software-factory", improve: { at: "00:00" } };
  await tick(cfg);
  const run = calls.find((c) => c[0] === "docker" && c[1] === "run")!;
  assert.ok(run?.includes(`${join(dir, "improve-reports")}:/data/berichte:ro`));
  assert.ok(!existsSync(join(work, "bericht.md")));
  const z = JSON.parse(readFileSync(join(work, "zahlen.json"), "utf8"));
  assert.deepEqual([z.letzteAuswertung, z.days.at(-1).runs + (z.days.at(-2)?.runs ?? 0)], [null, 1]);
  assert.deepEqual(JSON.parse(readFileSync(join(work, "postfach.json"), "utf8")), { erreichbar: true, eintraege: [] });

  writeFileSync(join(work, "bericht.md"), "Zwei Fehlschläge.");
  writeFileSync(join(work, "anfragen.json"), JSON.stringify([{ an: "obrien", titel: "CPU", text: "Bitte 7 Tage" }]));
  ended = true; calls.length = 0;
  await tick(cfg);
  assert.equal(lastReport(dir)!.text, "Zwei Fehlschläge.\n");
  assert.match(bodies[0], /^Bitte 7 Tage/);
  assert.ok(!calls.some((c) => c[1] === "run"), "am selben Tag kein zweiter Lauf");
});

test("Konsole zeigt den neuesten Bericht", () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-data-"));
  assert.equal(lastReport(dir), null);
  saveReport(dir, "alt", at("2026-12-29T04:00:00Z")); saveReport(dir, "neu", at("2026-12-30T04:00:00Z"));
  assert.deepEqual(lastReport(dir), { day: "2026-12-30", text: "neu\n" });
});
