// Software Factory – wer den nächsten freien Platz bekommt
// Reihenfolge der Issues eines Repos:
//   1. Angefangenes: zuerst Abnahmen, dann Nachbesserungen und unterbrochene Läufe. Laufendes wird nie abgebrochen.
//   2. Fahnen des Menschen ("zeitlich wichtig") samt allen Vorgängern des Schritts, frühester Wunschtermin zuerst
//   3. Einsatzplan des Projektleiters: Issue mit Label "einsatzplan", Abschnitt "Reihenfolge"
//   4. Reihenfolge in PLAN.md, danach die Issue-Nummer
// Die Fahnen liegen auf dem Server (<dataDir>/flags.json) statt als Label auf GitHub. So kann sie kein Agent setzen.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Plan, PlanStep } from "./plan.ts";
import { stepKey, stepOf, type OpenIssue } from "./picks.ts";

// ---------- Fahnen ----------

/** step = Kennung des Plan-Schritts (oder sein Text), due = Wunschtermin JJJJ-MM-TT */
export type Flag = { step: string; due?: string; at: string };
type Flags = Record<string, Flag[]>;
const flagsFile = (dataDir: string) => join(dataDir, "flags.json");
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const validDay = (d: string) => DAY_RE.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d);

function readAll(dataDir: string): Flags {
  try { const f = JSON.parse(readFileSync(flagsFile(dataDir), "utf8")); return f && typeof f === "object" && !Array.isArray(f) ? f : {}; } catch { return {}; }
}
export function flagsOf(dataDir: string, repo: string): Flag[] {
  const list = readAll(dataDir)[repo.toLowerCase()];
  return Array.isArray(list) ? list.filter((f) => typeof f?.step === "string") : [];
}
/** Setzt (on = true, auch um den Termin zu ändern) oder entfernt eine Fahne */
export function setFlag(dataDir: string, repo: string, step: string, on: boolean, due?: string, now = new Date()): Flag[] {
  const all = readAll(dataDir), key = repo.toLowerCase(), old = flagsOf(dataDir, repo);
  const at = old.find((f) => f.step === step)?.at ?? now.toISOString();
  const next = old.filter((f) => f.step !== step).concat(on ? [{ step, ...(due ? { due } : {}), at }] : []);
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(flagsFile(dataDir) + ".tmp", JSON.stringify({ ...all, [key]: next }, null, 2) + "\n");
  renameSync(flagsFile(dataDir) + ".tmp", flagsFile(dataDir));
  return next;
}

const allSteps = (plan: Plan) => plan.phases.flatMap((p) => p.steps);

/** Alle Vorgänger eines Schritts, auch mittelbare. Kreise und unbekannte Kennungen werden übergangen. */
export function ancestors(plan: Plan, step: PlanStep): PlanStep[] {
  const steps = allSteps(plan), seen = new Set<PlanStep>([step]), todo = [step];
  while (todo.length) {
    for (const id of todo.pop()!.needs ?? []) {
      const need = steps.find((s) => s.id === id);
      if (need && !seen.has(need)) { seen.add(need); todo.push(need); }
    }
  }
  seen.delete(step);
  return [...seen];
}

/** Wichtige Schritte (Fahne oder Vorgänger einer Fahne) mit ihrem frühesten Termin, "9999" = ohne Termin. Fertige zählen nicht. */
export function urgentSteps(plan: Plan | undefined, flags: Flag[]): Map<PlanStep, string> {
  const out = new Map<PlanStep, string>();
  if (!plan) return out;
  for (const f of flags) {
    const step = allSteps(plan).find((s) => stepKey(s) === f.step);
    if (!step || step.status === "done") continue;
    for (const s of [step, ...ancestors(plan, step)]) {
      const due = f.due ?? "9999", old = out.get(s);
      if (s.status !== "done" && (old === undefined || due < old)) out.set(s, due);
    }
  }
  return out;
}

/** Fahnen für das Issue "Factory-Status": was markiert ist und welche Vorgänger dafür noch fehlen */
export function flagStatus(plan: Plan | undefined, flags: Flag[]): { step: string; due?: string; pull: string[] }[] {
  return flags.flatMap((f) => {
    const step = plan && allSteps(plan).find((s) => stepKey(s) === f.step);
    if (!step || step.status === "done") return [];
    return [{ step: f.step, ...(f.due ? { due: f.due } : {}), pull: ancestors(plan, step).filter((s) => s.status !== "done").map(stepKey) }];
  });
}

// ---------- Einsatzplan des Projektleiters ----------

