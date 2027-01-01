// Software Factory – Wartungsstopp
// Anders als der Not-Aus bricht er nichts ab: Es startet nichts Neues, Laufendes wird fertig, danach ist der Server frei.
// Schalter: <dataDir>/maintenance.json, gesetzt von scripts/maintenance.sh (Befehl factory-maintenance) oder der Konsole.
// Er liegt als Datei auf der Platte und gilt deshalb auch nach einem Neustart des Servers, bis ihn jemand aufhebt.
// Antwort des Runners: <dataDir>/maintenance-state.json. "ready" schreibt nur ein Durchlauf, der schon mit dem Stopp begonnen hat:
// Ein Durchlauf von davor könnte noch einen Job starten. `since` ordnet die Antwort genau diesem Stopp zu.

import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Maintenance = { since: string; by: string; reason: string };
export type MaintenanceState = { since: string; at: string; ready: boolean; running: string[] };

const FILE = "maintenance.json", STATE = "maintenance-state.json";
const text = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, 200) : "");

/** Gilt gerade ein Wartungsstopp? Eine unlesbare Datei zählt als Stopp: lieber stehen bleiben als in die Wartung hinein starten. */
export function maintenanceOf(dataDir: string): Maintenance | null {
  let raw: string;
  try { raw = readFileSync(join(dataDir, FILE), "utf8"); }
  catch (e: any) { return e?.code === "ENOENT" ? null : { since: "", by: "", reason: "" }; }
  try { const m = JSON.parse(raw); return { since: text(m?.since), by: text(m?.by), reason: text(m?.reason) }; }
  catch { return { since: "", by: "", reason: "" }; }
}

const write = (path: string, data: unknown) => { writeFileSync(`${path}.new`, JSON.stringify(data) + "\n"); renameSync(`${path}.new`, path); };

/** Ein bestehender Stopp bleibt, wie er ist: Sonst verlöre die laufende Wartung ihren Namen. */
export function setMaintenance(dataDir: string, on: boolean, by = "", reason = "", now = new Date()) {
  if (!on) rmSync(join(dataDir, FILE), { force: true });
  else if (!maintenanceOf(dataDir)) write(join(dataDir, FILE), { since: now.toISOString(), by: text(by), reason: text(reason) });
}

/** Nach jedem Durchlauf: Was läuft noch? `m` ist der Stopp, den der Durchlauf an seinem Anfang gesehen hat. */
export function reportMaintenance(dataDir: string, m: Maintenance | null, running: string[], now = new Date()) {
  if (!m) { rmSync(join(dataDir, STATE), { force: true }); return; }
  write(join(dataDir, STATE), { since: m.since, at: now.toISOString(), ready: !running.length, running } satisfies MaintenanceState);
}

export function maintenanceState(dataDir: string, m: Maintenance): MaintenanceState | null {
  try { const s = JSON.parse(readFileSync(join(dataDir, STATE), "utf8")); return s?.since === m.since && Array.isArray(s.running) ? s : null; }
  catch { return null; }
}

const PREFIX = "Wartungsstopp";
export const isMaintenanceText = (t: string) => t.startsWith(PREFIX);
/** Kurzer Satz ohne laufende Jobs, steht auch im Status-Issue und soll es nicht ständig ändern */
export function maintenanceText(m: Maintenance): string {
  const at = Date.parse(m.since);
  const since = Number.isNaN(at) ? "" : ` seit ${new Date(at).toLocaleString("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })} Uhr`;
  const who = [m.by, m.reason].filter(Boolean).join(": ");
  return `${PREFIX}${since}${who ? ` (${who})` : ""}, es startet nichts Neues`;
}

/** Für die Konsole */
export function maintenanceView(dataDir: string): { ready: boolean; text: string } | null {
  const m = maintenanceOf(dataDir);
  if (!m) return null;
  const s = maintenanceState(dataDir, m);
  const rest = s?.ready ? "Der Server ist frei für die Wartung." : s ? `Läuft noch zu Ende: ${s.running.join(", ")}.` : "Die Factory prüft gerade, was noch läuft.";
  return { ready: !!s?.ready, text: `${maintenanceText(m)}. ${rest}` };
}
