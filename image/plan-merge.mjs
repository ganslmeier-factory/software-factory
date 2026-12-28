#!/usr/bin/env node
// Löst einen Konflikt in PLAN.md ohne Agent: Es gilt der Stand des Standard-Branches, dazu kommt nur, was ein Bau dort
// ändern darf, nämlich Status und #Issue in der Zeile seines Schritts. Hat der Branch mehr geändert, ist das kein Fall
// für dieses Skript (null bzw. Exit 1), dann entscheidet ein Agent.
// Aufruf: node plan-merge.mjs <basis> <branch> <standard-branch>   → schreibt das Ergebnis nach stdout

const STEP = /^([-*+]\s+\[)([ xX~!])(\]\s+)(.*?)((?:\s+\(?#\d{1,7}\)?)*)\s*$/;

/** Zerlegt eine Schritt-Zeile in Kennung, Zeichen, Text und Issue-Verweise, sonst null */
function step(line) {
  const m = line.match(STEP);
  return m && m[4] ? { pre: m[1], mark: m[2], mid: m[3], text: m[4], refs: m[5].match(/#\d+/g) ?? [], id: m[4].split(/\s+/)[0] } : null;
}
const show = (s) => `${s.pre}${s.mark}${s.mid}${s.text}${s.refs.length ? " " + s.refs.join(" ") : ""}`;
const lines = (t) => t.replace(/\r/g, "").split("\n");

export function mergePlan(base, ours, theirs) {
  const b = lines(base), o = lines(ours), out = lines(theirs);
  if (b.length !== o.length) return null;
  for (let i = 0; i < b.length; i++) {
    if (b[i] === o[i]) continue;
    const from = step(b[i]), to = step(o[i]);
    if (!from || !to || from.text !== to.text || from.refs.some((r) => !to.refs.includes(r))) return null;
    const at = out.map((l, k) => [step(l), k]).filter(([s]) => s?.id === from.id);
    if (at.length !== 1) return null;
    const [now, k] = at[0];
    if (to.mark !== from.mark) {
      // Beide Seiten haben den Status verschieden geändert: nicht raten
      if (now.mark !== from.mark && now.mark !== to.mark) return null;
      now.mark = to.mark;
    }
    for (const r of to.refs) if (!from.refs.includes(r) && !now.refs.includes(r)) now.refs.push(r);
    out[k] = show(now);
  }
  return out.join("\n");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { readFileSync } = await import("node:fs");
  const [base, ours, theirs] = process.argv.slice(2, 5).map((f) => readFileSync(f, "utf8"));
  const merged = mergePlan(base, ours, theirs);
  if (merged === null) process.exit(1);
  process.stdout.write(merged);
}
