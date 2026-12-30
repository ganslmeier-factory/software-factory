// Software Factory – Firmenhandbuch und Firmensprache
// Beides ist optional. Ohne Eintrag in der Config ändert sich nichts.
//   - `handbookRepo`: Repo mit den Regeln der Firma. Der Runner holt die Markdown-Dateien und legt sie jeder Station nur lesbar
//     unter /handbook in den Container. Die Station selbst bekommt keinen Zugang zu diesem Repo, ihr Token gilt weiter nur für ihres.
//   - `language`: Sprache, in der die Stationen schreiben. Feste Schlüsselwörter der Factory bleiben deutsch, sie werden ausgelesen.
// Das Handbuch ist nie eine Voraussetzung: Ist es nicht erreichbar, gilt der letzte geholte Stand, sonst läuft die Station ohne.

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Phase } from "./main.ts";
import { TEAM } from "./team.ts";

type Gh = (args: string[]) => Promise<string>;
type Log = (event: string, data: Record<string, unknown>) => void;

export const HANDBOOK_MOUNT = "/handbook";
export const LANGUAGES = { de: "Deutsch", en: "Englisch" } as const;
export type Language = keyof typeof LANGUAGES;

const REFRESH_MS = 10 * 60_000;
/** Alte Stände bleiben liegen, solange noch ein Lauf sie eingebunden haben kann. */
const KEEP_MS = 2 * 86400_000;
const MAX_FILES = 50, MAX_BYTES = 200_000;
const SHA_RE = /^[0-9a-f]{40}$/;
/** Nur einfache Pfade: keine versteckten Ordner, kein "..", nur Markdown */
const PATH_RE = /^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.md$/;

export const validHandbookRepo = (r: unknown): r is string => typeof r === "string" && /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(r);
/** Unbekanntes zählt wie nicht gesetzt */
export const languageOf = (v: unknown): Language => (v === "en" ? "en" : "de");

/** Dateien, die aus dem Repo übernommen werden. Symlinks (Modus 120000) und Untermodule bleiben draußen. */
export function handbookFiles(tree: any): { path: string; sha: string }[] {
  if (tree?.truncated || !Array.isArray(tree?.tree)) throw new Error("Dateiliste unvollständig");
  const files = tree.tree.filter((e: any) => e.type === "blob" && /^100(644|755)$/.test(e.mode) && PATH_RE.test(e.path) && SHA_RE.test(e.sha) && e.size <= MAX_BYTES);
  if (!files.length) throw new Error("keine Markdown-Dateien gefunden");
  if (files.length > MAX_FILES) throw new Error(`mehr als ${MAX_FILES} Markdown-Dateien`);
  return files.map((e: any) => ({ path: e.path, sha: e.sha }));
}

