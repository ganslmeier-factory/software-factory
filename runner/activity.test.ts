import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activityView, applyReport, readActivities, type Activity } from "./activity.ts";
import { handler } from "./console.ts";

const T0 = Date.parse("2026-12-23T12:00:00Z");
const start = { id: "lauf-0001", project: "Projekt A", title: "deploy" };

test("Aktivität: Start, Schritt, Ende; Zeiten setzt die Factory", () => {
  let { list } = applyReport([], { ...start, elapsedSeconds: 60 }, T0);
  assert.equal(list[0].startedAt, "2026-12-23T11:59:00.000Z");
  ({ list } = applyReport(list, { id: start.id, step: "Paket\n bauen" }, T0 + 1000));
  assert.equal(list[0].step, "Paket bauen");
  assert.equal(list[0].title, "deploy");
  ({ list } = applyReport(list, { id: start.id, state: "ok", summary: "ok=3" }, T0 + 5000));
  assert.equal(list[0].finishedAt, "2026-12-23T12:00:05.000Z");
  ({ list } = applyReport(list, { id: start.id, state: "running" }, T0 + 6000));
  assert.equal(list[0].state, "ok", "verspätete Meldung öffnet nicht wieder");
  assert.equal(list.length, 1);
});

test("Aktivität: ungültige Meldungen ändern nichts, Zugangsdaten werden entfernt", () => {
  for (const bad of [null, [], "x", {}, { ...start, id: "../../x" }, { ...start, state: "yolo" }, { ...start, step: 5 }, { ...start, ttlSeconds: -1 }, { ...start, title: " " }]) {
    const r = applyReport([], bad, T0);
    assert.ok(r.error, JSON.stringify(bad));
    assert.deepEqual(r.list, []);
  }
  assert.equal(applyReport([], { id: "unbekannt1", step: "x" }, T0).status, 404);
  assert.doesNotMatch(applyReport([], { ...start, step: "GH_TOKEN=abc" }, T0).list[0].step, /abc/);
});

test("Aktivität: Ansicht mit Stille, verlorenen und alten Läufen", () => {
  const a = (id: string, minutesAgo: number, over: Partial<Activity> = {}): Activity => {
    const t = new Date(T0 - minutesAgo * 60_000).toISOString();
    return { id, project: "P", title: "t", step: "", state: "running", summary: "", startedAt: t, updatedAt: t, finishedAt: "", ttlSeconds: 300, ...over };
  };
  const done = (id: string, m: number) => a(id, m, { state: "ok", finishedAt: new Date(T0 - m * 60_000).toISOString() });
  const v = activityView([a("frisch", 1), a("still", 10), a("verloren", 25 * 60), done("neu", 5), done("alt", 25 * 60)], T0);
  assert.deepEqual(v.running.map((x) => [x.id, x.stale]), [["still", true], ["frisch", false]]);
  assert.deepEqual(v.recent.map((x) => [x.id, x.state]), [["verloren", "lost"], ["neu", "ok"]]);
});

function setup(activityToken?: string) {
  const dir = mkdtempSync(join(tmpdir(), "sf-act-"));
  const path = join(dir, "config.json");
  writeFileSync(path, JSON.stringify({ repos: [], dataDir: dir, console: { password: "pw", statusToken: "lesen", activityToken } }));
  return { dir, h: handler(path) };
}
const report = (body: unknown, token = "melden") => new Request("http://x/api/activity", {
  method: "POST", headers: { authorization: `Bearer ${token}` }, body: typeof body === "string" ? body : JSON.stringify(body),
});

test("Aktivität: eigenes Token öffnet nur das Melden", async () => {
  const { dir, h } = setup("melden");
  assert.equal((await h(report(start, "lesen"))).status, 401);
  assert.equal((await h(report(start, ""))).status, 401);
  assert.equal((await h(report("{"))).status, 400);
  assert.equal((await h(report("x".repeat(9000)))).status, 413);
  assert.equal((await h(report({ ping: true }))).status, 200);
  assert.deepEqual(readActivities(dir), []);
  assert.equal((await h(report(start))).status, 200);
  const bearer = { authorization: "Bearer melden" };
  for (const p of ["/", "/api/state", "/api/config", "/api/status"]) assert.equal((await h(new Request("http://x" + p, { headers: bearer }))).status, 401, p);
  const basic = { authorization: "Basic " + btoa("factory:pw") };
  const s = await (await h(new Request("http://x/api/state", { headers: basic }))).json();
  assert.equal(s.activities.running[0].project, "Projekt A");
  assert.equal(s.activities.enabled, true);
  assert.doesNotMatch(await (await h(new Request("http://x/api/config", { headers: basic }))).text(), /melden/);
});

test("Aktivität: ohne Token in der Config ist das Melden aus", async () => {
  const { h } = setup();
  for (const t of ["", "undefined", "melden"]) assert.equal((await h(report(start, t))).status, 401);
});

const CLIENT = new URL("../clients/factory_activity.py", import.meta.url).pathname;

test("Meldebefehl: run meldet Ergebnis und behält den Exit-Code, auch ohne Factory", async () => {
  const { dir, h } = setup("melden");
  const srv = createServer(async (q, r) => {
    const chunks: Buffer[] = [];
    for await (const c of q) chunks.push(c as Buffer);
    const res = await h(new Request("http://x" + q.url, { method: q.method, headers: q.headers as any, body: Buffer.concat(chunks) }));
    r.writeHead(res.status).end(await res.text());
  });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const run = (args: string[], u = url) => new Promise<{ code: number | null; out: string }>((ok) => {
    const p = spawn("python3", [CLIENT, ...args], { cwd: dir, env: { ...process.env, FACTORY_ACTIVITY_URL: u, FACTORY_ACTIVITY_TOKEN: "melden" }, stdio: ["ignore", "pipe", "ignore"] });
    let out = ""; p.stdout.on("data", (d) => out += d); p.on("close", (code) => ok({ code, out: out.trim() }));
  });
  const until = async (f: () => boolean) => { for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 100)); assert.ok(f()); };
  try {
    assert.equal((await run(["check"])).code, 0);
    assert.equal((await run(["run", "--project", "P", "--title", "kaputt", "--", "sh", "-c", "echo da; exit 3"])).code, 3);
    await until(() => readActivities(dir).some((a) => a.title === "kaputt" && a.state === "failed" && a.summary === "Exit-Code 3"));
    const { out: id } = await run(["start", "--project", "P", "--title", "von Hand"]);
    assert.equal((await run(["step", id, "Schritt 2"])).code, 0);
    assert.equal((await run(["end", id, "ok"])).code, 0);
    const a = readActivities(dir).find((x) => x.id === id)!;
    assert.deepEqual([a.step, a.state, a.ttlSeconds], ["Schritt 2", "ok", 7200]);
    assert.equal((await run(["run", "--project", "P", "--title", "x", "--", "true"], "http://127.0.0.1:1")).code, 0);
  } finally { srv.close(); }
});