export const DISPATCH_LABEL = "einsatzplan";
/** So lange darf der Einsatzplan alt sein, bevor die Konsole meldet, dass sich der Projektleiter nicht rührt */
export const DISPATCH_STALE_HOURS = 6;
export type Dispatch = {
  number: number; url: string; updatedAt: string;
  /** Kennungen ("M11a") oder Issues ("#188") in der gewünschten Reihenfolge */
  order: string[];
  /** Übrige Abschnitte als Text, zum Beispiel Jetzt, Danach, Klärt */
  sections: { title: string; text: string }[];
  /** Was der Mensch entscheiden soll */
  questions: string[];
};

/**
 * Liest den Text des Issues. Jede Überschrift (##) beginnt einen Abschnitt. "Reihenfolge" ist eine Liste, jede Zeile beginnt
 * mit der Kennung des Schritts oder "#Issue"; der Rest der Zeile ist Begründung. "Fragen" ist eine Liste an den Menschen.
 */
export function parseDispatch(body: string): Pick<Dispatch, "order" | "sections" | "questions"> {
  const out: Pick<Dispatch, "order" | "sections" | "questions"> = { order: [], sections: [], questions: [] };
  const text = body.replace(/\r/g, "").replace(/<!--[\s\S]*?-->/g, "");
  for (const part of text.split(/^##\s+/m).slice(1)) {
    const [head, ...lines] = part.split("\n"), title = head.trim();
    const items = lines.map((l) => l.match(/^\s*(?:[-*+]|\d+[.)])\s+(.+?)\s*$/)?.[1]).filter((l): l is string => !!l);
    if (/^Reihenfolge/i.test(title)) {
      for (const i of items) { const id = i.replace(/^[*`]+/, "").match(/^(#\d{1,7}|[A-Z]{1,3}\d{1,3}[a-z]?)\b/)?.[1]; if (id && !out.order.includes(id)) out.order.push(id); }
    } else if (/^Fragen/i.test(title)) out.questions = items.filter((i) => !/^(keine|nichts)\b/i.test(i)).slice(0, 10).map((i) => i.slice(0, 500));
    else {
      const plain = lines.map((l) => l.trim()).filter(Boolean).join("\n").slice(0, 1500);
      if (plain) out.sections.push({ title: title.slice(0, 60), text: plain });
    }
  }
  out.sections = out.sections.slice(0, 8);
  return out;
}

/** Neuester Einsatzplan eines Autors, der das darf. null = es gibt keinen. */
export async function fetchDispatch(gh: (args: string[]) => Promise<string>, repo: string, allowed: (login: string) => boolean): Promise<Dispatch | null> {
  const list: any[] = JSON.parse(await gh(["issue", "list", "-R", repo, "--label", DISPATCH_LABEL, "--state", "open", "--json", "number,url,body,author,updatedAt", "--limit", "10"]));
  const mine = list.filter((i) => allowed(i.author?.login ?? "")).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))[0];
  return mine ? { number: mine.number, url: mine.url, updatedAt: mine.updatedAt, ...parseDispatch(String(mine.body ?? "")) } : null;
}

// ---------- Reihenfolge ----------

type Ranked = { number: number; labels: { name: string }[] };
const stageOf = (i: Ranked) => i.labels.map((l) => l.name).find((n) => n.startsWith("factory:"))?.slice("factory:".length) ?? "";
/** 0 = wartet auf Abnahme, 1 = in Arbeit (Nachbesserung, unterbrochen, Änderungswunsch), 2 = noch nichts begonnen, was ein Platz fertig machen könnte */
const started = (stage: string) => stage === "accepting" ? 0 : ["working", "designing", "checking", "spec", "review"].includes(stage) ? 1 : 2;

export function byPriority<T extends Ranked>(issues: T[], ctx: { plan?: Plan; open?: OpenIssue[]; flags: Flag[]; order: string[] }): T[] {
  const urgent = urgentSteps(ctx.plan, ctx.flags), steps = ctx.plan ? allSteps(ctx.plan) : [];
  const keys = new Map(issues.map((i) => {
    const step = stepOf(ctx.plan, i.number, ctx.open);
    const at = [ctx.order.indexOf(`#${i.number}`), step?.id ? ctx.order.indexOf(step.id) : -1].filter((n) => n >= 0);
    // "~" sortiert hinter jede Ziffer: Issues ohne Fahne kommen nach allen mit Fahne
    return [i, [started(stageOf(i)), (step && urgent.get(step)) ?? "~", at.length ? Math.min(...at) : Infinity, step ? steps.indexOf(step) : Infinity, i.number]] as const;
  }));
  return [...issues].sort((a, b) => {
    const x = keys.get(a)!, y = keys.get(b)!;
    for (let k = 0; k < x.length; k++) if (x[k] !== y[k]) return x[k] < y[k] ? -1 : 1;
    return 0;
  });
}
