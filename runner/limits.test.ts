// Tests für Pausen im Dauerbetrieb. Ausführen: node --test runner/limits.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROLLOUT_FRESH_MS, claudeLimit, limitFor, nextRollout, readLimits, rolloutPending, writeLimit } from "./limits.ts";

const now = Date.UTC(2026, 11, 27, 12);
const ev = (info: object) => JSON.stringify({ type: "rate_limit_event", rate_limit_info: info });
const sec = (h: number) => now / 1000 + h * 3600;
const hours = (r: ReturnType<typeof claudeLimit>) => r && (Date.parse(r.limit.until) - now) / 3600_000;

test("Kontingent: letzte Meldung zählt, Pause bis zum Zurücksetzen, höchstens sechs Stunden", () => {
  assert.equal(hours(claudeLimit(ev({ status: "rejected", resetsAt: sec(2), rateLimitType: "five_hour" }), "", now)), 2);
  assert.equal(hours(claudeLimit(ev({ status: "rejected", resetsAt: sec(90), rateLimitType: "seven_day" }), "", now)), 6);
  assert.equal(claudeLimit([ev({ status: "rejected", resetsAt: sec(2) }), ev({ status: "allowed" })].join("\n"), "", now), null, "Lauf ging danach weiter");
  assert.equal(claudeLimit(ev({ status: "rejected", resetsAt: sec(2), isUsingOverage: true }), "", now), null, "Zusatzguthaben");
  assert.equal(claudeLimit(ev({ status: "rejected", resetsAt: sec(-1) }), "", now), null, "schon zurückgesetzt");
  assert.equal(claudeLimit("kaputt\n", "Tests rot", now), null);
});

test("Kontingent: ohne Meldung zählt der Text, dann eine Stunde Pause", () => {
  for (const t of ["You've hit your session limit · resets 3pm", "You've hit your weekly limit", "Claude usage limit reached", "Credit balance is too low"]) assert.equal(hours(claudeLimit("", t, now)), 1, t);
  assert.equal(claudeLimit("", "You've hit your Opus limit", now)?.key, "opus");
});

test("Kontingent: Wochenlimit für Opus hält nur Opus an", () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-lim-"));
  const hit = claudeLimit(ev({ status: "rejected", resetsAt: sec(3), rateLimitType: "seven_day_opus" }), "", now)!;
  writeLimit(dir, hit.key, hit.limit);
  const l = readLimits(dir);
  assert.ok(limitFor(l, "claude-opus-5-6", now));
  assert.equal(limitFor(l, "claude-sonnet-5-6", now), undefined);
  assert.equal(limitFor(l, "opus", now + 4 * 3600_000), undefined, "abgelaufen");
  writeLimit(dir, "all", hit.limit);
  assert.ok(limitFor(readLimits(dir), "claude-sonnet-5-6", now));
});

test("Rollout: nur eine frische Datei hält Neues an", () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-ro-")), f = join(dir, "rollout-pending");
  assert.equal(rolloutPending(dir), false);
  writeFileSync(f, "");
  assert.equal(rolloutPending(dir), true);
  const old = new Date(Date.now() - ROLLOUT_FRESH_MS - 1000);
  utimesSync(f, old, old);
  assert.equal(rolloutPending(dir), false);
});

test("Rollout: Konsole nennt die nächste Einspielzeit in deutscher Zeit", () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-rn-")), now = Date.parse("2026-12-29T16:00:00Z");
  assert.equal(nextRollout(dir, now), "");
  writeFileSync(join(dir, "rollout-next.json"), JSON.stringify({ next: "2026-12-30T06:00:00Z", count: 2 }));
  assert.match(nextRollout(dir, now), /morgen ab 07:00 Uhr/);
  assert.match(nextRollout(dir, Date.parse("2026-12-29T23:30:00Z")), /heute ab 07:00 Uhr/);
  assert.equal(nextRollout(dir, Date.parse("2026-12-30T06:01:00Z")), "", "vorbei: dann gilt rollout-pending");
  writeFileSync(join(dir, "rollout-next.json"), "{");
  assert.equal(nextRollout(dir, now), "");
});
