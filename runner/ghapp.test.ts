// Tests für die Anmeldung als GitHub App. Ausführen: node --test runner/ghapp.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createVerify, generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppAuth, PERMISSIONS, appJwt, jobToken, plainLogin, renewTokens, repoOfArgs } from "./ghapp.ts";
import { uploadShots } from "./main.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "sf-app-"));
const keys = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs1", format: "pem" } });
const keyFile = join(tmp(), "app.pem");
writeFileSync(keyFile, keys.privateKey);

function setup(fail = "") {
  const calls: { path: string; method: string; body: any }[] = [];
  let n = 0;
  const http = async (url: string, init: any) => {
    const path = url.replace("https://api.github.com", "");
    calls.push({ path, method: init.method, body: init.body && JSON.parse(init.body) });
    if (fail && path.includes(fail)) return new Response('{"message":"kaputt"}', { status: 422 });
    const data = path === "/app" ? { slug: "fabrik" } : path.startsWith("/app/installations?") ? [{ id: 11, account: { login: "Org" } }, { id: 12, account: { login: "aus" }, suspended_at: "x" }]
      : path.startsWith("/users/") ? { id: 77 } : { token: `t${++n}` };
    return new Response(JSON.stringify(data));
  };
  return { calls, auth: new AppAuth({ clientId: "Iv1", keyFile }, http as any) };
}

test("JWT: gültig unterschrieben, unter zehn Minuten", () => {
  const [h, p, s] = appJwt({ clientId: "Iv1", keyFile }, 1_000_000_000).split(".");
  assert.ok(createVerify("RSA-SHA256").update(`${h}.${p}`).verify(keys.publicKey, s, "base64url"));
  const c = JSON.parse(Buffer.from(p, "base64url").toString());
  assert.equal(c.iss, "Iv1");
  assert.ok(c.exp - c.iat <= 600);
});

test("Token: nur das eine Repo und die Rechte der Station, danach aus dem Speicher", async () => {
  const { auth, calls } = setup();
  await auth.refresh();
  assert.deepEqual(["org/a", "ORG/b", "aus/a", "fremd/a"].map((r) => auth.covers(r)), [true, true, false, false]);
  calls.length = 0;
  const now = Date.now();
  assert.equal(await auth.token("org/a", "accept", now), "t1");
  assert.equal(await auth.token("org/a", "accept", now + 60_000), "t1");
  assert.equal(await auth.token("org/a", "build", now), "t2");
  assert.equal(await auth.token("org/a", "accept", now + 26 * 60_000), "t3");
  assert.deepEqual(calls[0], { path: "/app/installations/11/access_tokens", method: "POST", body: { repositories: ["a"], permissions: PERMISSIONS.accept } });
  for (const r of ["check", "accept", "preview"] as const) assert.equal(PERMISSIONS[r].contents, "read", r);
  for (const p of Object.values(PERMISSIONS)) assert.equal(p.workflows, undefined);
  assert.deepEqual(await auth.gitAuthor("org/a"), { name: "fabrik[bot]", email: "77+fabrik[bot]@users.noreply.github.com" });
});

test("Repo fehlt in der Installation: Fehler statt stiller Rückkehr zum persönlichen Login", async () => {
  const { auth } = setup("access_tokens");
  await auth.refresh();
  await assert.rejects(auth.token("org/a", "build"), /HTTP 422 kaputt/);
});

test("gh-Aufrufe: Repo erkennen, Board und Login bleiben beim Server", () => {
  assert.equal(repoOfArgs(["issue", "list", "-R", "o/r"]), "o/r");
  assert.equal(repoOfArgs(["api", "-X", "PUT", "repos/o/r/contents/a"]), "o/r");
  assert.equal(repoOfArgs(["api", "repos/o/r"]), "o/r");
  assert.equal(repoOfArgs(["api", "repos/o/r?x=1"]), "o/r");
  for (const a of [["auth", "token"], ["api", "user"], ["api", "graphql", "-f", "query=x"], ["project", "item-add", "1", "--url", "https://github.com/o/r/issues/1"]]) assert.equal(repoOfArgs(a), null);
  assert.deepEqual(["app/x", "x[bot]", "x"].map(plainLogin), ["x", "x", "x"]);
});

test("Lange Läufe: Token wird erneuert, nach dem Ende gelöscht, ein Fehler lässt den alten stehen", async () => {
  const { auth } = setup();
  await auth.refresh();
  const dir = tmp(), uid = process.getuid!(), errors: string[] = [];
  const mount = await jobToken(auth, dir, "sf-a", "org/a", "accept", uid), file = join(mount, "token");
  const read = () => readFileSync(file, "utf8");
  assert.equal(statSync(file).mode & 0o777, 0o400);
  const t0 = Date.now(), renew = (running: string[], min: number) => renewTokens(auth, dir, running, (n) => errors.push(n), t0 + min * 60_000);
  await renew(["sf-a"], 5);
  assert.equal(read(), "t1");
  await renew(["sf-a"], 30);
  assert.equal(read(), "t2");
  (auth as any).token = async () => { throw new Error("HTTP 502"); };
  await renew(["sf-a"], 90);
  assert.deepEqual([read(), errors], ["t2", ["sf-a"]]);
  await renew([], 91);
  assert.equal(existsSync(file), false);
  assert.equal(existsSync(join(dir, "tokens", "sf-a.json")), false);
});

test("Screenshots der Abnahme: nur echte PNGs, keine Links aus dem Container", async () => {
  const dir = tmp(), up = join(dir, "screenshots/upload"), put: string[] = [];
  mkdirSync(up, { recursive: true });
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]);
  writeFileSync(join(up, "1-start.png"), png);
  writeFileSync(join(up, "2-text.png"), "geheim");
  writeFileSync(join(up, "böse.png"), png);
  symlinkSync(join(up, "1-start.png"), join(up, "3-link.png"));
  const saved = (globalThis as any).Bun;
  (globalThis as any).Bun = { spawn(cmd: string[]) { if (cmd.includes("PUT")) put.push(cmd[4]);
    return { stdout: new Blob(["{}"]).stream(), stderr: new Blob([""]).stream(), kill() {}, exited: Promise.resolve(0) }; } };
  try {
    await uploadShots("o/r", 7, dir);
    assert.deepEqual(put, ["repos/o/r/contents/screenshots/issue-7/1-start.png"]);
    const other = tmp();
    symlinkSync(join(dir, "screenshots"), join(other, "screenshots"));
    await uploadShots("o/r", 7, other);
    assert.equal(put.length, 1);
  } finally { (globalThis as any).Bun = saved; }
});