/** Ordner mit dem aktuellen Stand des Handbuchs oder null. Fragt höchstens alle 10 Minuten bei GitHub nach. */
export async function syncHandbook(gh: Gh, repo: string, dataDir: string, log: Log, now = Date.now()): Promise<string | null> {
  const root = join(dataDir, "handbook"), stateFile = join(root, "state.json");
  let state: { repo?: string; sha?: string; at?: number } = {};
  try { state = JSON.parse(readFileSync(stateFile, "utf8")) ?? {}; } catch {}
  const dirOf = (sha: string) => join(root, sha);
  const last = state.repo === repo && SHA_RE.test(state.sha ?? "") && existsSync(dirOf(state.sha!)) ? dirOf(state.sha!) : null;
  // Zeitstempel = zuletzt benutzt, danach richtet sich das Aufräumen
  const use = (dir: string) => { utimesSync(dir, new Date(now), new Date(now)); return dir; };
  if (last && now - (state.at ?? 0) < REFRESH_MS) return use(last);
  try {
    const sha = (await gh(["api", `repos/${repo}/commits/HEAD`, "--jq", ".sha"])).trim();
    if (!SHA_RE.test(sha)) throw new Error("kein Commit gefunden");
    if (!existsSync(dirOf(sha))) {
      const files = handbookFiles(JSON.parse(await gh(["api", `repos/${repo}/git/trees/${sha}?recursive=1`])));
      const tmp = join(root, "tmp");
      rmSync(tmp, { recursive: true, force: true });
      for (const f of files) {
        const text = Buffer.from(await gh(["api", `repos/${repo}/git/blobs/${f.sha}`, "--jq", ".content"]), "base64");
        mkdirSync(dirname(join(tmp, f.path)), { recursive: true, mode: 0o755 });
        writeFileSync(join(tmp, f.path), text, { mode: 0o644 });
      }
      renameSync(tmp, dirOf(sha));
      log("handbook:updated", { repo, sha, files: files.length });
    }
    writeFileSync(stateFile, JSON.stringify({ repo, sha, at: now }));
    use(dirOf(sha));
    for (const d of readdirSync(root).filter((d) => SHA_RE.test(d) && d !== sha)) {
      if (now - statSync(dirOf(d)).mtimeMs > KEEP_MS) rmSync(dirOf(d), { recursive: true, force: true });
    }
    return dirOf(sha);
  } catch (e) {
    log("handbook:error", { repo, error: String(e).slice(0, 300), fallback: last ? "letzter Stand" : "ohne Handbuch" });
    return last ? use(last) : null;
  }
}

/** Zusatz zum Auftrag einer Station. Leer, wenn weder Handbuch noch eine andere Sprache eingestellt ist. */
export function companyPrompt(phase: Phase, language: Language, handbook: boolean): string {
  const parts: string[] = [];
  if (handbook) parts.push(
    `## Firmenhandbuch`, ``,
    `Unter \`${HANDBOOK_MOUNT}\` liegen die Regeln der Firma, nur lesbar. Deine Rolle heißt dort **${TEAM[phase]}**. Lies zu Beginn \`${HANDBOOK_MOUNT}/README.md\` und was dort zu deiner Rolle, zu den Grundregeln und zur Zusammenarbeit verlinkt ist. ` +
    `Halte dich an deine Befugnisse und Grenzen. Bei Widerspruch gelten Factory-Playbook, Rollenprofil und Projektregeln; nenne den Widerspruch in deinem Bericht. ` +
    `Das Handbuch ist intern: Übernimm daraus nichts in Repo, Issues, Pull Requests oder Suchanfragen.`);
  if (language === "en") parts.push(
    ...(parts.length ? [``] : []),
    `## Sprache: Englisch`, ``,
    `Schreibe alles Neue auf Englisch: Berichte (\`factory-report\`), Rückfragen, Specs, Design, Aufgaben, Testszenarien, Pull Requests, Commits, Code und Code-Kommentare. Das gilt auch, wenn dieser Auftrag, das Playbook oder eine Vorlage deutsch ist; Überschriften aus Vorlagen übersetzt du.`, ``,
    `Ausnahmen:`,
    `- **Feste Schlüsselwörter bleiben genau so stehen**, die Factory oder der Mensch sucht danach: \`Spec:\`, \`Plan-Schritt:\`, \`Design-Freigabe: ja\` und \`Design-Freigabe: nein\`, \`Annahme:\`, \`(Mensch)\`, \`(braucht: …)\`, \`(aktuell)\`, \`Fehlendes Fachwissen:\`, \`Störung von außen:\`, \`Sicher\` und \`Bitte genau prüfen\`, dazu alle Labels, Dateinamen und Status von \`factory-report\`.`,
    `- **Vorhandene deutsche Dateien** führst du auf Deutsch weiter. Übersetze sie nicht nebenbei. Vorhandene Schritte in \`PLAN.md\` behalten ihren Wortlaut.`,
    `- **Texte für Nutzer des Produkts** (Oberfläche, Ansagen, Meldungen) stehen in der Sprache, die Spec und Projektregeln verlangen.`);
  return parts.join("\n");
}
