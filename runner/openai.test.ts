import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BUILTIN_LATEST, afterError, SAFETY_FALLBACK, safetyChoice, chooseAgent, claudeFallback, configWarnings, jobCodexHome, keySpendThisMonth, latestOf, loginStale, openaiOf,
  parseModel, plusBlocked, priceFor, rejectedNow, dropCodexHome, renewHome, takeRenewed, type ChoiceInput,
} from "./openai.ts";
import { converter, costOf, errorKind, parsePrice } from "../image/codex-stream.mjs";
import { jobActivity, applyConfigUpdate } from "./console.ts";
import { tasksPathFromStream } from "./progress.ts";

// Katalog wie im Probelauf vom 27.12.2026 (Plus-Konto), ergänzt um abgelöste und versteckte Einträge wie im mitgelieferten Katalog
const CATALOG = { models: [
  { slug: "gpt-6.3-astra", visibility: "list", upgrade: null }, { slug: "gpt-6.2-astra", visibility: "list", upgrade: null },
  { slug: "gpt-6.2-sol", visibility: "list", upgrade: null }, { slug: "gpt-6.1-terra", visibility: "list", upgrade: null },
  { slug: "gpt-6.1-sol", visibility: "list", upgrade: null }, { slug: "gpt-6-astra", visibility: "list", upgrade: null },
  { slug: "gpt-6-sol", visibility: "list", upgrade: null }, { slug: "gpt-6-luna", visibility: "list", upgrade: null },
  { slug: "gpt-5.6-luna", visibility: "list", upgrade: { model: "gpt-6-luna" } },
  { slug: "gpt-daybreak-blue-latest", visibility: "hide", upgrade: null },
] };

test("parseModel: Familie, feste Version, Claude und Tippfehler", () => {
  assert.deepEqual(parseModel("openai:sol"), { provider: "openai", family: "sol" });
  assert.deepEqual(parseModel("OpenAI:Astra"), { provider: "openai", family: "astra" });
  assert.deepEqual(parseModel("openai:gpt-6.2-sol"), { provider: "openai", model: "gpt-6.2-sol" });
  assert.deepEqual(parseModel("claude-opus-5-6"), { provider: "claude", model: "claude-opus-5-6" });
  assert.equal(parseModel("openai:soll").provider, "invalid");
  assert.equal(parseModel("openai:").provider, "invalid");
});

test("latestOf: höchste Versionsnummer je Familie, abgelöste und versteckte zählen nicht", () => {
  assert.equal(latestOf(CATALOG, "astra"), "gpt-6.3-astra");
  assert.equal(latestOf(CATALOG, "sol"), "gpt-6.2-sol");
  assert.equal(latestOf(CATALOG, "terra"), "gpt-6.1-terra");
  assert.equal(latestOf(CATALOG, "luna"), "gpt-6-luna");
  // Neue Version erscheint im Katalog → wird ohne Handarbeit genommen, auch zweistellig
  const next = { models: [...CATALOG.models, { slug: "gpt-6.10-sol", visibility: "list", upgrade: null }] };
  assert.equal(latestOf(next, "sol"), "gpt-6.10-sol");
});

test("latestOf: Abgelehnte Version → nächstältere, ohne Katalog die eingebaute Liste", () => {
  assert.equal(latestOf(CATALOG, "sol", ["gpt-6.2-sol"]), "gpt-6.1-sol");
  assert.equal(latestOf(CATALOG, "astra", ["gpt-6.3-astra"]), "gpt-6.2-astra");
  assert.equal(latestOf(null, "terra"), BUILTIN_LATEST.terra);
  assert.equal(latestOf({ models: [] }, "luna"), "gpt-6-luna");
  assert.equal(latestOf(null, "luna", ["gpt-6-luna"]), null);
});

const base = (over: Partial<ChoiceInput> = {}): ChoiceInput => ({
  wanted: "openai:sol", fallback: "claude-sonnet-5-6", plusLogin: true, keySet: true, keySpent: 0, state: {}, catalog: CATALOG,
  openai: openaiOf(undefined), now: Date.parse("2026-12-28T10:00:00Z"), ...over,
});

