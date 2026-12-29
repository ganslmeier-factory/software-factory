import { test } from "node:test";
import assert from "node:assert/strict";
import { claudeTokens, monthlyTokens, totalTokens } from "./usage.ts";
import { improveMetric } from "./main.ts";
import { usageSince } from "./automation.ts";

const now = Date.parse("2026-12-29T00:00:00Z");
const row = (day: string, phase: string, o: object = {}) => JSON.stringify({ t: `2026-12-${day}T00:00:00Z`, phase, model: "opus", costUsd: 1, ...o });
const tok = (n: number) => ({ tokens: { input_tokens: n } });

test("Tokens: Claude mit Unteragenten und Cache, Codex ohne doppelte Cache-Tokens", () => {
  const t = claudeTokens({ usage: { input_tokens: 1 }, modelUsage: {
    opus: { inputTokens: 10, outputTokens: 20, cacheReadInputTokens: 300, cacheCreationInputTokens: 40, costUSD: 9 }, haiku: { inputTokens: 5 } } });
  assert.equal(totalTokens(t), 375);
  assert.equal(claudeTokens({ usage: { input_tokens: 1 } }), null);
  assert.equal(claudeTokens({}), null);
  assert.equal(totalTokens({ input_tokens: 100, cached_input_tokens: 80, output_tokens: 10, reasoning_output_tokens: 5 }), 110);
});

test("Tokens im Monat: kurzer Zeitraum wird auf 30 Tage hochgerechnet", () => {
  const u = monthlyTokens([row("19", "build", tok(100)), row("28", "build", tok(200)), row("28", "accept", { agent: "codex", costUsd: 0, ...tok(50) }), "kaputt"].join("\n"), now);
  assert.equal(u.days, 10);
  assert.equal(u.estimated, false);
  assert.deepEqual(u.phases.build, { tokens: 900, runs: 2 });
  assert.deepEqual(u.phases.accept, { tokens: 150, runs: 1 });
  assert.deepEqual(u.phases.improve, { tokens: null, runs: 0 });
});

test("Tokens im Monat: ältere Läufe aus den Kosten geschätzt, erst Phase und Modell, dann Modell, dann alle", () => {
  const u = monthlyTokens([
    row("14", "build", { costUsd: 2 }), row("28", "build", tok(100)), // 200 + 100
    row("28", "check", { model: "sonnet", ...tok(700) }), row("28", "design", { model: "sonnet" }), // Modell: 700
    row("28", "spec", { model: "fable" }), // alle: (100 + 700) / 2 $ = 400
  ].join("\n"), now);
  assert.equal(u.days, 15);
  assert.equal(u.estimated, true);
  assert.deepEqual([u.phases.build.tokens, u.phases.design.tokens, u.phases.spec.tokens], [600, 1400, 800]);
});

test("Tokens im Monat: ohne Messung keine Zahl, alte und leere Daten stören nicht", () => {
  const u = monthlyTokens(row("28", "build"), now);
  assert.deepEqual(u.phases.build, { tokens: null, runs: 1 });
  assert.equal(monthlyTokens("", now).phases.build.runs, 0);
  assert.equal(monthlyTokens(JSON.stringify({ t: "2026-01-01T00:00:00Z", phase: "build", ...tok(5) }), now).phases.build.runs, 0);
});

test("Verbesserungs-Lauf: eigene Zeile, zählt nicht zu den Tagesgrenzen", () => {
  const cfg: any = { factoryRepo: "o/f", model: "opus", dataDir: "/nicht-da" };
  const m = improveMetric(cfg, '{"type":"system"}\n{"type":"result","total_cost_usd":2,"duration_ms":60000,"modelUsage":{"opus":{"inputTokens":7}}}\n', new Date(now));
  assert.deepEqual([m.phase, m.status, m.seconds, totalTokens(m.tokens)], ["improve", "done", 60, 7]);
  assert.equal(usageSince(JSON.stringify(m), new Date(0)).runs, 0);
  assert.equal(improveMetric(cfg, "").status, "failed");
});
