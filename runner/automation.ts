// Software Factory – Automatik im Dauerbetrieb
// Legt fest, an welchen Stellen die Factory ohne Freigabe des Menschen weitermacht.
//
//   "automation": {
//     "mode": "auto" | "individual",          // auto = alle Rollen ohne Rückfrage
//     "roles": { "check": "auto", "design": "approve", ... },   // nur bei "individual"
//     "merge": "approve" | "auto",             // Umsetzungs-PRs: Merge durch den Menschen (Vorgabe) oder Automerge, siehe automerge.ts
//     "maxRunsPerDay": 80, "maxCostPerDay": 120,             // Bremsen für 24 Stunden (Kosten rechnerisch in USD)
//     "paused": false,                         // Not-Aus: nichts Neues starten, Laufendes abbrechen
//     "leadRepos": ["besitzer/repo"],          // hier arbeitet ein Projektleiter, siehe lead.ts
//     "mergeRepos": ["besitzer/repo"]          // neue Aufgaben stehen hier von selbst auf Automerge
//   }
//
// "mode": "auto" schaltet den Merge nicht mit ein, er hat immer seinen eigenen Schalter.
// Fest und nicht abschaltbar: Specs gibt der Mensch oder sein Projektleiter frei, die Factory deployt nie.
// Auch bei voller Automatik wartet ein Design auf "design-ok", wenn die Spec "Design-Freigabe: ja" verlangt.
// maxReworks und das Zeitlimit gelten weiter. Alles gilt für jedes Issue mit dem Label "factory", rund um die Uhr.
// Frühere Felder "scope" und "window" und das Label "auto" haben keine Wirkung mehr.
// Ohne "automation" in der Config verhält sich die Factory wie bisher (überall Freigabe durch den Menschen).

export type AutoRole = "check" | "design" | "build" | "accept";
export const AUTO_ROLES: AutoRole[] = ["check", "design", "build", "accept"];
export type Automation = {
  mode: "auto" | "individual";
  roles: Partial<Record<AutoRole, "auto" | "approve">>;
  merge: "auto" | "approve";
  maxRunsPerDay: number;
  maxCostPerDay: number;
  paused: boolean;
  leadRepos: string[];
  mergeRepos: string[];
};

/** Wie oft die Automatik einen fehlgeschlagenen Lauf von selbst neu startet, bevor der Mensch entscheidet */
export const AUTO_RETRIES = 1;

/** Obergrenze für „Läufe in 24 Stunden“ in der Konsole */
export const MAX_RUNS_PER_DAY = 200;

export const AUTO_DEFAULTS: Automation = {
  mode: "individual", roles: {}, merge: "approve",
  maxRunsPerDay: 80, maxCostPerDay: 120, paused: false, leadRepos: [], mergeRepos: [],
};

/** Wirksame Einstellungen: fehlende Felder aus den Vorgaben */
export function automationOf(cfg: { automation?: Partial<Automation> }): Automation {
  const a = cfg.automation ?? {};
  return { ...AUTO_DEFAULTS, ...a, roles: { ...(a.roles ?? {}) } };
}

/** Steht das Repo in dieser Liste? GitHub unterscheidet Groß- und Kleinschreibung nicht. */
export const listed = (repos: string[] | undefined, repo: string) => (repos ?? []).some((r) => r.toLowerCase() === repo.toLowerCase());

/** Darf diese Rolle ohne Freigabe weitermachen? */
export const autoFor = (a: Automation, role: AutoRole): boolean => !a.paused && (a.mode === "auto" || a.roles[role] === "auto");

/**
 * Darf die Factory den Umsetzungs-PR einer Aufgabe selbst mergen? Der Schalter im Betrieb hat Vorrang,
 * dazu muss die Aufgabe selbst auf Auto stehen (`job`). Der Not-Aus gilt auch hier.
 */
export const mergeAllowed = (a: Automation, job: boolean): boolean => a.merge === "auto" && job && !a.paused;

/**
 * Läufe und rechnerische Kosten seit `since`, aus metrics.jsonl (Zeilen mit auto: true, also alles außer Specs).
 * Ein Lauf, den ein leeres Claude-Kontingent oder ein ausgefallener Zuarbeiter beendet hat oder der umgezogen ist (moved), zählt nur mit seinen Kosten: Er geht weiter.
 */
export function usageSince(metrics: string, since: Date): { runs: number; costUsd: number } {
  let runs = 0, cost = 0;
  for (const line of metrics.split("\n")) {
    if (!line) continue;
    let r: any;
    try { r = JSON.parse(line); } catch { continue; }
    if (!r?.auto || !(Date.parse(r.t) >= since.getTime())) continue;
    if (r.status !== "limit" && r.status !== "host-lost" && r.status !== "moved") runs++;
    cost += typeof r.costUsd === "number" ? r.costUsd : 0;
  }
  return { runs, costUsd: Math.round(cost * 100) / 100 };
}

/** Ist in den letzten 24 Stunden noch Budget für einen weiteren Lauf? `running` = laufende Läufe, die dazu zählen. */
export function budgetLeft(a: Automation, usage: { runs: number; costUsd: number }, running: number): { ok: boolean; reason?: string } {
  if (usage.runs + running >= a.maxRunsPerDay) return { ok: false, reason: `${a.maxRunsPerDay} Läufe in 24 Stunden erreicht` };
  if (usage.costUsd >= a.maxCostPerDay) return { ok: false, reason: `Kostenbremse ${a.maxCostPerDay} $ in 24 Stunden erreicht` };
  return { ok: true };
}

/** Zusatz für den Prompt, wenn die Rolle ohne Rückfrage arbeiten soll */
export const AUTO_PROMPT =
  "Automatik: Gerade kann niemand antworten. Stelle keine Rückfrage, sondern triff eine begründete Annahme " +
  "und schreibe sie in deinen Bericht unter der Überschrift „Annahmen“, damit der Projektleiter oder der Mensch sie prüfen kann. " +
  "Ende mit question nur, wenn ohne Antwort gar nichts Sinnvolles baubar ist. Merge, Deploy und Zugriffe auf Produktivsysteme sind tabu.";
