// Tests für die Automatik. Ausführen: node --test runner/automation.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { AUTO_DEFAULTS, autoFor, automationOf, budgetLeft, mergeAllowed, usageSince } from "./automation.ts";

const at = (h: number, m = 0) => new Date(2026, 11, 14, h, m); // Ortszeit

test("Automatik: ohne Block in der Config bleibt alles bei Freigabe", () => {
  const a = automationOf({});
  assert.deepEqual(a, { ...AUTO_DEFAULTS, roles: {} });
  for (const r of ["check", "design", "build", "accept"] as const) assert.equal(autoFor(a, r), false);
});

test("Automatik: Modus auto gilt für alle Rollen, individual nur für gesetzte", () => {
  assert.equal(autoFor(automationOf({ automation: { mode: "auto" } }), "design"), true);
  const ind = automationOf({ automation: { mode: "individual", roles: { check: "auto", design: "approve" } } });
  assert.equal(autoFor(ind, "check"), true);
  assert.equal(autoFor(ind, "design"), false);
  assert.equal(autoFor(ind, "build"), false);
  assert.equal(autoFor(automationOf({ automation: { mode: "auto", paused: true } }), "check"), false, "Not-Aus");
});

test("Automerge: nur wenn Betrieb und Job auf Auto stehen, der Modus Automatik reicht nicht", () => {
  const on = automationOf({ automation: { merge: "auto" } });
  assert.equal(mergeAllowed(automationOf({ automation: { mode: "auto" } }), true), false, "Modus schaltet nicht mit ein");
  assert.equal(mergeAllowed(automationOf({ automation: { merge: "approve" } }), true), false, "Betrieb hat Vorrang");
  assert.equal(mergeAllowed(on, false), false, "Job auf Review");
  assert.equal(mergeAllowed(on, true), true);
  assert.equal(mergeAllowed({ ...on, paused: true }, true), false, "Not-Aus");
});

test("Bremsen: Specs zählen nicht, Abbrüche wegen Kontingent nur mit Kosten", () => {
  const lines = [
    { t: new Date(2026, 11, 13, 23).toISOString(), auto: true, costUsd: 5 },  // gestern
    { t: at(22, 30).toISOString(), auto: true, costUsd: 2.5 },
    { t: at(23).toISOString(), auto: false, costUsd: 9 },
    { t: at(23, 30).toISOString(), auto: true, costUsd: null },
    { t: at(23, 40).toISOString(), auto: true, costUsd: 1, status: "limit" },
  ].map((l) => JSON.stringify(l)).join("\n") + "\nkaputt\n";
  assert.deepEqual(usageSince(lines, at(22)), { runs: 2, costUsd: 3.5 });
  const a = automationOf({ automation: { maxRunsPerDay: 3, maxCostPerDay: 10 } });
  assert.deepEqual([automationOf({}).maxRunsPerDay, automationOf({ automation: { maxRunsPerNight: 200 } as any }).maxRunsPerDay], [80, 80]);
  assert.equal(budgetLeft(a, { runs: 2, costUsd: 2.5 }, 0).ok, true);
  assert.equal(budgetLeft(a, { runs: 2, costUsd: 2.5 }, 1).ok, false, "laufende zählen mit");
  assert.match(budgetLeft(a, { runs: 0, costUsd: 10 }, 0).reason!, /Kostenbremse/);
});
