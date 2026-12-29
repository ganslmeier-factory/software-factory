// Tokenverbrauch je Teammitglied, hochgerechnet auf 30 Tage, aus metrics.jsonl.
// Reine Funktionen, damit sie ohne Docker und Dateisystem testbar sind.

export const USAGE_PHASES = ["spec", "check", "design", "build", "accept", "improve"] as const;
export type UsagePhase = (typeof USAGE_PHASES)[number];
export type MonthlyUsage = { tokens: number | null; runs: number };

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

/**
 * Tokens aus der Ergebniszeile von Claude Code. modelUsage zählt Unteragenten mit und gilt wie die Kosten für die ganze
 * Sitzung, usage nur für die letzte Runde ohne Unteragenten. Ohne modelUsage null, dann schätzt monthlyTokens aus den Kosten.
 */
export function claudeTokens(result: any) {
  const models = Object.values(result?.modelUsage ?? {}) as any[];
  if (!models.length) return null;
  const sum = (k: string) => models.reduce((a, m) => a + num(m?.[k]), 0);
  const t = {
    input_tokens: sum("inputTokens"), cache_read_input_tokens: sum("cacheReadInputTokens"),
    cache_creation_input_tokens: sum("cacheCreationInputTokens"), output_tokens: sum("outputTokens"),
  };
  return totalTokens(t) ? t : null;
}

/** Alles, was das Modell verarbeitet hat. Bei Codex stecken gecachte und Denk-Tokens schon in Eingabe und Ausgabe, bei Claude ist der Cache getrennt. */
export const totalTokens = (t: any): number =>
  num(t?.input_tokens) + num(t?.cache_read_input_tokens) + num(t?.cache_creation_input_tokens) + num(t?.output_tokens);

/**
 * Schnitt je Phase auf 30 Tage. Zeitraum: seit dem ersten Lauf, höchstens die letzten `maxDays` Tage; `days` nennt ihn für die Anzeige.
 * Claude-Läufe ohne Tokens (vor deren Erfassung) werden aus ihren Kosten geschätzt, mit den Tokens je Dollar aus gemessenen
 * Läufen: gleiche Phase und gleiches Modell, sonst gleiches Modell, sonst alle. Ohne Messung bleibt die Phase bei null.
 */
export function monthlyTokens(metrics: string, now = Date.now(), maxDays = 90) {
  const rows: any[] = [];
  for (const line of metrics.split("\n")) {
    let r: any;
    try { r = JSON.parse(line); } catch { continue; }
    const t = Date.parse(r?.t);
    if (r && USAGE_PHASES.includes(r.phase) && t <= now && t >= now - maxDays * 86400_000) rows.push(r);
  }
  const rates = new Map<string, { tokens: number; cost: number }>();
  const keys = (r: any) => [`${r.phase}|${r.model}`, `|${r.model}`, "|"];
  for (const r of rows) {
    const tokens = totalTokens(r.tokens), cost = num(r.costUsd);
    if (r.agent === "codex" || !tokens || !cost) continue;
    for (const k of keys(r)) { const x = rates.get(k) ?? { tokens: 0, cost: 0 }; rates.set(k, { tokens: x.tokens + tokens, cost: x.cost + cost }); }
  }
  const first = rows.length ? Math.min(...rows.map((r) => Date.parse(r.t))) : now;
  const days = Math.max(1, (now - first) / 86400_000);
  const phases = {} as Record<UsagePhase, MonthlyUsage>;
  let estimated = false;
  for (const p of USAGE_PHASES) {
    const own = rows.filter((r) => r.phase === p);
    let sum = 0, unknown = false;
    for (const r of own) {
      const measured = totalTokens(r.tokens), cost = num(r.costUsd);
      if (measured || r.agent === "codex" || !cost) { sum += measured; continue; }
      const rate = keys(r).map((k) => rates.get(k)).find(Boolean);
      if (!rate) { unknown = true; continue; }
      sum += (cost * rate.tokens) / rate.cost; estimated = true;
    }
    phases[p] = { tokens: unknown || !sum ? null : Math.round((sum / days) * 30), runs: own.length };
  }
  return { days: Math.round(days), estimated, phases };
}
