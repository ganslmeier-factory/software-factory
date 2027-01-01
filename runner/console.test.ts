import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOGO_SVG } from "./icon.ts";
import { parsePlan } from "./plan.ts";
import { consoleState } from "./main.ts";
import { MODEL_ALIASES, MODEL_CHOICES, ROLES, applyConfigUpdate, authorized, handler, tokenAuthorized, tileStatus, tileValue, jobActivity, nightlyView, publicConfig, weekStats, writeConfig } from "./console.ts";

const base = { repos: ["a/b"], model: "opus", maxParallel: 2, preview: { host: "x", password: "geheim" }, console: { password: "pw" } };

test("Konsole: erlaubte Felder werden übernommen, Rest bleibt", () => {
  const { config, errors } = applyConfigUpdate(base, {
    model: "sonnet", models: { build: "sonnet", design: "opus", accept: "" }, designGate: "always", designPhase: false,
    maxParallel: 1, jobTimeoutMinutes: 120, containerMemory: "4g", pollSeconds: 30, maxReworks: 3,
  });
  assert.deepEqual(errors, []);
  assert.equal(config.model, "sonnet");
  assert.deepEqual(config.models, { build: "sonnet", design: "opus" });
  assert.equal(config.designGate, "always");
  assert.equal(config.maxParallel, 1);
  assert.deepEqual(config.repos, ["a/b"]);
  assert.equal(config.preview.password, "geheim");
  assert.equal(base.model, "opus"); // Original unverändert
});

test("Konsole: jede Modellauswahl lässt sich speichern, Kurznamen bleiben gültig", () => {
  assert.deepEqual(MODEL_CHOICES.map((m) => m.label), ["Opus 5.6", "Fable 5.2", "Sonnet 5.6", "Haiku 5.5"]);
  assert.deepEqual(MODEL_ALIASES.map((m) => m.value), ["opus", "sonnet", "haiku"]);
  for (const { value: m } of [...MODEL_CHOICES, ...MODEL_ALIASES]) {
    const { config, errors } = applyConfigUpdate(base, { model: m, models: { design: m } });
    assert.deepEqual(errors, []);
    assert.equal(config.model, m);
    assert.equal(config.models.design, m);
  }
});

test("Konsole: ungültige oder fremde Felder werden abgelehnt", () => {
  const { errors } = applyConfigUpdate(base, {
    repos: ["x/y"], model: "op us; rm -rf", models: { hacker: "opus", build: "$(id)" }, designGate: "maybe",
    maxParallel: 99, containerMemory: "viel",
  });
  assert.equal(errors.length, 7, errors.join("\n"));
});

test("Konsole: Zuarbeiter nur an- und abmelden und Plätze, nichts anlegen oder umleiten", () => {
  const cur = { ...base, workers: [{ name: "TAROX", host: "ssh://f@tarox", slots: 2, repos: ["a/b"] }] };
  const ok = applyConfigUpdate(cur, { workers: { TAROX: { enabled: false, slots: 3, host: "ssh://fremd", repos: ["x/y"] } } });
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.config.workers, [{ name: "TAROX", host: "ssh://f@tarox", slots: 3, repos: ["a/b"], enabled: false }]);
  assert.equal(applyConfigUpdate(cur, { workers: { Neu: { enabled: true, slots: 1 } } }).errors.length, 1);
  assert.equal(applyConfigUpdate(cur, { workers: { TAROX: { enabled: true, slots: 99 } } }).errors.length, 1);
  assert.equal(applyConfigUpdate(cur, { workers: [] }).errors.length, 1);
});

test("Konsole: Passwörter werden nie angezeigt", () => {
  const p = publicConfig(base);
  assert.equal(p.preview.password, "***");
  assert.equal(p.console.password, "***");
  assert.equal(base.preview.password, "geheim");
});

test("Konsole: Anmeldung nur mit richtigem Passwort", () => {
  const h = (s: string) => "Basic " + btoa(s);
  assert.ok(authorized(h("factory:pw"), "pw"));
  assert.ok(!authorized(h("factory:falsch"), "pw"));
  assert.ok(!authorized(h("admin:pw"), "pw"));
  assert.ok(!authorized(null, "pw"));
  assert.ok(!authorized(h("factory:"), ""));
});

