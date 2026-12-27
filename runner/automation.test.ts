// Tests für Automatik und Nachtbetrieb. Ausführen: node --test runner/automation.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { AUTO_DEFAULTS, autoFor, automationOf, budgetLeft, inScope, mergeAllowed, nightUsage, nightWindow, onNightList } from "./automation.ts";

const night = { labels: [{ name: "factory" }, { name: "Auto" }] };
const plain = { labels: [{ name: "factory" }] };
const at = (h: number, m = 0) => new Date(2026, 11, 14, h, m); // Ortszeit

test("Automatik: ohne Block in der Config bleibt alles bei Freigabe", () => {
  const a = automationOf({});
  assert.deepEqual(a, { ...AUTO_DEFAULTS, roles: {} });
  for (const r of ["check", "design", "build", "accept"] as const) assert.equal(autoFor(a, r, night, true), false);
});

test("Automatik: Modus auto gilt für alle Rollen, individual nur für gesetzte", () => {
  assert.equal(autoFor(automationOf({ automation: { mode: "auto" } }), "design", night, true), true);
  const ind = automationOf({ automation: { mode: "individual", roles: { check: "auto", design: "approve" } } });
  assert.equal(autoFor(ind, "check", night, true), true);
  assert.equal(autoFor(ind, "design", night, true), false);
  assert.equal(autoFor(ind, "build", night, true), false);
});

test("Automerge: nur wenn Betrieb und Job auf Auto stehen, der Modus Automatik reicht nicht", () => {
  const on = automationOf({ automation: { merge: "auto" } });
  assert.equal(mergeAllowed(automationOf({ automation: { mode: "auto" } }), night, true, true), false, "Modus schaltet nicht mit ein");
  assert.equal(mergeAllowed(automationOf({ automation: { merge: "approve" } }), night, true, true), false, "Betrieb hat Vorrang");
  assert.equal(mergeAllowed(on, night, true, false), false, "Job auf Review");
  assert.equal(mergeAllowed(on, night, true, true), true);
  assert.equal(mergeAllowed(on, night, false, true), false, "außerhalb des Fensters");
  assert.equal(mergeAllowed({ ...on, scope: "all" }, plain, true, true), false, "nicht auf der Nachtliste");
  assert.equal(mergeAllowed({ ...on, paused: true }, night, true, true), false, "Not-Aus");
});

test("Automatik: Bereich, Fenster und Not-Aus", () => {
  const a = automationOf({ automation: { mode: "auto" } });
  assert.equal(onNightList(night), true);
  assert.equal(autoFor(a, "check", plain, true), false, "ohne Label auto nicht im Bereich");
  assert.equal(autoFor(a, "check", night, false), false, "außerhalb des Fensters");
  assert.equal(inScope(automationOf({ automation: { mode: "auto", scope: "all" } }), plain, true), true);
  assert.equal(autoFor(automationOf({ automation: { mode: "auto", paused: true } }), "check", night, true), false);
});

test("Nachtfenster über Mitternacht", () => {
  const w = { from: "22:00", to: "06:00" };
  assert.equal(nightWindow(at(23, 30), w).inside, true);
  assert.equal(nightWindow(at(5, 59), w).inside, true);
  assert.equal(nightWindow(at(6, 0), w).inside, false);
  assert.equal(nightWindow(at(14), w).inside, false);
  assert.equal(nightWindow(at(23, 30), w).start.getTime(), at(22).getTime());
  assert.equal(nightWindow(at(3), w).start.getTime(), new Date(2026, 11, 13, 22, 0).getTime(), "Beginn war gestern");
  assert.equal(nightWindow(at(14), w).start.getTime(), new Date(2026, 11, 13, 22, 0).getTime(), "tagsüber: letzte Nacht");
});

test("Nachtfenster am Tag und ohne Fenster", () => {
  const w = { from: "09:00", to: "17:00" };
  assert.equal(nightWindow(at(12), w).inside, true);
  assert.equal(nightWindow(at(18), w).inside, false);
  const always = nightWindow(at(12), null);
  assert.equal(always.inside, true);
  assert.equal(always.start.getTime(), at(12).getTime() - 86400_000);
});

test("Bremsen zählen nur Automatik-Läufe, Abbrüche wegen Kontingent nur mit Kosten", () => {
  const lines = [
    { t: new Date(2026, 11, 13, 23).toISOString(), auto: true, costUsd: 5 },  // gestern
    { t: at(22, 30).toISOString(), auto: true, costUsd: 2.5 },
    { t: at(23).toISOString(), auto: false, costUsd: 9 },
    { t: at(23, 30).toISOString(), auto: true, costUsd: null },
    { t: at(23, 40).toISOString(), auto: true, costUsd: 1, status: "limit" },
  ].map((l) => JSON.stringify(l)).join("\n") + "\nkaputt\n";
  assert.deepEqual(nightUsage(lines, at(22)), { runs: 2, costUsd: 3.5 });
  const a = automationOf({ automation: { maxRunsPerDay: 3, maxCostPerDay: 10 } });
  assert.deepEqual([automationOf({}).maxRunsPerDay, automationOf({ automation: { maxRunsPerNight: 200 } as any }).maxRunsPerDay], [80, 80]);
  assert.equal(budgetLeft(a, { runs: 2, costUsd: 2.5 }, 0).ok, true);
  assert.equal(budgetLeft(a, { runs: 2, costUsd: 2.5 }, 1).ok, false, "laufende zählen mit");
  assert.match(budgetLeft(a, { runs: 0, costUsd: 10 }, 0).reason!, /Kostenbremse/);
});