test("chooseAgent: Plus zuerst, dann Schlüssel bis zur Monatsgrenze, dann Claude", () => {
  assert.deepEqual(chooseAgent(base()), { agent: "codex", model: "gpt-6.2-sol", auth: "plus" });
  const blocked = { plusBlockedUntil: "2026-12-28T11:00:00Z", plusBlockedReason: "Kontingent aufgebraucht" };
  const key = chooseAgent(base({ state: blocked }));
  assert.equal(key.auth, "key");
  assert.match(key.note!, /Kontingent aufgebraucht/);
  const full = chooseAgent(base({ state: blocked, keySpent: 20 }));
  assert.deepEqual([full.agent, full.model, full.auth], ["claude", "claude-sonnet-5-6", "claude"]);
  assert.match(full.note!, /Budget 20 \$/);
  assert.equal(chooseAgent(base({ plusLogin: false, keySet: false })).agent, "claude");
  assert.equal(chooseAgent(base({ plusLogin: false, openai: openaiOf({ fallbackKey: false }) })).agent, "claude");
  // Pause vorbei → wieder Plus
  assert.equal(chooseAgent(base({ state: { ...blocked, plusBlockedUntil: "2026-12-28T09:00:00Z" } })).auth, "plus");
});

test("chooseAgent: Rückfall bei Terra und Luna, wenn OpenAI die einzige Version ablehnt", () => {
  const at = "2026-12-28T09:00:00Z";
  const terra = chooseAgent(base({ wanted: "openai:terra", state: { rejected: { "gpt-6.1-terra": at } } }));
  assert.deepEqual([terra.agent, terra.model], ["claude", "claude-sonnet-5-6"]);
  assert.match(terra.note!, /Terra/);
  const luna = chooseAgent(base({ wanted: "openai:luna", state: { rejected: { "gpt-6-luna": at } } }));
  assert.deepEqual([luna.agent, luna.model], ["claude", "claude-sonnet-5-6"]); // gpt-5.6-luna ist abgelöst und zählt nicht
  // Ohne Ablehnung laufen beide über Plus
  assert.equal(chooseAgent(base({ wanted: "openai:terra" })).model, "gpt-6.1-terra");
  assert.equal(chooseAgent(base({ wanted: "openai:luna" })).model, "gpt-6-luna");
  // Ablehnung gilt 7 Tage
  assert.equal(chooseAgent(base({ wanted: "openai:terra", state: { rejected: { "gpt-6.1-terra": "2026-12-01T00:00:00Z" } } })).model, "gpt-6.1-terra");
});

test("chooseAgent: Tippfehler und Claude-Modelle", () => {
  const typo = chooseAgent(base({ wanted: "openai:sonne" }));
  assert.equal(typo.agent, "claude");
  assert.match(typo.note!, /Unbekanntes OpenAI-Modell/);
  assert.deepEqual(chooseAgent(base({ wanted: "opus" })), { agent: "claude", model: "opus", auth: "claude" });
  assert.equal(chooseAgent(base({ wanted: "openai:gpt-6.2-sol", state: { rejected: { "gpt-6.2-sol": "2026-12-28T09:00:00Z" } } })).agent, "claude");
  assert.equal(claudeFallback("openai:sol"), "sonnet");
  assert.equal(claudeFallback("claude-opus-5-6"), "claude-opus-5-6");
});

test("afterError: Kontingent pausiert nur Plus, abgelehnte Modelle werden gemerkt", () => {
  const now = new Date("2026-12-28T10:00:00Z");
  const s = afterError({}, "usage_limit", "gpt-6.2-sol", "plus", now);
  assert.equal(s.plusBlockedUntil, "2026-12-28T11:00:00.000Z");
  assert.ok(plusBlocked(s, now.getTime()));
  assert.deepEqual(afterError({}, "usage_limit", "gpt-6.2-sol", "key", now), {});
  assert.equal(afterError({}, "auth", "gpt-6.2-sol", "plus", now).plusBlockedReason, "Anmeldung ungültig");
  const r = afterError({}, "model_not_found", "gpt-6.1-terra", "plus", now);
  assert.deepEqual(rejectedNow(r, now.getTime()), ["gpt-6.1-terra"]);
});