test("Konsole: Schreiben mit Sicherung, Rechte 600, höchstens 10 Sicherungen", () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-console-"));
  const path = join(dir, "config.json");
  writeFileSync(path, JSON.stringify(base));
  for (let i = 0; i < 12; i++) writeConfig(path, { ...base, maxParallel: i + 1 }, new Date(Date.UTC(2026, 10, 18, 8, 0, i)));
  assert.equal(JSON.parse(readFileSync(path, "utf8")).maxParallel, 12);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(readdirSync(dir).filter((f) => f.startsWith("config.json.bak-")).length, 10);
});

test("Konsole: Wochenzahlen", () => {
  const now = Date.parse("2026-11-18T12:00:00Z");
  const m = (t: string, phase: string, status: string, seconds = 600) => JSON.stringify({ t, phase, status, seconds, costUsd: 1 });
  const s = weekStats([m("2026-11-01T10:00:00Z", "accept", "review"), m("2026-11-17T10:00:00Z", "build", "accepting", 1200),
    m("2026-11-17T11:00:00Z", "accept", "review"), m("2026-11-17T12:00:00Z", "accept", "working"), "kaputt"].join("\n"), now);
  assert.equal(s.runs, 3);
  assert.equal(s.acceptPassed, 1);
  assert.equal(s.acceptTotal, 2);
  assert.equal(s.buildMinutesAvg, 20);
  assert.equal(s.costUsd, 3);
});

test("Konsole: Schritte eines laufenden Jobs aus claude.jsonl", () => {
  const a = (content: any[]) => JSON.stringify({ type: "assistant", message: { content } });
  const text = [JSON.stringify({ type: "system", subtype: "init" }),
    a([{ type: "text", text: "Ich lese zuerst die Spec." }, { type: "tool_use", name: "Read", input: { file_path: "spec/requirements.md" } }]),
    JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", content: "…" }] } }),
    a([{ type: "tool_use", name: "Edit", input: { file_path: "src/a.ts" } }, { type: "tool_use", name: "Write", input: { file_path: "src/a.ts" } }]),
    a([{ type: "tool_use", name: "Bash", input: { command: "GH_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz123 npm\n test" } }]), "kaputt"].join("\n");
  const r = jobActivity(text, 3);
  assert.equal(r.toolCalls, 4);
  assert.equal(r.edited, 1);
  assert.equal(r.steps.length, 3);
  assert.equal(r.steps[0].tool, "Bash");
  assert.ok(!r.steps[0].text.includes("ghp_"));
  assert.ok(r.steps[0].text.endsWith("npm test"));
  assert.equal(jobActivity(text).steps.at(-1)?.kind, "note");
});

test("Konsole: HTTP mit Anmeldung, Schutz vor fremden Formularen, Speichern", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-console-"));
  const path = join(dir, "config.json");
  writeFileSync(path, JSON.stringify({ ...base, dataDir: dir }));
  const h = handler(path);
  const auth = { authorization: "Basic " + btoa("factory:pw") };
  assert.equal((await h(new Request("http://x/"))).status, 401);
  assert.equal((await h(new Request("http://x/healthz"))).status, 200);
  const fav = await h(new Request("http://x/favicon.png"));
  assert.equal(fav.status, 200);
  assert.equal(fav.headers.get("content-type"), "image/png");
  assert.deepEqual([...new Uint8Array(await fav.arrayBuffer()).slice(1, 4)], [0x50, 0x4e, 0x47]);
  const page = await h(new Request("http://x/", { headers: auth }));
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes("Konsole"));
  assert.ok(html.includes(LOGO_SVG));
  const cfg = await (await h(new Request("http://x/api/config", { headers: auth }))).json();
  assert.equal(cfg.config.console.password, "***");
  const body = JSON.stringify({ models: { build: "sonnet" } });
  assert.equal((await h(new Request("http://x/api/config", { method: "POST", headers: auth, body }))).status, 403);
  const ok = await h(new Request("http://x/api/config", { method: "POST", headers: { ...auth, "x-factory-console": "1" }, body }));
  assert.equal(ok.status, 200);
  assert.equal(JSON.parse(readFileSync(path, "utf8")).models.build, "sonnet");
  const bad = await h(new Request("http://x/api/config", { method: "POST", headers: { ...auth, "x-factory-console": "1" }, body: '{"maxParallel":0}' }));
  assert.equal(bad.status, 400);
  appendFileSync(join(dir, "metrics.jsonl"), JSON.stringify({ t: new Date().toISOString(), repo: "o/r", issue: 7, phase: "accept", status: "failed", seconds: 60 }) + "\n");
  const st = await (await h(new Request("http://x/api/state", { headers: auth }))).json();
  assert.equal(st.recent, undefined); // „Zuletzt beendet“ gibt es nicht mehr
  assert.equal(st.stats.failed, 1);
});

