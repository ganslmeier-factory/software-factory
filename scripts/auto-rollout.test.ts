// Prüft den automatischen Rollout mit nachgestelltem git, docker, systemctl, journalctl und rollout.sh.
// Ausführen: node --test scripts/auto-rollout.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");

function run(opts: { head?: string; remote?: string; busy?: boolean; dirty?: boolean; pending?: boolean; workers?: object; startsOk?: (head: string) => boolean; state?: object; off?: boolean; maintenance?: boolean; now?: string; merges?: string[]; at?: string } = {}) {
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
  merge-base) exit 0 ;;
  merge) cp "${dir}/remote" "${dir}/head" ;;
  reset) echo -n "$4" > "${dir}/head" ;;
  log) case "$*" in *%ct*) printf '%s\\n' ${(opts.merges ?? ["2026-12-28T12:00:00Z"]).map((m) => Date.parse(m) / 1000).join(" ")} ;; *) echo "Titel $(cat "${dir}/head")" ;; esac ;;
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
  if (opts.workers) writeFileSync(join(data, "workers.json"), JSON.stringify(opts.workers));
  if (opts.maintenance) writeFileSync(join(data, "maintenance.json"), "{}");
  if (opts.pending) writeFileSync(join(data, "rollout-pending"), "");
  f("config.json", JSON.stringify(opts.at ? { rolloutAt: opts.at } : {}));
  const r = spawnSync(join(dir, "scripts/auto-rollout.sh"), {
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FACTORY_DATA_DIR: data, FACTORY_CONFIG: join(dir, "config.json"), FACTORY_NOW: String(Date.parse(opts.now ?? "2026-12-29T09:00:00Z") / 1000), FACTORY_AUTOROLLOUT_OFF: join(dir, "off"), FACTORY_SELFTEST_SECONDS: "5" },
  });
  const log = existsSync(join(dir, "log")) ? readFileSync(join(dir, "log"), "utf8") : "";
  const state = existsSync(join(data, "autorollout.json")) ? JSON.parse(readFileSync(join(data, "autorollout.json"), "utf8")) : null;
  const next = existsSync(join(data, "rollout-next.json")) ? JSON.parse(readFileSync(join(data, "rollout-next.json"), "utf8")) : null;
  return { ...r, log, state, next, pending: existsSync(join(data, "rollout-pending")), head: readFileSync(join(dir, "head"), "utf8") };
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

test("Auto-Rollout: während einer Wartung bleibt der Stand liegen", () => {
  const r = run({ maintenance: true });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.log, "");
  assert.equal(r.head, "aaa");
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

test("Auto-Rollout: sammelt bis zur Einspielzeit, 7 Uhr deutscher Zeit", () => {
  const waits = (o: Parameters<typeof run>[0], next: string) => {
    const r = run(o), m = JSON.stringify(o);
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.log, /rollout |merge --ff/, m);
    assert.equal(r.pending, false, "Neues startet weiter");
    assert.equal(r.next?.next, next, m);
  };
  const installs = (o: Parameters<typeof run>[0]) => { const r = run(o); assert.match(r.log, /rollout bbb/, JSON.stringify(o) + r.stderr); assert.equal(r.next, null); };
  // Winter: 7 Uhr = 06:00 UTC
  waits({ now: "2026-12-29T05:59:00Z", merges: ["2026-12-28T12:00:00Z"] }, "2026-12-29T06:00:00Z");
  installs({ now: "2026-12-29T06:00:00Z", merges: ["2026-12-28T12:00:00Z"] });
  // Nach 7 Uhr gemergt: morgen, auch wenn gerade etwas läuft
  waits({ now: "2026-12-29T10:00:00Z", merges: ["2026-12-29T09:55:00Z"], busy: true }, "2026-12-30T06:00:00Z");
  // Ein Stand von gestern wartet noch auf laufende Jobs, ein neuer kommt dazu: beide zusammen
  installs({ now: "2026-12-29T10:00:00Z", merges: ["2026-12-29T09:55:00Z", "2026-12-28T12:00:00Z"] });
  // Sommer: 7 Uhr = 05:00 UTC
  waits({ now: "2026-07-10T04:59:00Z", merges: ["2026-07-09T12:00:00Z"] }, "2026-07-10T05:00:00Z");
  installs({ now: "2026-07-10T05:00:00Z", merges: ["2026-07-09T12:00:00Z"] });
  // Kurz nach Mitternacht deutscher Zeit, in UTC noch der Vortag
  waits({ now: "2026-12-28T23:30:00Z", merges: ["2026-12-28T12:00:00Z"] }, "2026-12-29T06:00:00Z");
  // Umstellung auf Sommerzeit am 28.03.2027
  waits({ now: "2027-03-27T12:00:00Z", merges: ["2027-03-27T11:00:00Z"] }, "2027-03-28T05:00:00Z");
  waits({ now: "2027-03-27T12:00:00Z", merges: ["2027-03-27T11:00:00Z"], at: "02:30" }, "2027-03-28T01:00:00Z");
  // Eigene Uhrzeit, Unsinn fällt auf 7 Uhr zurück
  waits({ now: "2026-12-29T10:00:00Z", at: "22:15", merges: ["2026-12-29T09:00:00Z"] }, "2026-12-29T21:15:00Z");
  waits({ now: "2026-12-29T10:00:00Z", at: "25:00", merges: ["2026-12-29T09:00:00Z"] }, "2026-12-30T06:00:00Z");
});

