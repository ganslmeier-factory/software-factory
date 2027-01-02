import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyReading, energyByDay, readEnergy, type Reading } from "./energy.ts";
import { history } from "./history.ts";
import { handler } from "./console.ts";

const at = (t: string) => Date.parse(t);
const utcDay = (t: number) => new Date(t).toISOString().slice(0, 10);
const use = (readings: Reading[]) => Object.fromEntries([...energyByDay(readings, utcDay)].map(([d, e]) => [d, [Math.round(e.kwh * 100) / 100, Math.round(e.hours * 100) / 100]]));

test("Strom: Unterschied der Zählerstände, über Mitternacht anteilig", () => {
  assert.deepEqual(use([[at("2026-12-28T20:30:00Z"), 100], [at("2026-12-29T01:30:00Z"), 101]]), { "2026-12-28": [0.7, 3.5], "2026-12-29": [0.3, 1.5] });
  assert.deepEqual(use([[at("2026-12-28T20:30:00Z"), 100]]), {});
});

test("Strom: Zurücksetzen zählt ab null, Rundung und Messfehler zählen nicht", () => {
  const t = (h: number) => at("2026-12-28T00:00:00Z") + h * 3600_000;
  assert.deepEqual(use([[t(0), 50], [t(1), 0.2], [t(2), 0.3]]), { "2026-12-28": [0.3, 2] });
  assert.deepEqual(use([[t(0), 50], [t(1), 49.99], [t(2), 50.09]]), { "2026-12-28": [0.1, 2] });
  // Kurz null gemeldet, danach wieder der alte Stand
  assert.deepEqual(use([[t(0), 500], [t(1), 0], [t(2), 500], [t(3), 500.1]]), { "2026-12-28": [0.1, 2] });
});

test("Strom: Verlauf nach Berliner Tagen und Wochen, ohne Messung null", () => {
  const metrics = JSON.stringify({ t: "2026-12-26T10:00:00Z", repo: "o/r", issue: 1, phase: "check", status: "approved" });
  const readings: Reading[] = [[at("2026-12-27T22:00:00Z"), 10], [at("2026-12-28T00:00:00Z"), 10.2]]; // Mitternacht in Berlin = 23:00 UTC
  const h = history(metrics, at("2026-12-28T12:00:00Z"), { energy: { label: "A und B", readings } });
  assert.deepEqual(h.days.map((d) => d.energy), [null, { kwh: 0.1, hours: 1 }, { kwh: 0.1, hours: 1 }]);
  assert.deepEqual(h.weeks.map((w) => w.energy?.kwh), [0.1, 0.1]);
  assert.deepEqual(h.energy, { label: "A und B", lastAt: "2026-12-28T00:00:00.000Z" });
  assert.equal(history(metrics, at("2026-12-28T12:00:00Z")).energy, null);
});

test("Strom: Meldung prüft Werte, behält das Label und verwirft Altes", () => {
  for (const r of [null, {}, { kwh: "5" }, { kwh: -1 }, { kwh: NaN }, { kwh: 5, label: 7 }]) assert.ok(applyReading(null, r).error, JSON.stringify(r));
  const now = at("2026-12-28T12:00:00Z"), old = { label: "A", readings: [[now - 101 * 86400_000, 1], [now - 1000, 2]] as Reading[] };
  assert.deepEqual(applyReading(old, { kwh: 3 }, now).energy, { label: "A", readings: [[now - 1000, 2], [now, 3]] });
});

test("Strom: Meldung nur mit dem Token zum Melden", async () => {
  const dir = mkdtempSync(join(tmpdir(), "energy-")), path = join(dir, "config.json");
  writeFileSync(path, JSON.stringify({ repos: [], dataDir: dir, console: { password: "pw", statusToken: "lesen", activityToken: "melden" } }));
  const send = (token: string, body: string) => handler(path)(new Request("http://x/api/energy", { method: "POST", headers: { authorization: `Bearer ${token}` }, body }));
  assert.equal((await send("lesen", '{"kwh": 1}')).status, 401);
  assert.equal((await send("melden", '{"kwh": unavailable}')).status, 400);
  assert.equal((await send("melden", '{"kwh": "1"}')).status, 400);
  assert.equal(readEnergy(dir), null);
  assert.equal((await send("melden", '{"kwh": 1.5, "label": "A"}')).status, 200);
  assert.deepEqual([readEnergy(dir)!.label, readEnergy(dir)!.readings[0][1]], ["A", 1.5]);
});