test("Konsole: Nightly aus Status-Datei, offene Issues, überfällig", () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-nightly-"));
  const now = Date.parse("2026-12-14T08:00:00Z");
  writeFileSync(join(dir, "ganslmeier_praxis-pbx.json"), JSON.stringify({
    name: "SIPp-Suite (voll)", repo: "ganslmeier/Praxis-PBX", state: "failed", startedAt: "2026-12-14T02:30:01+01:00",
    finishedAt: "2026-12-14T02:44:10+01:00", exitCode: 1, summary: "2 failed, 118 passed in 812.34s", image: "x", log: "/var/log/x.log",
    issueUrl: "https://github.com/ganslmeier/Praxis-PBX/issues/77",
  }));
  writeFileSync(join(dir, "a_alt.json"), JSON.stringify({ state: "passed", startedAt: "2026-12-12T02:30:00Z", finishedAt: "2026-12-12T02:40:00Z", issueUrl: "javascript:alert(1)" }));
  writeFileSync(join(dir, "a_kaputt.json"), "{halb");
  const issues = new Map([["ganslmeier/Praxis-PBX", [{ number: 77, title: "Nightly SIPp: Fehler am 2026-12-14", url: "https://github.com/ganslmeier/Praxis-PBX/issues/77", createdAt: "" }]]]);
  const v = nightlyView(dir, ["ganslmeier/Praxis-PBX", "a/alt", "a/kaputt", "a/ohne"], issues, now);
  assert.equal(v.length, 3); // Repo ohne Status-Datei fehlt
  const [pbx, alt, kaputt] = v;
  assert.equal(pbx.state, "failed");
  assert.equal(pbx.exitCode, 1);
  assert.equal(pbx.stale, false);
  assert.equal(pbx.openIssues.length, 1);
  assert.equal(pbx.issueUrl, "https://github.com/ganslmeier/Praxis-PBX/issues/77");
  assert.match(pbx.issuesUrl, /label%3Anightly/);
  assert.equal(alt.state, "passed");
  assert.equal(alt.stale, true);
  assert.equal(alt.issueUrl, ""); // nur GitHub-Links
  assert.deepEqual(alt.openIssues, []);
  assert.equal(kaputt.state, "unknown");
});

const PBX_PLAN = `# Praxis-PBX

## S0 Labor (aktuell)
- [x] L1 Ansible #1
- [x] L2 VM #3
- [~] L6 Amt #15
- [ ] L7 AB

## S1 Praxis-MVP
- [ ] M1 IVR
`;

test("Kachel: Plätze, Schritt der aktuellen Phase, Gesamtplan", () => {
  const plans = new Map([["o/Praxis-PBX", { state: "ok" as const, plan: parsePlan(PBX_PLAN), checkedAt: "" }], ["o/ohne", { state: "missing" as const, checkedAt: "" }]]);
  const metrics = [
    { t: "2026-12-13T10:00:00Z", status: "failed" }, { t: "2026-12-13T11:00:00Z", status: "question" }, { t: "2026-11-01T11:00:00Z", status: "failed" },
  ].map((r) => JSON.stringify(r)).join("\n");
  const s = tileStatus(["o/ohne", "o/Praxis-PBX"], plans, [{ repo: "o/Praxis-PBX", issue: 15 }], 2, metrics, Date.parse("2026-12-13T12:00:00Z"));
  assert.equal(tileValue("plaetze", s), "1/2");
  assert.equal(tileValue("Plätze", s), "1/2");
  assert.equal(tileValue("schritt", s), "2/4");
  assert.equal(tileValue("plan", s), "2/5");
  assert.equal(tileValue("phase", s), "S0 Labor");
  assert.equal(tileValue("schritt:praxis-pbx", s), "2/4");
  assert.equal(tileValue("schritt:gibtsnicht", s), "–");
  assert.equal(tileValue("laeufe", s), "2");
  assert.equal(tileValue("fehler", s), "1");
  assert.equal(tileValue("unbekannt", s), "?");
  // Heimdall-Vorgaben, wenn die Template-Felder leer bleiben
  assert.equal(tileValue("{{ states.light | count}}", s), "1/2");
  assert.equal(tileValue("{{ states.light | selectattr('state','equalto','on') | list | count }}", s), "2/4");
  assert.equal(tileValue("", s), "1/2");
  assert.deepEqual(Object.keys(s.projects[0]).sort(), ["done", "name", "phase", "phaseDone", "phaseTotal", "repo", "total"]);
});