test("keySpendThisMonth: nur Schlüssel-Läufe im laufenden Monat", () => {
  const m = [
    { t: "2026-12-03T01:00:00Z", auth: "key", costUsd: 3.2 }, { t: "2026-12-20T01:00:00Z", auth: "key", costUsd: 1.05 },
    { t: "2026-12-20T01:00:00Z", auth: "plus", costUsd: 0 }, { t: "2026-11-30T23:00:00Z", auth: "key", costUsd: 9 },
    { t: "2026-12-21T01:00:00Z", costUsd: 7 },
  ].map((r) => JSON.stringify(r)).join("\n") + "\nkaputt";
  assert.equal(keySpendThisMonth(m, new Date("2026-12-28T10:00:00Z")), 4.25);
});

test("configWarnings und openaiOf: Fehler melden statt abbrechen", () => {
  assert.deepEqual(configWarnings({ check: "openai:sol", build: "sonnet" }, { keyBudgetUsdPerMonth: 20 }), []);
  const w = configWarnings({ check: "openai:sole", improve: "openai:astra" }, { keyBudgetUsdPerMonth: "viel", fallbackKey: "ja" });
  assert.equal(w.length, 4);
  assert.deepEqual(openaiOf({ keyBudgetUsdPerMonth: -1, fallbackKey: "ja", maxParallel: 0 }), { fallbackKey: true, keyBudgetUsdPerMonth: 20 });
  assert.deepEqual(openaiOf("Unsinn"), { fallbackKey: true, keyBudgetUsdPerMonth: 20 });
  assert.deepEqual(priceFor("gpt-6.2-sol"), [2, 0.2, 10]);
  assert.deepEqual(priceFor("gpt-6.2-sol", { prices: { "gpt-6.2-sol": [1, 0.1, 4] } }), [1, 0.1, 4]);
});

const jwt = (iso: string) => `h.${Buffer.from(JSON.stringify({ exp: Date.parse(iso) / 1000 })).toString("base64url")}.s`;
const loginOf = (access: string, refresh: string, last: string) => JSON.stringify({ auth_mode: "chatgpt", OPENAI_API_KEY: null, last_refresh: last, tokens: { id_token: "i", access_token: access, refresh_token: refresh, account_id: "a" } });
function codexDirs() {
  const root = mkdtempSync(join(tmpdir(), "sf-codex-")), master = join(root, "codex");
  mkdirSync(master);
  return { master, data: join(root, "data"), uid: process.getuid!(), file: join(master, "auth.json") };
}
const json = (f: string) => JSON.parse(readFileSync(f, "utf8"));

test("Anmeldung: Jobs bekommen nur den Zugang, nie das Erneuerungs-Token, und nichts davon kommt zurück", () => {
  const { master, data, uid, file } = codexDirs();
  const access = jwt("2027-01-06T00:00:00Z"), before = loginOf(access, "nur-einmal", "2026-12-27T00:00:00Z");
  writeFileSync(file, before);
  // Mehrere Läufe zugleich: dieselbe Kopie, die zentrale Datei bleibt unberührt
  for (const n of ["sf-job-1", "sf-job-2"]) {
    const home = jobCodexHome(data, n, "plus", uid, master);
    assert.match(readFileSync(join(home, "config.toml"), "utf8"), /cli_auth_credentials_store = "file"/);
    assert.ok(!readFileSync(join(home, "auth.json"), "utf8").includes("nur-einmal"));
    assert.equal(json(join(home, "auth.json")).tokens.access_token, access);
    assert.equal(statSync(join(home, "auth.json")).mode & 0o777, 0o600);
    writeFileSync(join(home, "auth.json"), loginOf(access, "fremd", "2027-01-05T00:00:00Z"));
    dropCodexHome(data, n);
    assert.ok(!existsSync(home));
  }
  assert.equal(readFileSync(file, "utf8"), before);
  assert.ok(!existsSync(join(jobCodexHome(data, "sf-job-3", "key", uid, master), "auth.json")));
});

