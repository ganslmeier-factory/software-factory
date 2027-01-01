// Prüft factory-rollout mit nachgestelltem docker, curl, git und systemctl.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");

function run(env: Record<string, string>, installed = "2.1.347") {
  const dir = mkdtempSync(join(tmpdir(), "sf-rollout-"));
  const stub = (name: string, body: string) => { writeFileSync(join(dir, name), `#!/bin/bash\n${body}\n`); chmodSync(join(dir, name), 0o755); };
  writeFileSync(join(dir, "version"), installed);
  stub("docker", `echo "docker $*" >> "${dir}/log"
case "$1" in
  run) v=$(cat "${dir}/version"); [ -n "$v" ] || exit 125; echo "$v (Claude Code)" ;;
  build) [ -z "$FAIL_BUILD" ] || exit 1; for a in "$@"; do case "$a" in CLAUDE_CODE_VERSION=*) echo "\${a#*=}" > "${dir}/version" ;; esac; done ;;
esac`);
  stub("curl", `[ -z "$FAIL_CURL" ] || exit 22; echo '{"version":"2.1.360"}'`);
  stub("systemctl", `echo "systemctl $*" >> "${dir}/log"`);
  stub("git", `echo "git $*" >> "${dir}/log"; [ "$1" = log ] && echo "Letzter Commit"; exit 0`);
  mkdirSync(join(dir, "units"));
  for (const f of ["rollout-next.json", "rollout-pending"]) writeFileSync(join(dir, f), "{}");
  const e = { ...process.env, PATH: `${dir}:${process.env.PATH}`, FACTORY_BIN_DIR: dir, FACTORY_SYSTEMD_DIR: join(dir, "units"), FACTORY_DATA_DIR: dir, FAIL_BUILD: "", FAIL_CURL: "", ...env };
  execFileSync(join(root, "scripts/rollout.sh"), ["--install"], { env: e });
  assert.ok(!existsSync(join(dir, "log")), "--install darf nichts bauen");
  assert.equal(realpathSync(join(dir, "factory-maintenance")), join(root, "scripts/maintenance.sh"));
  const r = spawnSync(join(dir, "factory-rollout"), { env: e, encoding: "utf8" });
  return { ...r, dir, log: readFileSync(join(dir, "log"), "utf8") };
}

test("Rollout: holt den Stand, baut mit neuester Claude-Code-Version, startet den Dienst neu", () => {
  const r = run({});
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.log, /^git pull --ff-only/);
  assert.match(r.log, /--build-arg CLAUDE_CODE_VERSION=2\.1\.360 /);
  assert.match(r.log, /--build-arg CODEX_VERSION=2\.1\.360 /);
  assert.match(r.log, /systemctl restart software-factory/);
  assert.match(r.stdout, /2\.1\.347 → 2\.1\.360/);
  for (const f of ["rollout-next.json", "rollout-pending"]) assert.ok(!existsSync(join(r.dir, f)), `${f}: nichts wartet mehr`);
  // Timer für den automatischen Rollout, mit dem echten Pfad der Factory
  assert.match(r.log, /systemctl enable --now --quiet software-factory-autorollout\.timer/);
  assert.match(readFileSync(join(r.dir, "units", "software-factory-autorollout.service"), "utf8"), new RegExp(`ExecStart=${root}/scripts/auto-rollout\\.sh`));
});

test("Rollout: ohne Versionsabfrage bleibt die vorhandene Version", () => {
  const r = run({ FAIL_CURL: "1" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.log, /CLAUDE_CODE_VERSION=2\.1\.347 /);
  assert.match(r.stderr, /nicht abrufbar/);
});

test("Rollout: Erstinstallation ohne Image und ohne Versionsabfrage nimmt latest", () => {
  const r = run({ FAIL_CURL: "1" }, "");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.log, /CLAUDE_CODE_VERSION=latest /);
  assert.match(r.log, /CODEX_VERSION=latest /);
});

test("Rollout: schlägt der Bau fehl, wird der Dienst nicht neu gestartet", () => {
  const r = run({ FAIL_BUILD: "1" });
  assert.notEqual(r.status, 0);
  assert.doesNotMatch(r.log, /systemctl restart/);
  assert.match(r.stderr, /bisherige Image bleibt/);
});