test("Auto-Rollout mit echtem git: zählt Merges auf main, nicht Commits; nach einem Fehlschlag wartet auch die Korrektur", () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-auto-git-")), srv = join(dir, "srv"), data = join(dir, "data"), bin = join(dir, "bin");
  mkdirSync(bin); mkdirSync(data);
  const git = (cwd: string, at: string, ...a: string[]) => {
    const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd, encoding: "utf8", env: { ...process.env, GIT_COMMITTER_DATE: at, GIT_AUTHOR_DATE: at } });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const up = join(dir, "up"); mkdirSync(join(up, "scripts"), { recursive: true });
  copyFileSync(join(root, "scripts/auto-rollout.sh"), join(up, "scripts/auto-rollout.sh"));
  writeFileSync(join(up, "scripts/rollout.sh"), `#!/bin/sh\necho x >> "${dir}/rolled"\n`); chmodSync(join(up, "scripts/rollout.sh"), 0o755);
  const start = "2026-12-27T12:00:00Z";
  git(up, start, "init", "-q", "-b", "main"); git(up, start, "add", "."); git(up, start, "commit", "-qm", "Start");
  git(dir, start, "clone", "-q", up, srv);
  for (const [n, b] of [["docker", "exit 0"], ["systemctl", "exit 0"], ["journalctl", `[ -e "${dir}/broken" ] || echo '"runner:started"'`]]) { writeFileSync(join(bin, n), `#!/bin/sh\n${b}\n`); chmodSync(join(bin, n), 0o755); }
  const tick = (now: string) => {
    const r = spawnSync(join(srv, "scripts/auto-rollout.sh"), { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FACTORY_DATA_DIR: data, FACTORY_CONFIG: join(dir, "none"), FACTORY_AUTOROLLOUT_OFF: join(dir, "off"), FACTORY_SELFTEST_SECONDS: "5", FACTORY_NOW: String(Date.parse(now) / 1000) } });
    return { ...r, rolled: existsSync(join(dir, "rolled")) ? readFileSync(join(dir, "rolled"), "utf8").length / 2 : 0, next: existsSync(join(data, "rollout-next.json")) ? JSON.parse(readFileSync(join(data, "rollout-next.json"), "utf8")) : null };
  };
  const merge = (name: string, committed: string, merged: string) => {
    git(up, committed, "checkout", "-qb", name); git(up, committed, "commit", "-q", "--allow-empty", "-m", name);
    git(up, merged, "checkout", "-q", "main"); git(up, merged, "merge", "-q", "--no-ff", "-m", `Merge ${name}`, name);
  };
  // Commit vom Vortag, Merge heute um 10 Uhr
  merge("a", "2026-12-28T12:00:00Z", "2026-12-29T09:00:00Z");
  let r = tick("2026-12-29T09:05:00Z");
  assert.deepEqual([r.rolled, r.next?.count, r.next?.next], [0, 1, "2026-12-30T06:00:00Z"], r.stderr);
  // Nächster Morgen: startet nicht, zurück auf den alten Stand (zweimal rollout.sh)
  writeFileSync(join(dir, "broken"), "");
  r = tick("2026-12-30T06:05:00Z");
  assert.deepEqual([r.rolled, r.next], [2, null], r.stderr);
  assert.ok(JSON.parse(readFileSync(join(data, "autorollout.json"), "utf8")).bad);
  // Korrektur am selben Tag wartet bis zum nächsten Morgen
  merge("b", "2026-12-30T08:00:00Z", "2026-12-30T08:30:00Z");
  spawnSync("rm", [join(dir, "broken")]);
  r = tick("2026-12-30T09:00:00Z");
  assert.deepEqual([r.rolled, r.next?.count, r.next?.next], [2, 1, "2026-12-31T06:00:00Z"], r.stderr);
  r = tick("2026-12-31T06:05:00Z");
  assert.deepEqual([r.rolled, r.next], [3, null], r.stderr);
  assert.equal(git(srv, start, "rev-parse", "HEAD"), git(up, start, "rev-parse", "main"));
});

test("Auto-Rollout: wartet auch auf Jobs, die auf einem Zuarbeiter laufen", () => {
  const r = run({ workers: { TAROX: { jobs: { "sf-a-b-7": {} }, homes: {} } } });
  assert.doesNotMatch(r.log, /rollout/);
  assert.equal(r.pending, true);
  assert.match(run({ workers: { TAROX: { jobs: {}, homes: { "sf-a-b-7": true } } } }).log, /rollout bbb/);
});