test("Kachel: Token nur als Bearer und exakt", () => {
  assert.ok(tokenAuthorized("Bearer abc123", "abc123"));
  assert.ok(!tokenAuthorized("Bearer abc12", "abc123"));
  assert.ok(!tokenAuthorized("Basic abc123", "abc123"));
  assert.ok(!tokenAuthorized("Bearer ", ""));
  assert.ok(tokenAuthorized("Bearer 123456", 123456));
  assert.ok(!tokenAuthorized("Bearer x", { a: 1 }));
});

test("Kachel: Heimdall-Protokoll (wie Home Assistant) und /api/status", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-tile-"));
  const path = join(dir, "config.json");
  writeFileSync(path, JSON.stringify({ ...base, repos: ["o/Praxis-PBX"], dataDir: dir, console: { password: "pw", statusToken: "lesen-only" } }));
  consoleState.plans.set("o/Praxis-PBX", { state: "ok", plan: parsePlan(PBX_PLAN), checkedAt: "" });
  const h = handler(path);
  const bearer = { authorization: "Bearer lesen-only" };
  const post = (template: string, headers: Record<string, string> = bearer) => h(new Request("http://x/api/template", { method: "POST", headers, body: JSON.stringify({ template }) }));
  assert.equal((await h(new Request("http://x/api/"))).status, 401);
  assert.equal((await h(new Request("http://x/api/", { headers: bearer }))).status, 200);
  assert.equal((await post("schritt", { authorization: "Bearer falsch" })).status, 401);
  const r = await post("schritt");
  assert.equal(r.status, 200);
  assert.equal(await r.text(), "2/4");
  assert.match(await (await post("plaetze")).text(), /^\d+\/2$/);
  assert.equal(await (await post("<b>")).text(), "?");
  const st = await (await h(new Request("http://x/api/status", { headers: bearer }))).json();
  assert.equal(st.slots.total, 2);
  assert.equal(st.projects[0].phase, "S0 Labor");
  assert.equal(JSON.stringify(st).includes("lesen-only"), false);
  // Token öffnet nur die Status-Schnittstelle, nicht die Konsole
  assert.equal((await h(new Request("http://x/", { headers: bearer }))).status, 401);
  assert.equal((await h(new Request("http://x/api/state", { headers: bearer }))).status, 401);
  assert.equal((await h(new Request("http://x/api/config", { headers: bearer }))).status, 401);
  // Konsolen-Login geht auch
  assert.equal((await h(new Request("http://x/api/status", { headers: { authorization: "Basic " + btoa("factory:pw") } }))).status, 200);
  consoleState.plans.clear();
});

test("Konsole: kaputte config.json gibt 500 mit Hinweis statt Absturz", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-bad-"));
  const path = join(dir, "config.json");
  writeFileSync(path, '{"console":{"password":"pw","statusToken":"x",},}');
  const r = await handler(path)(new Request("http://x/api/", { headers: { authorization: "Bearer x" } }));
  assert.equal(r.status, 500);
  assert.match(await r.text(), /kein gültiges JSON/);
});

test("Konsole: Automatik wird geprüft und mit dem Bestand zusammengeführt", () => {
  const cur = { ...base, automation: { mode: "individual", roles: { check: "auto" }, paused: false } };
  const ok = applyConfigUpdate(cur, { automation: { roles: { design: "auto" }, maxRunsPerDay: 5, maxCostPerDay: 12.5 } });
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.config.automation, { mode: "individual", roles: { check: "auto", design: "auto" }, paused: false, maxRunsPerDay: 5, maxCostPerDay: 12.5 });
  const old = { ...base, automation: { maxRunsPerNight: 200, maxCostPerNight: 500, scope: "label", window: null } };
  assert.deepEqual(applyConfigUpdate(old, { automation: { paused: false } }).config.automation, { paused: false }, "alte Namen verschwinden beim Speichern");
  assert.equal(applyConfigUpdate(cur, { automation: { paused: true } }).config.automation.paused, true);
  const bad = applyConfigUpdate(cur, { automation: { mode: "yolo", roles: { merge: "auto", build: "ja" }, window: { from: "22:00", to: "22:00" }, maxRunsPerDay: 0, maxCostPerDay: "viel", paused: "ja", merge: "ja", deploy: true } });
  assert.equal(bad.errors.length, 9, bad.errors.join(" | "));
});

