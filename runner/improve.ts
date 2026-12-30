// Software Factory – täglicher Verbesserungs-Lauf (Data)
// Einmal am Tag wertet er die neuen Zahlen aus. Der Runner legt ihm alles in den Arbeitsordner und verarbeitet danach, was er dort hinterlässt:
//   zahlen.json    → Verlauf je Tag und Woche (history.ts), wie in der Konsole
//   postfach.json  → Anfragen an O'Brien und Scotty samt Antworten, aus dem internen Repo
//   bericht.md     ← Tagesbericht, landet in <dataDir>/improve-reports/<tag>.md und in der Konsole
//   anfragen.json  ← neue Anfragen oder Antworten; der Runner legt daraus Issues im internen Repo an
// So braucht der Container keinen Zugang zum internen Repo, und Berichte über die Infrastruktur landen nicht im öffentlichen Factory-Repo.

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseMetrics } from "./history.ts";
import { validTime } from "./limits.ts";
import { ensureLabel } from "./picks.ts";

export type ImproveConfig = {
  /** Uhrzeit (deutsche Zeit), ab der täglich ausgewertet wird. "" = aus, dann nur mit `factory-improve`. Vorgabe 05:00 */
  at?: string;
  /** Nur alle X Tage statt täglich. 0 und 1 = täglich */
  everyDays?: number;
  /** Privates Repo für Anfragen an O'Brien und Scotty. Vorgabe: `factory` beim selben Besitzer wie das Factory-Repo */
  inboxRepo?: string;
};

/** Vor der Einspielzeit der Updates (07:00): Was bis dahin gemergt ist, gilt noch am selben Tag */
export const IMPROVE_AT = "05:00";
export const improveAt = (c?: ImproveConfig): string => c?.at === "" ? "" : validTime(c?.at) ? c!.at! : IMPROVE_AT;

