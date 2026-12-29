#!/usr/bin/env node
// Ein Lauf kann aus mehreren Runden bestehen (Agent, Checks ohne Agent, Agent behebt Rotes). Jede Runde hängt eigene
// Ergebniszeilen an claude.jsonl an. Runner und Konsole lesen nur die letzte Zeile, deshalb schreibt dieses Skript eine
// Zeile mit den Summen. Aufruf: node merge-results.mjs < claude.jsonl
// Kosten: Eine fortgesetzte Claude-Sitzung meldet immer ihre Gesamtkosten, also zählt je Sitzung der letzte Wert.
// Dasselbe gilt für modelUsage (Tokens je Modell, mit Unteragenten). Läufe mit eigener Sitzung (Codex) werden addiert.

export function mergeResults(text) {
  const results = [];
  for (const line of text.split("\n")) {
    if (!line.includes('"result"')) continue;
    try { const r = JSON.parse(line); if (r?.type === "result") results.push(r); } catch {}
  }
  if (results.length < 2) return null;
  const costs = new Map(), models = new Map(), usage = {}, modelUsage = {};
  let turns = 0, duration = 0;
  results.forEach((r, i) => {
    const key = r.session_id || `#${i}`;
    if (Number(r.total_cost_usd) > 0 || !costs.has(key)) costs.set(key, Number(r.total_cost_usd) || 0);
    if (Object.keys(r.modelUsage ?? {}).length) models.set(key, r.modelUsage);
    turns += Number(r.num_turns) || 0;
    duration += Number(r.duration_ms) || 0;
    for (const [k, v] of Object.entries(r.usage ?? {})) if (typeof v === "number") usage[k] = (usage[k] ?? 0) + v;
  });
  for (const byModel of models.values()) for (const [m, u] of Object.entries(byModel)) {
    modelUsage[m] ??= {};
    for (const [k, v] of Object.entries(u ?? {})) if (typeof v === "number") modelUsage[m][k] = (modelUsage[m][k] ?? 0) + v;
  }
  const cost = [...costs.values()].reduce((a, b) => a + b, 0);
  return { ...results.at(-1), num_turns: turns, duration_ms: duration, total_cost_usd: Math.round(cost * 10000) / 10000, usage, ...(models.size ? { modelUsage } : {}) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  let text = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) text += chunk;
  const merged = mergeResults(text);
  if (merged) process.stdout.write(JSON.stringify(merged) + "\n");
}
