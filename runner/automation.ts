// Software Factory – Automatik und Nachtbetrieb
// Legt fest, an welchen Stellen die Factory ohne Freigabe des Menschen weitermacht.
//
//   "automation": {
//     "mode": "auto" | "individual",          // auto = alle Rollen ohne Rückfrage
//     "roles": { "check": "auto", "design": "approve", ... },   // nur bei "individual"
//     "merge": "approve" | "auto",             // Umsetzungs-PRs: Merge durch den Menschen (Vorgabe) oder Automerge, siehe automerge.ts
//     "scope": "label" | "all",               // label = nur Issues der Nachtliste (Label "auto")
//     "window": { "from": "22:00", "to": "06:00" } | null,     // null = rund um die Uhr
//     "maxRunsPerDay": 80, "maxCostPerDay": 120,             // Bremsen für 24 Stunden (Kosten rechnerisch in USD)
//     "paused": false,                         // Not-Aus: nichts Neues starten, Laufendes abbrechen
//     "leadRepos": ["besitzer/repo"],          // hier arbeitet ein Projektleiter, siehe lead.ts
//     "mergeRepos": ["besitzer/repo"]          // neue Nachtjobs stehen hier von selbst auf Automerge
//   }
//
// "mode": "auto" schaltet den Merge nicht mit ein, er hat immer seinen eigenen Schalter.
// Fest und nicht abschaltbar: Specs gibt der Mensch oder sein Projektleiter frei, die Factory deployt nie.
// Auch bei voller Automatik wartet ein Design auf "design-ok", wenn die Spec "Design-Freigabe: ja" verlangt.
// maxReworks und das Zeitlimit gelten weiter.
// Ohne "automation" in der Config verhält sich die Factory wie bisher (überall Freigabe durch den Menschen).

export type AutoRole = "check" | "design" | "build" | "accept";
export const AUTO_ROLES: AutoRole[] = ["check", "design", "build", "accept"];
export type Automation = {
  mode: "auto" | "individual";
  roles: Partial<Record<AutoRole, "auto" | "approve">>;
  merge: "auto" | "approve";
  scope: "label" | "all";
  window: { from: string; to: string } | null;
  maxRunsPerDay: number;
  maxCostPerDay: number;
  paused: boolean;
  leadRepos: string[];
  mergeRepos: string[];
};

/** Label, mit dem ein Issue auf die Nachtliste kommt */
export const AUTO_LABEL = "auto";
/** Wie oft die Automatik einen fehlgeschlagenen Lauf von selbst neu startet, bevor der Mensch entscheidet */
export const AUTO_RETRIES = 1;

/** Obergrenze für „Läufe in 24 Stunden“ in der Konsole */
export const MAX_RUNS_PER_DAY = 200;

export const AUTO_DEFAULTS: Automation = {
  mode: "individual", roles: {}, merge: "approve", scope: "label", window: { from: "22:00", to: "06:00" },
  maxRunsPerDay: 80, maxCostPerDay: 120, paused: false, leadRepos: [], mergeRepos: [],
};

/** Wirksame Einstellungen: fehlende Felder aus den Vorgaben */
export function automationOf(cfg: { automation?: Partial<Automation> }): Automation {
  const a = cfg.automation ?? {};
  return {
    ...AUTO_DEFAULTS, ...a,
    roles: { ...(a.roles ?? {}) },
    window: a.window === undefined ? AUTO_DEFAULTS.window : a.window,
  };
}

/** Steht das Repo in dieser Liste? GitHub unterscheidet Groß- und Kleinschreibung nicht. */
export const listed = (repos: string[] | undefined, repo: string) => (repos ?? []).some((r) => r.toLowerCase() === repo.toLowerCase());

export const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const minutes = (t: string) => { const m = t.match(TIME_RE)!; return Number(m[1]) * 60 + Number(m[2]); };

/**
 * Nachtfenster in der Ortszeit des Servers. `start` ist der letzte Beginn des Fensters (heute oder gestern),
 * also der Beginn der laufenden bzw. der letzten Nacht. Ohne Fenster: immer offen, Bilanz über 24 Stunden.
 */
export function nightWindow(now: Date, win: Automation["window"]): { inside: boolean; start: Date } {
  if (!win || !TIME_RE.test(win.from) || !TIME_RE.test(win.to) || win.from === win.to) {
    return { inside: true, start: new Date(now.getTime() - 86400_000) };
  }
  const from = minutes(win.from), to = minutes(win.to), cur = now.getHours() * 60 + now.getMinutes();
  const inside = from < to ? cur >= from && cur < to : cur >= from || cur < to;
  const start = new Date(now);
  start.setHours(Math.floor(from / 60), from % 60, 0, 0);
  if (start > now) start.setDate(start.getDate() - 1);
  return { inside, start };
}

export const onNightList = (issue: { labels: { name: string }[] }) =>
  issue.labels.some((l) => l.name.toLowerCase() === AUTO_LABEL);

/** Gilt die Automatik für dieses Issue gerade? (Bereich passt und das Fenster ist offen) */
export function inScope(a: Automation, issue: { labels: { name: string }[] }, insideWindow: boolean): boolean {
  if (a.paused || !insideWindow) return false;
  return a.scope === "all" || onNightList(issue);
}

/** Darf diese Rolle beim Issue ohne Freigabe weitermachen? */
export function autoFor(a: Automation, role: AutoRole, issue: { labels: { name: string }[] }, insideWindow: boolean): boolean {
  if (!inScope(a, issue, insideWindow)) return false;
  return a.mode === "auto" || a.roles[role] === "auto";
}

/**
 * Darf die Factory den Umsetzungs-PR dieses Issues selbst mergen? Der Schalter im Betrieb hat Vorrang,
 * dazu muss der Nachtjob selbst auf Auto stehen (`job`). Not-Aus, Nachtliste und Zeitfenster gelten auch hier.
 */
export const mergeAllowed = (a: Automation, issue: { labels: { name: string }[] }, insideWindow: boolean, job: boolean): boolean =>
  a.merge === "auto" && job && onNightList(issue) && inScope(a, issue, insideWindow);

/**
 * Läufe und rechnerische Kosten der Automatik seit `since`, aus metrics.jsonl (Zeilen mit auto: true).
 * Ein Lauf, den ein leeres Claude-Kontingent beendet hat, zählt nur mit seinen Kosten: Er wird wiederholt.
 */
export function nightUsage(metrics: string, since: Date): { runs: number; costUsd: number } {
  let runs = 0, cost = 0;
  for (const line of metrics.split("\n")) {
    if (!line) continue;
    let r: any;
    try { r = JSON.parse(line); } catch { continue; }
    if (!r?.auto || !(Date.parse(r.t) >= since.getTime())) continue;
    if (r.status !== "limit") runs++;
    cost += typeof r.costUsd === "number" ? r.costUsd : 0;
  }
  return { runs, costUsd: Math.round(cost * 100) / 100 };
}

/** Ist in den letzten 24 Stunden noch Budget für einen weiteren Automatik-Lauf? `running` = laufende Automatik-Läufe. */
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
