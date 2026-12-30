// Tests für Firmenhandbuch und Firmensprache (GitHub simuliert).
// Ausführen: node --test runner/handbook.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { companyPrompt, handbookFiles, languageOf, syncHandbook, validHandbookRepo } from "./handbook.ts";

const sha = (c: string) => c.repeat(40);
const blob = (path: string, extra = {}) => ({ path, type: "blob", mode: "100644", sha: sha("b"), size: 10, ...extra });
const DAY = 86400_000, T0 = Date.UTC(2026, 11, 30);

function github() {
  const g = { head: sha("1"), tree: [blob("README.md"), blob("roles/team.md")] as any[], down: false, calls: [] as string[], events: [] as string[],
    dir: mkdtempSync(join(tmpdir(), "sf-handbuch-")),
    gh: async (args: string[]) => {
      const a = args.join(" "); g.calls.push(a);
      if (g.down) throw new Error("HTTP 502");
      if (a.includes("/commits/HEAD")) return g.head + "\n";
      if (a.includes("/git/trees/")) return JSON.stringify({ truncated: false, tree: g.tree });
      // GitHub liefert base64 mit Zeilenumbrüchen
      return Buffer.from("Regel ä " + g.head[0]).toString("base64").replace(/(.{4})/g, "$1\n");
    },
    sync: (now = T0, repo = "o/handbook") => syncHandbook(g.gh, repo, g.dir, (e) => g.events.push(e), now) };
  return g;
}

test("Handbuch: holt den Stand einmal und fragt erst nach zehn Minuten wieder nach", async () => {
  const g = github(), dir = (await g.sync())!;
  assert.equal(readFileSync(join(dir, "roles/team.md"), "utf8"), "Regel ä 1");
  const n = g.calls.length;
  assert.equal(await g.sync(T0 + 5 * 60_000), dir);
  assert.equal(g.calls.length, n, "kein weiterer Aufruf");
  assert.equal(await g.sync(T0 + 11 * 60_000), dir);
  assert.equal(g.calls.length, n + 1, "nur nach dem Commit gefragt");
});

test("Handbuch: neuer Stand liegt daneben, der alte bleibt für laufende Container und verschwindet später", async () => {
  const g = github(), old = (await g.sync())!;
  g.head = sha("2");
  const next = (await g.sync(T0 + 3600_000))!;
  assert.notEqual(next, old);
  assert.ok(existsSync(join(old, "README.md")));
  g.head = sha("3");
  await g.sync(T0 + 3 * DAY);
  assert.deepEqual(readdirSync(join(g.dir, "handbook")).sort(), [sha("3"), "state.json"].sort());
});

test("Handbuch: ohne GitHub gilt der letzte Stand, ohne letzten Stand keiner. Ein anderes Repo erbt nichts", async () => {
  const g = github(), dir = await g.sync();
  g.down = true;
  assert.equal(await g.sync(T0 + DAY), dir);
  assert.equal(await g.sync(T0 + DAY, "o/anderes"), null);
  assert.ok(g.events.includes("handbook:error"));
  const leer = github(); leer.down = true;
  assert.equal(await leer.sync(), null);
});

test("Handbuch: nur einfache Markdown-Dateien, keine Links, keine Ausbrüche aus dem Ordner", () => {
  const files = handbookFiles({ tree: [blob("README.md"), blob("a/b.md"), blob("../x.md"), blob("a/../../x.md"), blob("/etc/x.md"), blob(".github/x.md"),
    blob("run.sh"), blob("link.md", { mode: "120000" }), blob("sub.md", { type: "commit", mode: "160000" }), blob("riesig.md", { size: 1e6 }), blob("ordner", { type: "tree", mode: "040000" })] });
  assert.deepEqual(files.map((f) => f.path), ["README.md", "a/b.md"]);
  assert.throws(() => handbookFiles({ truncated: true, tree: [blob("README.md")] }), /unvollständig/);
  assert.throws(() => handbookFiles({ tree: [blob("run.sh")] }), /keine Markdown/);
  assert.throws(() => handbookFiles({ tree: Array.from({ length: 51 }, (_, i) => blob(`f${i}.md`)) }), /mehr als/);
});

test("Handbuch: Dateien sind für den Nutzer im Container lesbar", async () => {
  const dir = (await github().sync())!;
  assert.equal(statSync(join(dir, "README.md")).mode & 0o044, 0o044);
  assert.equal(statSync(join(dir, "roles")).mode & 0o055, 0o055);
});

test("Firmensprache und Repo-Name: Unbekanntes ändert nichts", () => {
  assert.deepEqual([undefined, "", "fr", "EN", 1, "de"].map(languageOf), ["de", "de", "de", "de", "de", "de"]);
  assert.equal(languageOf("en"), "en");
  assert.deepEqual(["o/r", "o/r.x", "r", "", "o/r/x", "o/r --x", undefined].map(validHandbookRepo), [true, true, false, false, false, false, false]);
});

test("Zusatz zum Auftrag: leer ohne Einstellung, sonst Rolle, Vorrang und Schlüsselwörter", () => {
  assert.equal(companyPrompt("build", "de", false), "");
  const both = companyPrompt("build", "en", true);
  assert.match(both, /\/handbook\/README\.md/);
  assert.match(both, /\*\*Torres\*\*/);
  assert.match(both, /gelten Factory-Playbook/);
  assert.match(both, /Handbuch ist intern/);
  // Diese Wörter liest die Factory aus (picks.ts, plan.ts, progress.ts, main.ts)
  for (const k of ["Spec:", "Plan-Schritt:", "Design-Freigabe: ja", "(Mensch)", "(braucht: …)", "(aktuell)"]) assert.ok(both.includes("`" + k + "`"), k);
  assert.doesNotMatch(companyPrompt("accept", "de", true), /Englisch/);
  assert.doesNotMatch(companyPrompt("accept", "en", false), /handbook/);
});
