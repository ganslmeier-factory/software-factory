// Tests für den Ablauf im Job-Container: image/entrypoint.sh mit echtem git, Agent und gh sind nachgestellt.
// Ausführen: node --test runner/entrypoint.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mergePlan } from "../image/plan-merge.mjs";
import { mergeResults } from "../image/merge-results.mjs";
import { parsePlan } from "./plan.ts";

const IMAGE = join(import.meta.dirname, "..", "image");
const PLAN = "# Plan\n\n## S\n- [ ] M1 Erstes #7\n- [ ] M2 Zweites\n- [ ] M3 Drittes (braucht: M1)\n";

/** Ein Ziel-Repo mit main und factory/7, dazu ein Agent (Bash), der je Runde agent.sh ausführt. */
function setup(checks: Record<string, string>, agent = "true") {
  const root = mkdtempSync(join(tmpdir(), "sf-job-")), at = (...p: string[]) => join(root, ...p);
  for (const d of ["home", "work", "bin", "factory/workflows/kiro"]) mkdirSync(at(d), { recursive: true });
  const env = { ...process.env, HOME: at("home"), PATH: `${at("bin")}:${process.env.PATH}`, FACTORY_WORK: at("work"), FACTORY_HOME: at("factory"),
    ORIGIN: at("origin.git"), ROOT: root, REPO: "o/r", ISSUE: "7", BRANCH: "factory/7", GIT_CONFIG_NOSYSTEM: "1" } as Record<string, string>;
  const git = (dir: string, ...a: string[]) => execFileSync("git", ["-C", dir, ...a], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", at("origin.git")], { env });
  writeFileSync(at("home/.gitconfig"), "[user]\nname = t\nemail = t@example.com\n");
  execFileSync("git", ["clone", "-q", at("origin.git"), at("dev")], { env, stdio: "ignore" });
  mkdirSync(at("dev/.factory"));
  git(at("dev"), "checkout", "-q", "-B", "main");
  const commit = (branch: string, files: Record<string, string>) => {
    if (git(at("dev"), "branch", "--show-current") !== branch) git(at("dev"), "checkout", "-q", branch);
    for (const [f, text] of Object.entries(files)) writeFileSync(at("dev", f), text);
    git(at("dev"), "add", "-A"); git(at("dev"), "commit", "-qm", "x"); git(at("dev"), "push", "-q", "origin", branch);
    return git(at("dev"), "rev-parse", "HEAD");
  };
  commit("main", { ".factory/setup.json": JSON.stringify({ checks }), "PLAN.md": PLAN, "a.txt": "a\n", "b.txt": "b\n" });
  git(at("dev"), "checkout", "-q", "-b", "factory/7");
  const own = commit("factory/7", { "a.txt": "neu\n", "PLAN.md": PLAN.replace("- [ ] M1", "- [x] M1") });
  for (const f of readdirSync(join(IMAGE, "bin")).filter((f) => f.startsWith("factory-") && f !== "factory-git-setup")) copyFileSync(join(IMAGE, "bin", f), at("bin", f));
  for (const f of ["codex-stream.mjs", "plan-merge.mjs", "merge-results.mjs", "expertise.sh"]) copyFileSync(join(IMAGE, f), at("factory", f));
  const script = (name: string, text: string) => writeFileSync(at("bin", name), "#!/usr/bin/env bash\n" + text, { mode: 0o755 });
  script("factory-git-setup", "true\n");
  script("gh", `echo "$*" >> "$ROOT/gh.log"
case "$1 $2" in
  "repo clone") git clone -q "$ORIGIN" "$4" ;;
  "repo view") echo main ;;
  "issue comment") cat >> "$ROOT/comments" ;;
esac\n`);
  script("claude", `N=$(($(cat "$ROOT/round" 2>/dev/null || echo 0) + 1)); echo $N > "$ROOT/round"
printf '%s\\n---\\n' "$*" >> "$ROOT/prompts"
change() { echo "$1" > "$2"; git add -A; git commit -qm "$1"; git push -q origin HEAD; }
built() { factory-report built "Fertig" --pr https://x/pull/5; }
${agent}
echo '{"type":"result","result":"Runde '$N'","session_id":"s","num_turns":2,"duration_ms":10,"total_cost_usd":'$N'}'\n`);
  writeFileSync(at("factory/playbook.md"), "Playbook"); writeFileSync(at("work/prompt.md"), "Auftrag");
  const read = (f: string) => (existsSync(at(f)) ? readFileSync(at(f), "utf8") : "");
  return { at, git, commit, own, read, env,
    run: (extra: Record<string, string> = {}) => spawnSync("bash", [join(IMAGE, "entrypoint.sh")], { env: { ...env, ...extra }, encoding: "utf8" }),
    json: (f: string) => JSON.parse(read("work/" + f)),
    remote: (ref = "factory/7") => git(at("origin.git"), "rev-parse", ref),
    calls: () => read("calls").split("\n").filter(Boolean) };
}
const CALL = (name: string, then: string) => `echo ${name} >> "$ROOT/calls"; ${then}`;

test("Bau: Der Agent meldet built und endet, danach laufen die Checks und die Factory meldet selbst", () => {
  const w = setup({ test: CALL("test", '[ ! -e "$ROOT/agent" ]') }, 'touch "$ROOT/agent"; built; rm "$ROOT/agent"');
  const r = w.run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(w.json("status.json").status, "accepting");
  assert.equal(w.json("verify.json").ok, true);
  assert.equal(w.json("verify.json").sha, w.remote());
  assert.equal(w.read("round").trim(), "1", "Agent lief nur einmal");
  assert.match(w.read("comments"), /Abnahme folgt[\s\S]*Checks auf Commit/);
  assert.equal(typeof w.json("waiting.json").seconds, "number");
});

test("Bau: Rotes geht mit Ausgabe an dieselbe Sitzung zurück, Kosten zählen einmal", () => {
  const w = setup({ lint: CALL("lint", "true"), test: CALL("test", "echo KAPUTT; grep -q gut a.txt") }, 'if [ $N = 2 ]; then change gut a.txt; fi; built');
  const r = w.run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(w.json("status.json").status, "accepting");
  assert.deepEqual(w.calls(), ["lint", "test", "test", "lint", "test"], "roter Check zweimal, nach dem neuen Commit alles neu");
  const prompts = w.read("prompts").split("\n---\n");
  assert.ok(!prompts[0].includes("--continue"));
  assert.match(prompts[1], /nicht grün \(Rückgabe 1 von 3\)[\s\S]*test[\s\S]*--continue/);
  assert.match(w.read("work/verify-logs/test.log.1") + w.read("work/verify-logs/test.log"), /KAPUTT/);
  const last = JSON.parse(w.read("work/claude.jsonl").trim().split("\n").pop()!);
  assert.deepEqual([last.total_cost_usd, last.num_turns, last.result], [2, 4, "Runde 2"]);
});

test("Bau: Nach drei Rückgaben ist Schluss", () => {
  const w = setup({ test: "false" }, 'change $N a.txt; built');
  assert.equal(w.run().status, 0);
  assert.equal(w.read("round").trim(), "4");
  assert.equal(w.json("status.json").status, "failed");
  assert.match(w.read("comments"), /Nach drei Runden[^\n]*test/);
});

test("Bau: Rückfrage und ungepushter Stand lösen keinen Volllauf aus", () => {
  const q = setup({ test: CALL("test", "true") }, 'built; factory-report question "Befund" --question "A oder B?"');
  assert.equal(q.run().status, 0);
  assert.equal(q.json("status.json").status, "question");
  assert.deepEqual(q.calls(), []);
  const u = setup({ test: CALL("test", "true") }, 'echo x > a.txt; git commit -qam x; built > "$ROOT/out" 2>&1 || true');
  u.run();
  assert.match(u.read("out"), /nicht gepusht/);
  assert.deepEqual(u.calls(), []);
  assert.ok(!existsSync(u.at("work/built.json")));
});

/** Bau, der im Volllauf hart beendet wird: Check "a" ist schon grün, "b" läuft noch */
async function killedInChecks(b: string) {
  const w = setup({ a: CALL("a", "true"), b: `if [ ! -e "$ROOT/weiter" ]; then echo müll > b.txt; touch "$ROOT/steht"; sleep 60; fi; ${b}` }, 'change "neu$N" a.txt; built');
  const p = spawn("bash", [join(IMAGE, "entrypoint.sh")], { env: w.env, detached: true, stdio: "ignore" });
  const end = new Promise((r) => p.on("exit", r));
  for (let i = 0; i < 200 && !existsSync(w.at("steht")); i++) await new Promise((r) => setTimeout(r, 50));
  process.kill(-p.pid!, "SIGKILL");
  await end;
  assert.deepEqual([w.json("status.json").step, w.json("built.json").sha, w.read("round").trim()], ["verifying", w.remote(), "1"]);
  writeFileSync(w.at("work/repo/.git/index.lock"), "");
  writeFileSync(w.at("weiter"), "");
  return w;
}

test("Abbruch im Volllauf: Der gemeldete Bau wird zu Ende geprüft, ohne Agent und ohne grüne Checks zu wiederholen", async () => {
  const w = await killedInChecks("true"), sha = w.remote();
  assert.equal(w.run({ MODE: "retry", RESUME_BUILT: "1" }).status, 0);
  assert.equal(w.read("round").trim(), "1", "kein Agent");
  assert.deepEqual([w.json("status.json").status, w.json("status.json").pr], ["accepting", "https://x/pull/5"]);
  assert.deepEqual([w.json("verify.json").ok, w.json("verify.json").sha, w.remote()], [true, sha, sha]);
  assert.deepEqual(w.calls(), ["a"], "der grüne Check läuft nicht noch einmal");
  assert.match(w.read("work/verify.md"), /✅ \(schon vorher grün, gleicher Commit\)/, "und das steht dabei");
});

test("Abbruch im Volllauf: Rotes geht mit dem ganzen Auftrag an eine neue Sitzung", async () => {
  const w = await killedInChecks('[ "$(cat a.txt)" = neu2 ]');
  assert.equal(w.run({ MODE: "retry", RESUME_BUILT: "1" }).status, 0);
  assert.equal(w.read("round").trim(), "2");
  const prompt = w.read("prompts").split("\n---\n").slice(1).join("\n");
  assert.match(prompt, /Auftrag[\s\S]*nicht grün/);
  assert.doesNotMatch(prompt, /--continue/);
  assert.equal(w.json("status.json").status, "accepting");
});

test("Abbruch im Volllauf: Ohne Freigabe des Runners oder nach einem neuen Commit fängt der Agent an", async () => {
  const w = await killedInChecks("true");
  assert.equal(w.run({ MODE: "retry" }).status, 0);
  assert.equal(w.read("round").trim(), "2");
  const x = await killedInChecks("true");
  x.git(x.at("dev"), "pull", "-q", "origin", "factory/7");
  x.commit("factory/7", { "c.txt": "c\n" });
  assert.equal(x.run({ MODE: "retry", RESUME_BUILT: "1" }).status, 0);
  assert.equal(x.read("round").trim(), "2");
});

test("Abnahme: Das Prüfergebnis liegt vor dem Prüfer bereit, ein Ausreißer wird benannt", () => {
  const w = setup({ test: CALL("test", 'if [ -e "$ROOT/zweiter" ]; then true; else touch "$ROOT/zweiter"; false; fi') },
    'cp "$FACTORY_WORK/verify.md" "$ROOT/gesehen"; factory-verify > "$ROOT/nochmal"');
  assert.equal(w.run({ PHASE: "accept" }).status, 0);
  assert.match(w.read("gesehen"), /✅ erst im zweiten Anlauf/);
  assert.match(w.read("nochmal"), /schon bestanden/);
  assert.equal(w.calls().length, 2, "der Prüfer wiederholt nichts Grünes");
});

test("Abnahme: Grünes aus dem Bau läuft auf demselben Commit nicht noch einmal", () => {
  const checks = { lint: CALL("lint", "true"), test: CALL("test", "true") };
  const seed = (sha: string, cmd = checks.test) => JSON.stringify({ sha, ok: true, results: [["lint", checks.lint], ["test", cmd]].map(([name, cmd]) => ({ name, cmd, exit: 0, tail: "12 passed", attempts: 1, station: "build" })) });
  const accept = (json: (own: string) => string, before?: (w: ReturnType<typeof setup>) => void) => {
    const w = setup(checks); writeFileSync(w.at("work/verify.json"), json(w.own)); before?.(w);
    const r = w.run({ PHASE: "accept" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(w.json("verify.json").ok, true); assert.equal(w.json("verify.json").sha, w.remote());
    return w;
  };
  const same = accept((own) => seed(own));
  assert.deepEqual(same.calls(), []);
  assert.match(same.read("work/verify.md"), /test[^\n]*✅ \(aus dem Bau, gleicher Commit\)/);
  assert.match(same.read("work/verify-logs/test.log"), /12 passed/);
  const pushed = accept((own) => seed(own), (w) => w.commit("factory/7", { "a.txt": "noch neuer\n" }));
  assert.deepEqual(pushed.calls(), ["lint", "test"], "neuer Commit: alles neu");
  assert.ok(!pushed.read("work/verify.md").includes("aus dem Bau"));
  assert.deepEqual(accept((own) => seed(own, "anderer Befehl")).calls(), ["test"], "anderer Befehl: nur dieser Check neu");
  assert.deepEqual(accept(() => "kaputt").calls(), ["lint", "test"]);
});

/** Ein Check, der sich wie pytest verhält: schreibt lastfailed und die Zusammenfassung. $ROOT/args hält fest, was an Optionen ankam. */
const pytest = (summary: string, failed = '{"tests/a.py::test_x[1%]":true,"tests/b.py::test_y":true}') =>
  `echo "$PYTEST_ADDOPTS" >> "$ROOT/args"; if [ -e "$ROOT/zweiter" ]; then echo "2 passed in 0.1s"; else touch "$ROOT/zweiter"; mkdir -p .pytest_cache/v/cache; ` +
  `[ -z '${failed}' ] || echo '${failed}' > .pytest_cache/v/cache/lastfailed; for Z in ${summary.split("\n").map((z) => `'${z}'`).join(" ")}; do echo "$Z"; done; exit 1; fi`;

test("Roter pytest-Check: Der zweite Anlauf wiederholt nur die roten Tests und nennt sie", () => {
  const w = setup({ test: pytest("=== 2 failed, 3000 passed in 12.3s ===") });
  w.commit("factory/7", { ".gitignore": ".pytest_cache/\n" });
  assert.equal(w.run({ PHASE: "accept" }).status, 0);
  assert.equal(w.read("args"), "\n--lf\n");
  assert.deepEqual(w.json("verify.json").results[0].retried, ["tests/a.py::test_x[1%]", "tests/b.py::test_y"]);
  assert.match(w.read("work/verify.md"), /✅ erst im zweiten Anlauf \(nur rote Tests wiederholt: 2\)[\s\S]*Zuerst rot[\s\S]*- `tests\/a\.py::test_x\[1%\]`\n- `tests\/b\.py::test_y`/);
});

test("Roter Check: Ist unklar, ob nur einzelne Tests rot sind, läuft alles noch einmal", () => {
  for (const [why, check] of Object.entries({
    "abgebrochen": pytest("!!!! stopping after 1 failures !!!!\n=== 1 failed in 1.0s ==="),
    "keine Zusammenfassung": pytest("Timeout"),
    "zwei Läufe": pytest("1 failed in 1.0s\n3 passed in 1.0s"),
    "nichts gemerkt": pytest("1 failed in 1.0s", ""),
    "leer": pytest("1 failed in 1.0s", "{}"),
  })) {
    const w = setup({ test: check });
    w.commit("factory/7", { ".gitignore": ".pytest_cache/\n" });
    w.run({ PHASE: "accept" });
    assert.equal(w.read("args"), "\n\n", why);
    assert.equal(w.json("verify.json").results[0].retried, undefined, why);
  }
  const old = setup({ alt: `mkdir -p .pytest_cache/v/cache; echo '{"alt":true}' > .pytest_cache/v/cache/lastfailed`, test: pytest("1 failed in 1.0s", "") });
  old.commit("factory/7", { ".gitignore": ".pytest_cache/\n" });
  old.run({ PHASE: "accept" });
  assert.equal(old.read("args"), "\n\n", "Liste eines anderen Checks");
});

test("Testsperre: Zwei Jobs testen nacheinander, Hintergrundprozesse behalten sie nicht, Grünes braucht sie nicht", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-lock-")), lock = join(dir, "lock"), log = join(dir, "log");
  writeFileSync(lock, ""); writeFileSync(log, "");
  const job = (name: string) => {
    const w = setup({ test: `echo ${name}+ >> ${log}; (sleep 30 >/dev/null 2>&1 &); sleep 1.5; echo ${name}- >> ${log}` });
    // macOS hat kein flock: gleicher Aufruf über Python
    if (spawnSync("sh", ["-c", "command -v flock"]).status !== 0) writeFileSync(w.at("bin/flock"),
      "#!/usr/bin/env python3\nimport fcntl, sys\ntry: fcntl.flock(9, fcntl.LOCK_EX | (fcntl.LOCK_NB if sys.argv[1] == '-n' else 0))\nexcept BlockingIOError: sys.exit(1)\n", { mode: 0o755 });
    return w;
  };
  const start = (w: ReturnType<typeof setup>) => new Promise<number | null>((done) => {
    const p = spawn("bash", [join(IMAGE, "entrypoint.sh")], { env: { ...w.env, PHASE: "accept", FACTORY_CHECK_LOCK: lock }, stdio: "ignore" });
    p.on("close", done);
  });
  const a = job("a"), b = job("b"), t = Date.now();
  assert.deepEqual(await Promise.all([start(a), start(b)]), [0, 0]);
  assert.ok(Date.now() - t < 20_000, "der Hintergrundprozess hält die Sperre nicht");
  assert.match(readFileSync(log, "utf8"), /^(a\+\na-\nb\+\nb-|b\+\nb-\na\+\na-)\n$/);
  const waited = [a, b].filter((w) => w.read("work/queue.json"));
  assert.equal(waited.length, 1, "nur der zweite hat gewartet");
  assert.ok(waited[0].json("queue.json").seconds >= 1 && waited[0].json("queue.json").since === undefined);
});

test("Konflikt nur in PLAN.md: ohne Agent gelöst, geprüft und gepusht", () => {
  const w = setup({ test: CALL("test", "true") });
  const main = w.commit("main", { "PLAN.md": PLAN.replace("- [ ] M1 Erstes #7\n- [ ] M2 Zweites", "- [ ] M1 Erstes, genauer #7\n- [~] M2 Zweites #8"), "b.txt": "anders\n" });
  const r = w.run({ MODE: "merge" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(w.json("status.json").status, "merged");
  assert.deepEqual(w.git(w.at("origin.git"), "log", "-1", "--format=%P", "factory/7").split(" "), [w.own, main]);
  assert.equal(w.json("verify.json").sha, w.remote());
  const plan = w.git(w.at("origin.git"), "show", "factory/7:PLAN.md");
  assert.match(plan, /- \[x\] M1 Erstes, genauer #7\n- \[~\] M2 Zweites #8/);
  assert.equal(w.git(w.at("origin.git"), "show", "factory/7:a.txt"), "neu");
  assert.equal(w.read("round"), "", "kein Agent");
});

test("Konflikt im Code oder rote Checks: nichts gepusht, ein Agent muss ran", () => {
  const code = setup({ test: CALL("test", "true") });
  code.commit("main", { "a.txt": "main\n" });
  assert.equal(code.run({ MODE: "merge" }).status, 0);
  assert.match(code.json("status.json").summary, /a\.txt/);
  const red = setup({ test: "! grep -q kaputt b.txt" });
  red.commit("main", { "b.txt": "kaputt\n" });
  assert.equal(red.run({ MODE: "merge" }).status, 0);
  assert.match(red.json("status.json").summary, /rot: test/);
  for (const w of [code, red]) { assert.equal(w.json("status.json").status, "conflict"); assert.equal(w.remote(), w.own); }
});

test("PLAN.md: übernimmt nur Status und Issue des eigenen Schritts", () => {
  const ours = PLAN.replace("- [ ] M2 Zweites", "- [~] M2 Zweites #9");
  assert.equal(mergePlan(PLAN, ours, PLAN + "- [ ] M4 Neu\n"), ours + "- [ ] M4 Neu\n");
  assert.deepEqual(parsePlan(mergePlan(PLAN, ours, PLAN.replace("Zweites", "Zweites (braucht: M1) #8"))!).phases[0].steps[1], { id: "M2", text: "M2 Zweites", status: "doing", issue: 9, issues: [8, 9], needs: ["M1"] });
  assert.equal(mergePlan(PLAN, PLAN.replace("Zweites", "Umbenannt"), PLAN), null, "Text geändert");
  assert.equal(mergePlan(PLAN, PLAN + "Zeile\n", PLAN), null, "Zeile ergänzt");
  assert.equal(mergePlan(PLAN, PLAN.replace("- [ ] M1 Erstes #7", "- [ ] M1 Erstes"), PLAN), null, "Issue entfernt");
  assert.equal(mergePlan(PLAN, ours, PLAN.replace("- [ ] M2 Zweites\n", "")), null, "Schritt auf main gestrichen");
  assert.equal(mergePlan(PLAN, ours, PLAN.replace("- [ ] M2", "- [x] M2")), null, "beide Seiten ändern den Status");
});

test("Ergebniszeile: eine Runde bleibt wie sie ist, getrennte Sitzungen werden addiert", () => {
  const l = (o: object) => JSON.stringify({ type: "result", num_turns: 1, duration_ms: 5, usage: { output_tokens: 10 }, ...o });
  assert.equal(mergeResults(l({ total_cost_usd: 1 })), null);
  const m = mergeResults([l({ session_id: "a", total_cost_usd: 1 }), l({ session_id: "a", total_cost_usd: 3 }), l({ session_id: "b", total_cost_usd: 2, is_error: true })].join("\n"))!;
  assert.deepEqual([m.total_cost_usd, m.num_turns, m.usage.output_tokens, m.is_error], [5, 3, 30, true]);
  const u = (n: number) => ({ modelUsage: { opus: { inputTokens: n, costUSD: n } } });
  const t = mergeResults([l({ session_id: "a", ...u(1) }), l({ session_id: "a", ...u(3) }), l({ session_id: "b", ...u(2) }), l({ session_id: "b", modelUsage: {} })].join("\n"))!;
  assert.deepEqual(t.modelUsage, { opus: { inputTokens: 5, costUSD: 5 } }, "je Sitzung der letzte Stand, wie bei den Kosten");
});

/** Fachwissen: Rollenprofil, MCP-Server und Projektregeln. Der Agent codex schreibt auf, was er bekommt. */
function expertise(files: Record<string, string>) {
  const w = setup({ test: "true" });
  w.commit("factory/7", files);
  mkdirSync(w.at("factory/rollen"));
  writeFileSync(w.at("factory/rollen/accept.md"), "Profil Abnahme"); writeFileSync(w.at("factory/rollen/build.md"), "Profil Bau");
  writeFileSync(w.at("factory/workflows/expertise.json"), JSON.stringify({ mcp: { docs: "https://mcp.example.com/mcp", "bö se": "https://x.example/", lokal: "npx irgendwas", http: "http://x.example/" } }));
  writeFileSync(w.at("bin/codex"), `#!/usr/bin/env bash\ncat > "$ROOT/codex-in"\necho '{"type":"turn.completed"}'\n`, { mode: 0o755 });
  mkdirSync(w.at("codex-home"));
  writeFileSync(w.at("codex-home/config.toml"), 'cli_auth_credentials_store = "file"\n');
  return w;
}

test("Claude: Playbook mit Profil der Phase, nur gültige https-MCP-Server, Projektregeln lädt Claude selbst", () => {
  const w = expertise({ "CLAUDE.md": "Nie das echte System" });
  const r = w.run({ PHASE: "accept" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const system = w.read("work/system.md");
  assert.match(system, /^Playbook[\s\S]*Profil Abnahme/);
  assert.doesNotMatch(system, /Profil Bau|Nie das echte System/);
  assert.match(w.read("prompts"), /--append-system-prompt-file \S*system\.md --mcp-config \S*mcp\.json/);
  assert.deepEqual(w.json("mcp.json"), { mcpServers: { docs: { type: "http", url: "https://mcp.example.com/mcp" } } });
});

test("Codex: bekommt Playbook, Profil, CLAUDE.md und Auftrag in dieser Reihenfolge, dazu MCP und Websuche", () => {
  const w = expertise({ "CLAUDE.md": "Nie das echte System" });
  const env = { PHASE: "accept", AGENT: "codex", CODEX_HOME: w.at("codex-home") };
  const r = w.run(env);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(w.read("codex-in"), /^Playbook[\s\S]*Profil Abnahme[\s\S]*Nie das echte System[\s\S]*Auftrag/);
  const toml = 'web_search = "live"\ncli_auth_credentials_store = "file"\n\n[mcp_servers.docs]\nurl = "https://mcp.example.com/mcp"\nrequired = false\n';
  assert.equal(w.read("codex-home/config.toml"), toml);
  w.run(env);
  assert.equal(w.read("codex-home/config.toml"), toml, "zweiter Lauf hängt nichts doppelt an");
});

test("Codex: Ist AGENTS.md gleich CLAUDE.md, steht sie nicht doppelt im Auftrag", () => {
  const w = expertise({ "CLAUDE.md": "Regel", "AGENTS.md": "Regel" });
  w.run({ PHASE: "build", AGENT: "codex", CODEX_HOME: w.at("codex-home") });
  assert.match(w.read("codex-in"), /Profil Bau/);
  assert.doesNotMatch(w.read("codex-in"), /Regeln des Projekts/);
});

test("factory-skill: findet und zeigt nur Skills aus festgelegten Quellen am festgelegten Commit", () => {
  const w = expertise({ "a.txt": "x" }), src = w.at("quelle/gut/skills");
  mkdirSync(join(src, "a/net-check"), { recursive: true });
  const git = (...a: string[]) => w.git(src, ...a);
  execFileSync("git", ["init", "-q", src]);
  writeFileSync(join(src, "a/net-check/SKILL.md"), "---\nname: net-check\ndescription: >\n  Checks SIP\n  networks\n---\nInhalt eins");
  writeFileSync(join(src, "a/net-check/hilfe.md"), "Beilage");
  const save = () => { git("add", "-A"); git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "x"); return git("rev-parse", "HEAD"); };
  const sha = save();
  writeFileSync(join(src, "a/net-check/SKILL.md"), "---\nname: net-check\ndescription: x\n---\nInhalt zwei"); save();
  git("config", "uploadpack.allowAnySHA1InWant", "true"); git("config", "uploadpack.allowFilter", "true");
  writeFileSync(w.at("factory/workflows/expertise.json"), JSON.stringify({ skills: { "gut/skills": sha, "weg/skills": sha, "ohne/commit": "main" } }));
  const call = (...a: string[]) => spawnSync("node", [w.at("bin/factory-skill"), ...a],
    { env: { ...process.env, FACTORY_HOME: w.at("factory"), FACTORY_WORK: w.at("work"), FACTORY_SKILL_BASE: `file://${w.at("quelle")}` }, encoding: "utf8" });
  const found = call("suche", "sip").stdout;
  assert.match(found, /gut\/skills:a\/net-check\n  Checks SIP networks\nNicht erreichbar: weg\/skills/);
  const shown = call("zeige", "gut/skills:a/net-check");
  assert.match(shown.stdout, /kein Auftrag[\s\S]*Inhalt eins/);
  const dir = shown.stdout.match(/Dateien: (.*)/)![1];
  assert.equal(readFileSync(join(dir, "hilfe.md"), "utf8"), "Beilage");
  assert.equal(call("zeige", "boese/skills:a").status, 2);
  assert.equal(call("zeige", "gut/skills:../../etc").status, 2);
});

test("Die ausgelieferte expertise.json ist gültig, jede Phase hat ein Rollenprofil, jeder Stack im Workflow ein Pack", () => {
  const root = join(IMAGE, ".."), e = JSON.parse(readFileSync(join(root, "workflows/expertise.json"), "utf8"));
  for (const url of Object.values(e.mcp)) assert.match(String(url), /^https:\/\/[A-Za-z0-9./_-]+$/);
  for (const [repo, sha] of Object.entries(e.skills)) { assert.match(repo, /^[\w.-]+\/[\w.-]+$/); assert.match(String(sha), /^[0-9a-f]{40}$/); }
  for (const p of ["spec", "check", "design", "build", "accept"]) assert.ok(existsSync(join(root, "playbooks/rollen", p + ".md")), p);
  const listed = readFileSync(join(root, "workflows/kiro/workflow.md"), "utf8").match(/Vorhanden: (.*)\./)![1].match(/[a-z]+/g)!.sort();
  assert.deepEqual(listed, readdirSync(join(root, "workflows/kiro/stacks")).map((f) => f.replace(".md", "")).sort());
});
