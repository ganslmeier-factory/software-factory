// Software Factory – Abarbeitungsbaum der Konsole
// Ordnet die offenen Schritte aus PLAN.md an: je Phase ein Band, darin Ebenen von oben nach unten. Ganz oben steht, was in seinem
// Band auf nichts wartet, jeder andere Schritt steht unter seinen Vorgängern. Linien laufen nur in den Lücken zwischen
// Zeilen und Spalten, nie über einen Block. Vorgänger aus einem anderen Band stehen als Text am Block.

import type { Plan, PlanStep } from "./plan.ts";
import { openNeeds, stepBuilt, stepKey, type OpenIssue } from "./picks.ts";

export const BLOCK = { w: 140, h: 84, dx: 164, dy: 132, cols: 6, head: 44 };

export type TreeNode = { key: string; x: number; y: number; needs: string[] };
export type Tree = {
  width: number; height: number; built: number;
  bands: { title: string; current: boolean; y: number; open: number }[];
  nodes: TreeNode[];
  edges: { from: string; to: string; d: string }[];
};

type Cell = { key: string; needs: string[]; inBand: string[]; level: number; row: number; col: number };

/** Verteilt eine Zeile auf Spalten: möglichst nah am Wunsch, ohne Überlappung */
function place(cells: Cell[], want: (c: Cell) => number) {
  const sorted = cells.map((c, i) => ({ c, w: want(c), i })).sort((a, b) => a.w - b.w || a.i - b.i);
  let next = 0;
  sorted.forEach(({ c, w }, i) => {
    c.col = Math.min(Math.max(next, Math.round(w)), BLOCK.cols - (sorted.length - i));
    next = c.col + 1;
  });
}

export function layoutTree(plan: Plan, open: OpenIssue[]): Tree {
  const out: Tree = { width: BLOCK.cols * BLOCK.dx - (BLOCK.dx - BLOCK.w), height: 0, built: 0, bands: [], nodes: [], edges: [] };
  let top = 0;
  for (const phase of plan.phases) {
    const steps = phase.steps.filter((s) => !stepBuilt(plan, s, open));
    out.built += phase.steps.length - steps.length;
    if (!steps.length) continue;
    const ids = new Set(steps.map((s) => s.id).filter(Boolean));
    const cells = steps.map((s: PlanStep): Cell => {
      const needs = openNeeds(plan, s, open).map((n) => n.id);
      return { key: stepKey(s), needs, inBand: needs.filter((n) => ids.has(n)), level: 0, row: 0, col: 0 };
    });
    const by = new Map(cells.map((c) => [c.key, c]));
    // Ebene = längster Weg über offene Vorgänger im selben Band. Die Zahl der Runden begrenzt Kreise im Plan.
    for (let round = 0, moved = true; moved && round < cells.length; round++) {
      moved = false;
      for (const c of cells) { const l = Math.max(-1, ...c.inBand.map((n) => by.get(n)!.level)) + 1; if (l > c.level) { c.level = l; moved = true; } }
    }
    const kids = (c: Cell) => cells.filter((k) => k.inBand.includes(c.key));
    const rows: Cell[][] = [];
    for (const level of [...new Set(cells.map((c) => c.level))].sort((a, b) => a - b)) {
      // Volle Ebenen brechen um. Schritte ohne Nachfolger zuerst, damit die Linien nach unten kurz bleiben.
      const here = cells.filter((c) => c.level === level);
      const sorted = here.length > BLOCK.cols ? [...here.filter((c) => !kids(c).length), ...here.filter((c) => kids(c).length)] : here;
      for (let i = 0; i < sorted.length; i += BLOCK.cols) rows.push(sorted.slice(i, i + BLOCK.cols));
    }
    rows.forEach((row, r) => row.forEach((c, i) => { c.row = r; c.col = i; }));
    const mean = (list: Cell[], own: number) => (list.length ? list.reduce((a, c) => a + c.col, 0) / list.length : own);
    for (let round = 0; round < 4; round++) {
      for (const row of rows) place(row, (c) => mean(c.inBand.map((n) => by.get(n)!), c.col));
      for (const row of [...rows].reverse()) place(row, (c) => mean(kids(c), mean(c.inBand.map((n) => by.get(n)!), c.col)));
    }
    const y0 = top + BLOCK.head, x = (c: Cell) => c.col * BLOCK.dx, y = (c: Cell) => y0 + c.row * BLOCK.dy;
    out.bands.push({ title: phase.title || "Schritte", current: phase.current, y: top, open: steps.length });
    for (const c of cells) out.nodes.push({ key: c.key, x: x(c), y: y(c), needs: c.needs });
    // Jeder Vorgänger bekommt eine eigene Spur, damit Linien nicht aufeinander liegen
    const sources = cells.filter((c) => kids(c).length);
    for (const to of cells) {
      const from = to.inBand.map((n) => by.get(n)!).filter((f) => f.row < to.row).sort((a, b) => a.col - b.col);
      from.forEach((f, i) => {
        const lane = (sources.indexOf(f) % 5) * 4, fan = kids(f).sort((a, b) => a.col - b.col);
        const x1 = x(f) + BLOCK.w / 2 + (fan.indexOf(to) - (fan.length - 1) / 2) * Math.min(14, 110 / fan.length);
        const x2 = x(to) + BLOCK.w / 2 + (i - (from.length - 1) / 2) * Math.min(18, 110 / from.length);
        const y1 = y(f) + BLOCK.h, y2 = y(to), a = y1 + 12 + lane, b = y2 - 36 + lane;
        // Liegen Zeilen dazwischen, geht es durch die Lücke neben der Zielspalte
        const gutter = to.col > f.col || to.col === BLOCK.cols - 1 ? x(to) - 20 + lane : x(to) + BLOCK.w + 4 + lane;
        const d = to.row === f.row + 1 ? `M${x1} ${y1}V${a}H${x2}V${y2}` : `M${x1} ${y1}V${a}H${gutter}V${b}H${x2}V${y2}`;
        out.edges.push({ from: f.key, to: to.key, d });
      });
    }
    top = y0 + rows.length * BLOCK.dy + 4;
  }
  out.height = Math.max(0, top);
  return out;
}
