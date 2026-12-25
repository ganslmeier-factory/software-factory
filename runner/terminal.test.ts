import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setAutopilot, autopilot, frame, login, resizeFrame, sessionName, socketRequest } from "./terminal.ts";
import { handler, publicConfig } from "./console.ts";
import { loadConfig } from "./main.ts";

const setup = (console: Record<string, unknown> = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "sf-terminal-")), path = join(dir, "config.json");
  writeFileSync(path, JSON.stringify({ repos: ["a/b"], dataDir: dir, console: { password: "pw", terminalPassword: "tpw", ...console } }));
  return { path, dir, h: handler(path), cfg: loadConfig(path) };
};
const auth = { authorization: "Basic " + btoa("factory:pw") };
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request("http://x" + path, { method: "POST", headers: { ...auth, "x-factory-console": "1", ...headers }, body: JSON.stringify(body) });
const cookie = async (h: any) => (await h(post("/api/terminal/login", { password: "tpw" }))).headers.get("set-cookie")!.split(";")[0];

test("Terminal: braucht Konsolen-Login und eigenes Passwort", async () => {
  const { h } = setup();
  assert.equal((await h(new Request("http://x/api/terminal"))).status, 401);
  assert.equal((await h(new Request("http://x/vendor/xterm.js"))).status, 401);
  assert.deepEqual(await (await h(new Request("http://x/api/terminal", { headers: auth }))).json(), { enabled: true, loggedIn: false });
  assert.equal((await h(post("/api/terminal/login", { password: "pw" }))).status, 401);
  assert.equal((await h(post("/api/terminal/autopilot", { on: true }))).status, 401);
  const r = await h(post("/api/terminal/login", { password: "tpw" }));
  assert.equal(r.status, 200);
  assert.match(r.headers.get("set-cookie")!, /HttpOnly; SameSite=Strict/);
});

test("Terminal: ohne terminalPassword aus, Passwort wird nie angezeigt", async () => {
  const { h, cfg } = setup({ terminalPassword: undefined });
  assert.deepEqual(await (await h(new Request("http://x/api/terminal", { headers: auth }))).json(), { enabled: false });
  assert.equal((await h(post("/api/terminal/login", { password: "" }))).status, 404);
  assert.equal((socketRequest(cfg, new Request("http://x/api/terminal/ws?repo=a/b")) as Response).status, 404);
  assert.equal(publicConfig({ console: { terminalPassword: "geheim" } }).console.terminalPassword, "***");
});

test("Terminal: Autopilot schaltet nur die Person um, das Steuer-Token nicht", async () => {
  const { h, cfg, dir } = setup();
  assert.equal(autopilot(cfg), false);
  const c = await cookie(h);
  assert.equal((await h(post("/api/terminal/autopilot", { on: true }, { cookie: c, "x-factory-console": "" }))).status, 403);
  assert.equal((await h(post("/api/terminal/autopilot", { on: "ja" }, { cookie: c }))).status, 400);
  assert.equal((await h(post("/api/terminal/autopilot", { on: true }, { cookie: c }))).status, 200);
  assert.equal(autopilot(cfg), true);
  assert.equal(statSync(join(dir, "terminal/control/autopilot.json")).mode & 0o777, 0o640);

  writeFileSync(join(dir, "terminal/control/token"), "steuer");
  const bearer = { authorization: "Bearer steuer" };
  assert.equal((await h(post("/api/terminal/autopilot", { on: false }, { ...bearer, cookie: c }))).status, 401);
  assert.equal((await h(new Request("http://x/api/config", { headers: bearer }))).status, 401);
  assert.equal((await h(new Request("http://x/", { headers: bearer }))).status, 401);
  assert.equal((await h(post("/api/config", { automation: { paused: true } }, bearer))).status, 200);
  assert.equal((await h(post("/api/config", { automation: { merge: "auto" } }, bearer))).status, 400, "Automerge nur durch die Person");
  assert.equal((await h(post("/api/config", { automation: { merge: "approve" } }, bearer))).status, 200);
  assert.equal((await h(post("/api/plan/merge", { repo: "a/b", issues: [1], auto: true }, bearer))).status, 401);
  assert.equal((await h(post("/api/config", { automation: { merge: "auto" } }))).status, 200);
  assert.equal((await h(post("/api/config", { console: { terminalPassword: "x" } }, bearer))).status, 400);
});

test("Terminal: WebSocket nur mit Cookie, von der eigenen Seite und für angebundene Repos", async () => {
  const { h, cfg } = setup();
  const c = await cookie(h);
  const ws = (q: string, headers: Record<string, string>) => socketRequest(cfg, new Request("http://x/api/terminal/ws?" + q, { headers: { host: "x", ...headers } }));
  const status = (r: any) => (r instanceof Response ? r.status : 101);
  assert.equal(status(ws("repo=a/b", { cookie: c })), 403);
  assert.equal(status(ws("repo=a/b", { cookie: c, origin: "http://boese" })), 403);
  assert.equal(status(ws("repo=a/b", { origin: "http://x" })), 401);
  assert.equal(status(ws("repo=c/d", { cookie: c, origin: "http://x" })), 404);
  const ok: any = ws("repo=a/b&cols=99999&rows=x", { cookie: c, origin: "http://x" });
  assert.deepEqual([ok.repo, ok.cols, ok.rows], ["a/b", 500, 24]);
});

test("Terminal: Pakete für die PTY-Brücke, Sitzungsname ohne Sonderzeichen", () => {
  assert.deepEqual([...frame(0, Buffer.from("ä"))], [0, 0, 0, 0, 2, 0xc3, 0xa4]);
  assert.deepEqual([...resizeFrame(120, 40)], [1, 0, 0, 0, 4, 0, 120, 0, 40]);
  assert.equal(sessionName("a.b/c:d"), "a_b_c_d");
});

test("Terminal: nach fünf Fehlversuchen eine Minute Pause", () => {
  const now = Date.now() + 1e9;
  login("p", "p", now);
  for (let i = 0; i < 5; i++) assert.equal(login("p", "x", now).error, "Passwort falsch");
  assert.match(login("p", "p", now).error!, /Zu viele/);
  assert.ok(login("p", "p", now + 60_001).cookie);
});