const day = (ms: number) => new Date(ms).toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });
const time = (ms: number) => new Date(ms).toLocaleTimeString("sv-SE", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit" });

/** Ist die tägliche Auswertung fällig? Höchstens einmal je Kalendertag und nur, wenn seit der letzten etwas gelaufen ist. */
export function improveDue(c: ImproveConfig | undefined, metrics: string, last: number | null, now = Date.now()): boolean {
  const at = improveAt(c);
  if (!at || time(now) < at) return false;
  const every = Math.max(1, Math.floor(Number(c?.everyDays) || 1));
  if (last !== null && (Date.parse(day(now)) - Date.parse(day(last))) / 86400_000 < every) return false;
  return parseMetrics(metrics).some((r) => r.phase !== "improve" && (last === null || Date.parse(r.t) > last));
}

// ---------- Tagesberichte ----------

export const reportsDir = (dataDir: string) => join(dataDir, "improve-reports");
export function saveReport(dataDir: string, text: string, now = Date.now()) {
  mkdirSync(reportsDir(dataDir), { recursive: true });
  writeFileSync(join(reportsDir(dataDir), `${day(now)}.md`), text.trim() + "\n");
}
/** Neuester Bericht für die Konsole */
export function lastReport(dataDir: string): { day: string; text: string } | null {
  if (!existsSync(reportsDir(dataDir))) return null;
  const f = readdirSync(reportsDir(dataDir)).filter((x) => /^\d{4}-\d{2}-\d{2}\.md$/.test(x)).sort().pop();
  return f ? { day: f.slice(0, 10), text: readFileSync(join(reportsDir(dataDir), f), "utf8").slice(0, 8000) } : null;
}

// ---------- Postfach ----------

type Gh = (args: string[], input?: string) => Promise<string>;
export const INBOX_LABELS = {
  obrien: { label: "fuer-obrien", description: "Anfrage von Data an O'Brien (IT-Infrastruktur)" },
  scotty: { label: "fuer-scotty", description: "Vorschlag von Data, den Scotty entscheidet" },
} as const;
export type Recipient = keyof typeof INBOX_LABELS;
export type InboxItem = {
  issue: number; an: Recipient; titel: string; text: string; offen: boolean; geaendert: string;
  antworten: { von: string; am: string; text: string }[];
};
export type Request = { an: Recipient; titel: string; text: string } | { issue: number; text: string; erledigt: boolean };

export const inboxRepo = (c: ImproveConfig | undefined, factoryRepo: string) => c?.inboxRepo || `${factoryRepo.split("/")[0]}/factory`;
const MAX_REQUESTS = 3, KEEP_DAYS = 14;
const FOOTER = "\n\n---\n_Data, Verbesserungs-Lauf der Software Factory. Antwort bitte als Kommentar hier. Data liest sie beim nächsten täglichen Lauf und schließt das Issue._";

/** In einem öffentlichen Repo könnte jeder die Berichte lesen */
async function assertPrivate(gh: Gh, repo: string) {
  if ((await gh(["api", `repos/${repo}`, "--jq", ".private"])).trim() !== "true") throw new Error(`${repo} ist nicht privat`);
}

/** Offene Anfragen und die der letzten 14 Tage */
export async function readInbox(gh: Gh, repo: string, now = Date.now()): Promise<InboxItem[]> {
  await assertPrivate(gh, repo);
  const out: InboxItem[] = [];
  for (const an of Object.keys(INBOX_LABELS) as Recipient[]) {
    const list: any[] = JSON.parse(await gh(["issue", "list", "-R", repo, "--label", INBOX_LABELS[an].label, "--state", "all", "--limit", "50", "--json", "number,title,body,state,updatedAt,comments"]));
    for (const i of list) {
      if (i.state !== "OPEN" && now - Date.parse(i.updatedAt) > KEEP_DAYS * 86400_000) continue;
      out.push({ issue: i.number, an, titel: i.title, text: String(i.body ?? "").replace(FOOTER, "").slice(0, 4000), offen: i.state === "OPEN", geaendert: i.updatedAt,
        antworten: (i.comments ?? []).slice(-10).map((c: any) => ({ von: c.author?.login ?? "", am: c.createdAt, text: String(c.body ?? "").slice(0, 8000) })) });
    }
  }
  return out;
}

/** Der Container schreibt die Datei, also nichts davon ungeprüft übernehmen */
export function parseRequests(raw: unknown): Request[] {
  if (!Array.isArray(raw)) return [];
  const out: Request[] = [];
  for (const r of raw) {
    const text = typeof r?.text === "string" ? r.text.trim().slice(0, 6000) : "";
    if (!text) continue;
    if (Number.isInteger(r.issue) && r.issue > 0) out.push({ issue: r.issue, text, erledigt: r.erledigt === true });
    else if (Object.hasOwn(INBOX_LABELS, r.an) && typeof r.titel === "string" && r.titel.trim()) out.push({ an: r.an, titel: r.titel.replace(/\s+/g, " ").trim().slice(0, 120), text });
  }
  return out;
}

/** Legt Anfragen als Issues an, höchstens drei neue je Lauf. Kommentieren und schließen geht nur bei Issues aus dem Postfach. */
export async function sendRequests(gh: Gh, repo: string, requests: Request[], redact: (s: string) => string = (s) => s): Promise<{ created: number; answered: number }> {
  const done = { created: 0, answered: 0 };
  if (!requests.length) return done;
  const open = (await readInbox(gh, repo)).filter((i) => i.offen);
  for (const r of requests) {
    if ("issue" in r) {
      if (!open.some((i) => i.issue === r.issue)) continue;
      await gh(["issue", "comment", String(r.issue), "-R", repo, "--body-file", "-"], redact(r.text));
      if (r.erledigt) await gh(["issue", "close", String(r.issue), "-R", repo]);
      done.answered++;
      continue;
    }
    const title = redact(r.titel);
    if (done.created >= MAX_REQUESTS || open.some((i) => i.an === r.an && i.titel.toLowerCase() === title.toLowerCase())) continue;
    const { label, description } = INBOX_LABELS[r.an];
    await ensureLabel(gh, repo, label, "ededed", description);
    await gh(["issue", "create", "-R", repo, "--title", title, "--label", label, "--body-file", "-"], redact(r.text) + FOOTER);
    done.created++;
  }
  return done;
}