test("Konsole: Läufe in 24 Stunden bis zur Obergrenze, auch im Eingabefeld", async () => {
  const { MAX_RUNS_PER_DAY } = await import("./automation.ts");
  const { PAGE } = await import("./page.ts");
  const set = (n: number) => applyConfigUpdate({ ...base }, { automation: { maxRunsPerDay: n } });
  assert.deepEqual(set(100).errors, []);
  assert.equal(set(100).config.automation.maxRunsPerDay, 100);
  assert.deepEqual(set(MAX_RUNS_PER_DAY).errors, []);
  assert.match(set(MAX_RUNS_PER_DAY + 1).errors.join(), new RegExp(`1 bis ${MAX_RUNS_PER_DAY}$`));
  assert.ok(PAGE.includes(`id="a-runs" min="1" max="${MAX_RUNS_PER_DAY}"`));
});

test("Konsole: Skript der Seite ist gültiges JavaScript", async () => {
  const { PAGE } = await import("./page.ts");
  const script = PAGE.slice(PAGE.indexOf("<script>") + 8, PAGE.lastIndexOf("</script>"));
  assert.doesNotThrow(() => new Function(script));
});

test("Konsole: jede Phase hat ein Teammitglied mit eigenem Namen", () => {
  assert.deepEqual(ROLES.map((r) => `${r.name}: ${r.person}`),
    ["Spec: Uhura", "Prüfung: Spock", "Design: Geordi", "Umsetzung: Torres", "Abnahme: Worf", "Verbesserung: Data"]);
});

test("Kennzahlen: Durchlaufzeit, erste Abnahme, Rückfragen und Kosten je gemergter Aufgabe", async () => {
  const { flowStats } = await import("./console.ts");
  const row = (t: string, issue: number, phase: string, status: string, seconds = 0, costUsd = 0) =>
    JSON.stringify({ t, repo: "o/r", issue, phase, status, seconds, costUsd });
  const metrics = [
    row("2026-12-20T10:00:00Z", 1, "check", "question", 600, 0.5),
    row("2026-12-20T12:00:00Z", 1, "check", "approved", 600, 0.5),
    row("2026-12-20T14:00:00Z", 1, "accept", "review", 1200, 1),
    row("2026-12-20T20:00:00Z", 1, "done", "merged"),
    row("2026-12-21T10:00:00Z", 2, "accept", "working", 3600, 2),
    row("2026-12-21T12:00:00Z", 2, "accept", "review", 0, 1),
    row("2026-12-21T13:00:00Z", 2, "done", "merged"),
    row("2026-12-22T10:00:00Z", 3, "check", "approved", 60, 9), // nicht gemergt, zählt nicht
  ].join("\n");
  const f = flowStats(metrics, Date.parse("2026-12-27T00:00:00Z"));
  assert.equal(f.merged, 2);
  assert.equal(f.firstPass, 1);
  assert.equal(f.withAccept, 2);
  assert.equal(f.questionsPerTask, 0.5);
  assert.equal(f.costPerMerge, 2.5);
  // #1: 09:50 bis 20:00 = 10,2 h; #2: 09:00 bis 13:00 = 4 h → Median 7,1 h
  assert.equal(f.leadHoursMedian, 7.1);
  // Merge-Zeilen zählen nicht als Läufe
  assert.equal(weekStats(metrics, Date.parse("2026-12-27T00:00:00Z")).runs, 6);
});

test("Auto-Rollout: Zeile in Zugänge", async () => {
  const { autoRolloutText } = await import("./console.ts");
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const d = mkdtempSync(join(tmpdir(), "sf-ar-"));
  assert.equal(autoRolloutText(d), "noch keiner");
  writeFileSync(join(d, "autorollout.json"), JSON.stringify({ at: "2026-12-27T20:00:00Z", result: "ok", title: "Neuer Stand", to: "abc1234567" }));
  assert.match(autoRolloutText(d), /^ok, 27\.12\., 21:00: Neuer Stand$/);
  writeFileSync(join(d, "autorollout.json"), JSON.stringify({ at: "2026-12-27T20:00:00Z", result: "failed", message: "Neuer Stand startete nicht" }));
  assert.match(autoRolloutText(d), /^zurückgesprungen, .*startete nicht/);
});

test("Einspielzeit der Factory: nur gültige Uhrzeiten", () => {
  assert.equal(applyConfigUpdate({ ...base }, { rolloutAt: "05:30" }).config.rolloutAt, "05:30");
  for (const bad of ["7", "24:00", "07:60", "", null, 7]) assert.equal(applyConfigUpdate({ ...base }, { rolloutAt: bad }).errors.length, 1, String(bad));
});