test("Anmeldung: erneuert nur der Runner, vor dem Ablauf, und übernimmt nur einen vollständigen Erfolg", () => {
  const { master, data, uid, file } = codexDirs();
  const before = loginOf(jwt("2027-01-06T00:00:00Z"), "alt", "2026-12-31T00:00:00Z");
  writeFileSync(file, before);
  assert.equal(loginStale(file, Date.parse("2027-01-02T00:00:00Z")), false);
  assert.equal(loginStale(file, Date.parse("2027-01-04T12:00:00Z")), true, "Zugang läuft in weniger als zwei Tagen ab");
  writeFileSync(file, loginOf("unlesbar", "alt", "2026-12-31T00:00:00Z"));
  assert.equal(loginStale(file, Date.parse("2027-01-06T00:00:00Z")), true, "älter als fünf Tage");
  writeFileSync(file, before);

  // Der Ordner zum Erneuern hat keinen lesbaren Zugang und ein altes Datum, damit Codex es sofort tut
  const home = renewHome(data, uid, master), copy = join(home, "auth.json");
  assert.equal(json(copy).tokens.refresh_token, "alt");
  assert.ok(Date.parse(json(copy).last_refresh) < Date.parse("2026-01-01"));
  assert.equal(takeRenewed(data, master), false, "nicht erneuert");
  assert.equal(readFileSync(file, "utf8"), before);
  for (const bad of ["{halb", loginOf(jwt("2027-01-20T00:00:00Z"), "", "2027-01-05T00:00:00Z"), loginOf("unlesbar", "neu", "2027-01-05T00:00:00Z")]) {
    writeFileSync(join(renewHome(data, uid, master), "auth.json"), bad);
    assert.equal(takeRenewed(data, master), false);
    assert.equal(readFileSync(file, "utf8"), before);
  }
  const good = loginOf(jwt("2027-01-15T00:00:00Z"), "neu", "2027-01-05T00:00:00Z");
  writeFileSync(join(renewHome(data, uid, master), "auth.json"), good);
  assert.equal(takeRenewed(data, master), true);
  assert.equal(readFileSync(file, "utf8"), good);
  assert.ok(!existsSync(home));
  assert.equal(takeRenewed(data, master), false);
  // Lehnt OpenAI die Anmeldung ab, erneuert der Runner beim nächsten Durchlauf
  assert.equal(afterError({}, "auth", "gpt-6-sol", "plus").renewLogin, true);
  assert.equal(afterError({}, "usage_limit", "gpt-6-sol", "plus").renewLogin, undefined);
});

// ---------- Übersetzung der Codex-Ausgabe ----------

const EVENTS = [
  { type: "thread.started", thread_id: "t1" },
  { type: "turn.started" },
  { type: "item.started", item: { id: "i1", type: "command_execution", command: "cat .kiro/specs/fax/tasks.md", status: "in_progress" } },
  { type: "item.completed", item: { id: "i1", type: "command_execution", command: "cat .kiro/specs/fax/tasks.md", exit_code: 0, status: "completed" } },
  { type: "item.completed", item: { id: "i2", type: "file_change", changes: [{ path: "/work/repo/src/fax.ts", kind: "update" }, { path: "/work/repo/src/neu.ts", kind: "add" }] } },
  { type: "item.started", item: { id: "i3", type: "mcp_tool_call", server: "github", tool: "create_pr", arguments: { title: "x" } } },
  { type: "item.completed", item: { id: "i4", type: "agent_message", text: "Fertig, PR ist offen." } },
  { type: "turn.completed", usage: { input_tokens: 39716, cached_input_tokens: 37709, output_tokens: 303, reasoning_output_tokens: 0 } },
].map((e) => JSON.stringify(e));

test("Codex-Ausgabe: Live-Schritte und Fortschritt wie bei Claude Code", () => {
  const conv = converter({ model: "gpt-6.2-sol", now: () => 1000, started: 0 });
  const out = EVENTS.flatMap((l) => conv.line(l));
  const stream = [...out, conv.end(0)].join("\n");
  const a = jobActivity(stream);
  assert.equal(a.toolCalls, 4); // Befehl einmal, zwei Dateien, ein Werkzeug
  assert.equal(a.edited, 2);
  assert.deepEqual(a.steps.map((s) => s.tool ?? "note"), ["note", "create_pr", "Write", "Edit", "Bash"]);
  assert.equal(tasksPathFromStream(stream), ".kiro/specs/fax/tasks.md");
  const result = JSON.parse(stream.split("\n").pop()!);
  assert.deepEqual([result.type, result.is_error, result.result, result.num_turns, result.total_cost_usd, result.duration_ms], ["result", false, "Fertig, PR ist offen.", 1, 0, 1000]);
  assert.equal(result.usage.input_tokens, 39716);
});

