// Stromverbrauch der Rechner, auf denen die Factory läuft, aus einem Energiemesser im Heimnetz.
// Home Assistant meldet den Zählerstand an POST /api/energy (docs/energie.md). Die Factory fragt nichts ab
// und braucht deshalb weder einen Zugang zu Home Assistant noch eine Freigabe ins Heimnetz.

import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readJobFile } from "./main.ts";

/** Zählerstand in kWh zu einem Zeitpunkt in Millisekunden */
export type Reading = [t: number, kwh: number];
/** `label` nennt die Geräte hinter dem Messer. Es kommt mit der Meldung, damit es nicht im öffentlichen Repo steht. */
export type Energy = { label: string; readings: Reading[] };
/** `hours` ist die gemessene Zeit, damit ein angebrochener Abschnitt nicht wie ein sparsamer aussieht */
export type EnergyUse = { kwh: number; hours: number };

const HOUR = 3600_000;
const KEEP_DAYS = 100, KEEP = 10_000;
/** Mehr gibt ein Messer an der Steckdose nicht her, darüber ist es ein Messfehler */
const MAX_KW = 5;

const energyFile = (dataDir: string) => join(dataDir, "energy.json");

export function readEnergy(dataDir: string): Energy | null {
  try {
    const e = JSON.parse(readJobFile(energyFile(dataDir), 2_000_000) ?? "null");
    return Array.isArray(e?.readings) ? { label: String(e.label ?? ""), readings: e.readings } : null;
  } catch { return null; }
}

export function writeEnergy(dataDir: string, e: Energy) {
  const path = energyFile(dataDir), tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(e), { mode: 0o600 });
  renameSync(tmp, path);
}

/** Trägt eine Meldung `{"kwh": 12.3, "label": "…"}` ein. Die Zeit setzt die Factory selbst. */
export function applyReading(old: Energy | null, report: any, now = Date.now()): { energy?: Energy; error?: string } {
  const kwh = report?.kwh, label = report?.label ?? old?.label ?? "";
  if (typeof kwh !== "number" || !Number.isFinite(kwh) || kwh < 0) return { error: "kwh: Zählerstand als Zahl ab 0" };
  if (typeof label !== "string") return { error: "label: Text erwartet" };
  const kept = (old?.readings ?? []).filter(([t]) => t < now && t >= now - KEEP_DAYS * 24 * HOUR);
  return { energy: { label: label.replace(/[\s\x00-\x1f\x7f]+/g, " ").trim().slice(0, 120), readings: [...kept, [now, kwh] as Reading].slice(-KEEP) } };
}

/**
 * Verbrauch je Tag aus dem fortlaufenden Zähler. Lücken zwischen zwei Meldungen werden gleichmäßig verteilt, der Zähler lief ja weiter.
 * Sinkt der Stand deutlich, wurde der Zähler zurückgesetzt und zählt ab null. Kleine Rückschritte sind Rundung, unmögliche Sprünge Messfehler.
 */
export function energyByDay(readings: Reading[], dayOf: (t: number) => string): Map<string, EnergyUse> {
  const days = new Map<string, EnergyUse>();
  for (let i = 1; i < readings.length; i++) {
    const [t0, v0] = readings[i - 1], [t1, v1] = readings[i];
    const delta = v1 >= v0 ? v1 - v0 : v1 < v0 * 0.9 ? v1 : 0, hours = (t1 - t0) / HOUR;
    if (!(hours > 0) || delta / Math.max(hours, 0.25) > MAX_KW) continue;
    // Mitternacht fällt in Berlin immer auf eine volle Stunde UTC
    for (let a = t0; a < t1;) {
      const b = Math.min(t1, (Math.floor(a / HOUR) + 1) * HOUR), day = dayOf(a), part = (b - a) / HOUR;
      const d = days.get(day) ?? { kwh: 0, hours: 0 };
      d.kwh += (delta * part) / hours; d.hours += part;
      days.set(day, d);
      a = b;
    }
  }
  return days;
}
