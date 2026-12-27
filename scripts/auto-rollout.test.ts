// Prüft den automatischen Rollout mit nachgestelltem git, docker, systemctl, journalctl und rollout.sh.
// Ausführen: node --test scripts/auto-rollout.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");

function run(opts: { head?: string; remote?: string; busy?: boolean; dirty?: boolean; pending?: boolean; startsOk?: (head: string) => boolean; state?: object; off?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "sf-auto-"));
  const bin = join(dir, "bin"), data = join(dir, "data");
  mkdirSync(bin); mkdirSync(join(dir, "scripts")); mkdirSync(data);
  copyFileSync(join(root, "scripts/auto-rollout.sh"), join(dir, "scripts/auto-rollout.sh"));
  const f = (n: string, v: string) => writeFileSync(join(dir, n), v);
  f("head", opts.head ?? "aaa"); f("remote", opts.remote ?? "bbb");
  const stub = (path: string, body: string) => { writeFileSync(path, `#!/bin/bash\n${body}\n`); chmodSync(path, 0o755); };
  stub(join(bin, "git"), `echo "git $*" >> "${dir}/log"
case "$1" in
  fetch) exit 0 ;;
  rev-parse) [ "$2" = HEAD ] && cat "${dir}/head" || cat "${dir}/remote" ;;
  diff) ${opts.dirty ? "exit 1" : "exit 0"} ;;
  merge) cp "${dir}/remote" "${dir}/head" ;;
  reset) echo -n "$4" > "${dir}/head" ;;
  log) echo "Titel $(cat "${dir}/head")" ;;
esac`);
  stub(join(bin, "docker"), opts.busy ? `echo abc123` : `exit 0`);
  stub(join(bin, "systemctl"), `exit 0`);
  // Der Runner meldet sich nur bei Ständen, die laut startsOk starten
  const ok = opts.startsOk ?? (() => true);
  f("good", ["aaa", "bbb"].filter(ok).join("\n"));
  stub(join(bin, "journalctl"), `grep -qx "$(cat "${dir}/head")" "${dir}/good" && echo '{"event":"runner:started"}'; exit 0`);
  stub(join(dir, "scripts/rollout.sh"), `echo "rollout $(cat "${dir}/head")" >> "${dir}/log"`);
  if (opts.state) writeFileSync(join(data, "autorollout.json"), JSON.stringify(opts.state));
  if (opts.off) f("off", "");
  if (opts.pending) writeFileSync(join(data, "rollout-pending"), "");
  const r = spawnSync(join(dir, "scripts/auto-rollout.sh"), {
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FACTORY_DATA_DIR: data, FACTORY_AUTOROLLOUT_OFF: join(dir, "off"), FACTORY_SELFTEST_SECONDS: "5" },
  });
  const log = existsSync(join(dir, "log")) ? readFileSync(join(dir, "log"), "utf8") : "";
  const state = existsSync(join(data, "autorollout.json")) ? JSON.parse(readFileSync(join(data, "autorollout.json"), "utf8")) : null;
  return { ...r, log, state, pending: existsSync(join(data, "rollout-pending")), head: readFileSync(join(dir, "head"), "utf8") };
}

test("Auto-Rollout: neuer Stand, nichts läuft → einspielen und Erfolg festhalten", () => {
  const r = run();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.log, /rollout bbb/);
  assert.equal(r.head, "bbb");
  assert.equal(r.state.result, "ok");
  assert.equal(r.state.to, "bbb");
  assert.equal(run({ pending: true }).pending, false, "nach dem Einspielen startet die Factory wieder Neues");
});

test("Auto-Rollout: nichts Neues, ausgeschaltet oder ein Job läuft → nichts tun", () => {
  for (const o of [{ remote: "aaa" }, { off: true }, { busy: true }]) {
    const r = run(o);
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.log, /rollout |merge --ff/, JSON.stringify(o));
    assert.equal(r.state, null);
    assert.equal(r.pending, !!o.busy, "nur wer auf laufende Jobs wartet, hält Neues an");
  }
  for (const o of [{ remote: "aaa" }, { off: true }, { busy: true, dirty: true }]) assert.equal(run({ ...o, pending: true }).pending, false, JSON.stringify(o));
});

test("Auto-Rollout: lokale Änderungen auf dem Server werden nicht überschrieben", () => {
  const r = run({ dirty: true });
  assert.doesNotMatch(r.log, /rollout|merge/);
  assert.equal(r.state.result, "skipped");
});

test("Auto-Rollout: startet der neue Stand nicht, zurück auf den alten und denselben Stand nicht noch einmal", () => {
  const r = run({ startsOk: (h) => h === "aaa" });
  assert.equal(r.status, 1);
  assert.match(r.log, /rollout bbb[\s\S]*git reset --hard --quiet aaa[\s\S]*rollout aaa/);
  assert.equal(r.head, "aaa");
  assert.equal(r.state.result, "failed");
  assert.equal(r.state.bad, "bbb");
  const again = run({ state: r.state });
  assert.doesNotMatch(again.log, /rollout|merge/);
  // Ein neuerer Stand wird wieder versucht
  const newer = run({ remote: "ccc", state: r.state, startsOk: () => true });
  assert.match(newer.log, /rollout ccc/);
});
