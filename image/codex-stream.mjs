#!/usr/bin/env node
// Übersetzt die JSON-Ereignisse von `codex exec --json` in das Format von Claude Code (stream-json).
// So lesen Runner und Konsole Live-Schritte, Fortschritt und Ergebnis eines Codex-Laufs wie bei Claude Code.
// Aufruf im Job: codex exec --json … | node /factory/codex-stream.mjs > /work/claude.jsonl
// Umgebung: CODEX_PRICE = "<Eingabe>,<Eingabe gecacht>,<Ausgabe>" in $ je 1 Mio. Tokens (leer oder 0,0,0 = Abo),
//           MODEL = verwendetes Modell (nur zur Anzeige), STARTED_MS = Startzeit für die Laufdauer.

/** Ordnet eine Fehlermeldung von OpenAI ein: Darauf reagiert der Runner (Schlüssel statt Plus, ältere Version). */
export function errorKind(text) {
  const t = String(text ?? "").toLowerCase();
  // Vor usage_limit: Die Sperrmeldung rät zum Umformulieren, das ist kein Kontingent
  if (/flagged for possible (cyber ?security|cyber|safety|policy)|content was flagged|cyber_policy|safety_block|blocked by (our )?(safety|usage) polic/.test(t)) return "safety";
  if (/model_not_found|model is not supported|not supported when using codex with a chatgpt account|does not exist or you do not have access/.test(t)) return "model_not_found";
  if (/usage limit|usage_limit|rate limit reached for|quota|insufficient_quota|you've hit your|try again in|purchase more credits|upgrade to pro/.test(t)) return "usage_limit";
  if (/\b401\b|unauthorized|refresh token|token (is )?(expired|invalid)|not logged in|please log in|login required|invalid_api_key|incorrect api key/.test(t)) return "auth";
  return null;
}

/** Kosten in $ aus den Tokens. Die gecachten Eingabe-Tokens sind in input_tokens enthalten. */
export function costOf(usage, price) {
  if (!price || !usage) return 0;
  const [pin, pcached, pout] = price;
  const input = usage.input_tokens ?? 0, cached = Math.min(usage.cached_input_tokens ?? 0, input), output = usage.output_tokens ?? 0;
  return ((input - cached) * pin + cached * pcached + output * pout) / 1_000_000;
}

export function parsePrice(text) {
  const p = String(text ?? "").split(",").map(Number);
  return p.length === 3 && p.every((n) => Number.isFinite(n) && n >= 0) ? p : null;
}

const short = (v, n = 400) => (typeof v === "string" ? v : JSON.stringify(v ?? "")).slice(0, n);

/**
 * Zustand über alle Zeilen. `line(raw)` liefert die Claude-Zeilen zu einer Codex-Zeile, `end(exitCode)` die Ergebniszeile.
 * Gezeigt wird jeder Schritt einmal: Befehle und Werkzeuge beim Start, Dateiänderungen, Suchen und Texte beim Abschluss.
 */
export function converter({ price = null, model = "", now = () => Date.now(), started = now() } = {}) {
  const usage = { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0 };
  let turns = 0, lastText = "", error = "", sessionId = "", n = 0;
  const shown = new Set();
  const assistant = (content) => JSON.stringify({ type: "assistant", message: { role: "assistant", content }, session_id: sessionId });
  const tool = (id, name, input) => assistant([{ type: "tool_use", id: `codex_${id || ++n}`, name, input }]);

  function line(raw) {
    let ev;
    try { ev = JSON.parse(raw); } catch { return []; }
    if (!ev || typeof ev !== "object") return [];
    if (ev.type === "thread.started") {
      sessionId = String(ev.thread_id ?? "");
      return [JSON.stringify({ type: "system", subtype: "init", session_id: sessionId, model, agent: "codex" })];
    }
    if (ev.type === "turn.completed") {
      turns++;
      for (const k of Object.keys(usage)) usage[k] += Number(ev.usage?.[k] ?? 0) || 0;
      return [];
    }
    if (ev.type === "turn.failed") { error = short(ev.error?.message ?? ev.error ?? "Turn fehlgeschlagen", 2000); return []; }
    if (ev.type === "error") { error = short(ev.message ?? ev.error ?? "Fehler", 2000); return []; }
    const item = ev.item;
    if (!item || !String(ev.type).startsWith("item.")) return [];
    const done = ev.type === "item.completed", id = String(item.id ?? "");
    const once = (fn) => { if (shown.has(id) && id) return []; if (id) shown.add(id); return fn(); };
    switch (item.type) {
      case "agent_message":
        if (!done || !item.text) return [];
        lastText = String(item.text);
        return [assistant([{ type: "text", text: lastText }])];
      case "command_execution":
        return once(() => [tool(id, "Bash", { command: String(item.command ?? "") })]);
      case "file_change":
        if (!done) return [];
        return (Array.isArray(item.changes) ? item.changes : []).map((c, i) =>
          tool(`${id}_${i}`, c.kind === "add" ? "Write" : "Edit", { file_path: String(c.path ?? "") }));
      case "web_search":
        return done ? [tool(id, "WebSearch", { description: String(item.query ?? "") })] : [];
      case "mcp_tool_call":
      case "tool_call":
      case "collab_tool_call":
        return once(() => [tool(id, String(item.tool ?? item.name ?? "Werkzeug"), { description: short(item.arguments ?? item.input ?? item.server ?? "", 300) })]);
      case "todo_list":
        if (!done || !Array.isArray(item.items)) return [];
        return [assistant([{ type: "text", text: item.items.map((t) => `${t.completed ? "☑" : "☐"} ${t.text}`).join(" · ") }])];
      case "error":
        if (done) error = short(item.message, 2000);
        return [];
      default:
        return [];
    }
  }

  /** stderr von Codex: Manche Fehler (Anmeldung, Kontingent) stehen nur dort */
  function end(exitCode, stderr = "") {
    if (exitCode !== 0 && !error && stderr.trim()) error = stderr.trim().slice(-2000);
    const isError = exitCode !== 0 || (!!error && !lastText);
    const kind = isError ? errorKind(error) : null;
    return JSON.stringify({
      type: "result", subtype: isError ? "error_during_execution" : "success", is_error: isError,
      result: isError && error ? error : lastText, num_turns: turns, duration_ms: now() - started,
      total_cost_usd: Math.round(costOf(usage, price) * 10000) / 10000, usage, agent: "codex", model,
      ...(kind ? { error_kind: kind } : {}), session_id: sessionId,
    });
  }
  return { line, end };
}

// Als Programm: stdin → stdout, Exit-Code von Codex als erstes Argument (nach dem Lauf)
if (import.meta.url === `file://${process.argv[1]}`) {
  const { createInterface } = await import("node:readline");
  const { readFileSync } = await import("node:fs");
  const [mode, file, code, errFile] = process.argv.slice(2);
  const conv = converter({ price: parsePrice(process.env.CODEX_PRICE), model: process.env.MODEL ?? "",
    ...(Number(process.env.STARTED_MS) > 0 ? { started: Number(process.env.STARTED_MS) } : {}) });
  if (mode === "--result") {
    // Ergebniszeile aus der fertigen Rohausgabe (damit auch ein Absturz von Codex eine Ergebniszeile hinterlässt)
    let text = "";
    try { text = readFileSync(file, "utf8"); } catch {}
    for (const l of text.split("\n")) conv.line(l);
    let stderr = "";
    try { stderr = errFile ? readFileSync(errFile, "utf8") : ""; } catch {}
    process.stdout.write(conv.end(Number(code) || 0, stderr) + "\n");
  } else {
    const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
    for await (const l of rl) for (const out of conv.line(l)) process.stdout.write(out + "\n");
  }
}