test("Codex-Ausgabe: Kosten nur mit Schlüssel, aus Tokens und Preis", () => {
  const usage = { input_tokens: 1_000_000, cached_input_tokens: 400_000, output_tokens: 100_000 };
  assert.ok(Math.abs(costOf(usage, [2, 0.2, 10]) - 2.28) < 1e-9);
  assert.equal(costOf(usage, null), 0);
  assert.deepEqual(parsePrice("2,0.2,10"), [2, 0.2, 10]);
  assert.equal(parsePrice(""), null);
  const conv = converter({ price: [2, 0.2, 10] });
  EVENTS.forEach((l) => conv.line(l));
  assert.equal(JSON.parse(conv.end(0)).total_cost_usd, 0.0146);
});

test("Codex-Ausgabe: Fehler werden eingeordnet, auch wenn sie nur auf stderr stehen", () => {
  assert.equal(errorKind("You've hit your usage limit. Try again in 2 hours."), "usage_limit");
  assert.equal(errorKind('{"error":{"code":"model_not_found"}}'), "model_not_found");
  assert.equal(errorKind("401 Unauthorized: refresh token expired"), "auth");
  assert.equal(errorKind("Datei nicht gefunden"), null);
  const c1 = converter();
  c1.line(JSON.stringify({ type: "turn.failed", error: { message: "The 'gpt-6.1-terra' model is not supported when using Codex with a ChatGPT account." } }));
  const r1 = JSON.parse(c1.end(1));
  assert.deepEqual([r1.is_error, r1.error_kind], [true, "model_not_found"]);
  const r2 = JSON.parse(converter().end(1, "ERROR: You've hit your usage limit for GPT-6.2-Sol."));
  assert.deepEqual([r2.is_error, r2.error_kind], [true, "usage_limit"]);
  const r3 = JSON.parse(converter().end(0));
  assert.equal(r3.error_kind, undefined);
});

test("Konsole: openai:<familie> lässt sich wählen, Tippfehler nicht", () => {
  const ok = applyConfigUpdate({ model: "opus" }, { models: { check: "openai:sol", build: "openai:gpt-6.2-sol" } });
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.config.models.check, "openai:sol");
  assert.equal(applyConfigUpdate({ model: "opus" }, { models: { check: "openai:sonne" } }).errors.length, 1);
  assert.equal(applyConfigUpdate({ model: "opus" }, { model: "openai:astra" }).config.model, "openai:astra");
});

test("Sicherheitssperre: wird erkannt, ändert den OpenAI-Zustand nicht, Ersatzmodell ist einstellbar", () => {
  const msg = "This content was flagged for possible cybersecurity risk. If this seems wrong, try rephrasing your request";
  assert.equal(errorKind(msg), "safety");
  assert.equal(errorKind("rate limit reached for gpt-6.2-sol"), "usage_limit");
  const s = { plusBlockedUntil: "2026-01-01T00:00:00.000Z" };
  assert.equal(afterError(s, "safety", "gpt-6.2-sol", "plus"), s);
  assert.deepEqual(safetyChoice(openaiOf({})), { agent: "claude", model: SAFETY_FALLBACK, auth: "claude", fallback: "safety", note: safetyChoice(openaiOf({})).note });
  assert.equal(SAFETY_FALLBACK, "claude-opus-5-6");
  assert.equal(safetyChoice(openaiOf({ safetyFallback: "sonnet" })).model, "sonnet");
  // Ein OpenAI-Modell als Ersatz ergibt keinen Sinn: Standard gilt, mit Warnung
  assert.equal(safetyChoice(openaiOf({ safetyFallback: "openai:terra" })).model, SAFETY_FALLBACK);
  assert.ok(configWarnings({}, { safetyFallback: "openai:terra" }).some((w) => w.startsWith("openai.safetyFallback")));
  assert.deepEqual(configWarnings({}, { safetyFallback: "claude-opus-5-6" }), []);
});

test("Konverter: Sicherheitssperre landet als error_kind im Ergebnis", () => {
  const c = converter({ model: "gpt-6.2-sol", now: () => 1000, started: 0 });
  c.line(JSON.stringify({ type: "error", message: "This content was flagged for possible cybersecurity risk. If this seems wrong, try rephrasing your request" }));
  const r = JSON.parse(c.end(1, "").split("\n").filter(Boolean).pop()!);
  assert.equal(r.is_error, true);
  assert.equal(r.error_kind, "safety");
});
