// Wann welche Verbesserung der Factory auf diesem Server ankam, aus dem Protokoll von Git (.git/logs/HEAD).
// Dort steht jeder Wechsel des Standes mit Zeitpunkt, vom automatischen Rollout wie von Hand, auch rückwirkend.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export type Rollout = { at: string; titles: string[] };
type Move = { from: string; to: string; at: string };

/** Eingespielte Stände. Ein Rücksprung nimmt zurück, was danach kam: Das lief nie oder nur kurz. */
export function parseReflog(log: string): Move[] {
  const live: Move[] = [];
  for (const line of log.split("\n")) {
    const m = line.match(/^([0-9a-f]{40}) ([0-9a-f]{40}) .*> (\d+) [+-]\d{4}\t(\w+)/);
    if (!m || m[1] === m[2] || /^0+$/.test(m[1]) || !["pull", "merge", "reset"].includes(m[4])) continue;
    const back = m[4] === "reset" ? live.findIndex((x) => x.from === m[2]) : -1;
    if (back >= 0) live.splice(back);
    else live.push({ from: m[1], to: m[2], at: new Date(Number(m[3]) * 1000).toISOString() });
  }
  return live;
}

/** Titel der Pull Requests aus `git log --first-parent` mit Betreff und Text, sonst der Betreff */
export const titlesOf = (log: string): string[] => log.split("\x1e").map((x) => x.trim()).filter(Boolean).map((x) => {
  const [subject, body = ""] = x.split("\x1f");
  return (/^Merge pull request #\d+/.test(subject) && body.trim().split("\n")[0].trim()) || subject.trim();
}).reverse();

let cache: { key: string; list: Rollout[] } | null = null;
export function rollouts(root = join(import.meta.dirname, "..")): Rollout[] {
  let log = "";
  try { log = readFileSync(join(root, ".git/logs/HEAD"), "utf8"); } catch { return []; }
  const key = `${root}\n${log}`;
  if (cache?.key === key) return cache.list;
  const list = parseReflog(log).map(({ from, to, at }) => {
    try { return { at, titles: titlesOf(execFileSync("git", ["log", "--first-parent", "--format=%s%x1f%b%x1e", `${from}..${to}`], { cwd: root, encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] })) }; }
    catch { return { at, titles: [] }; }
  });
  cache = { key, list };
  return list;
}
