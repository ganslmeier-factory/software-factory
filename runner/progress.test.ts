import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SECONDS, estimateProgress, jobTasks, parseTasks, phaseDurations, tasksPathFromStream } from "./progress.ts";

const line = (phase: string, seconds: number, status = "accepting") => JSON.stringify({ t: "2026-12-01T00:00:00Z", phase, seconds, status });
const history = (n: number) => Array.from({ length: n }, () => [line("check", 300, "approved"), line("design", 600, "designed"), line("build", 1800), line("accept", 300, "review")]).flat().join("\n");

test("Fortschritt: Median je Phase, fehlgeschlagene Läufe zählen nicht", () => {
  const s = phaseDurations([line("build", 600), line("build", 1200), line("build", 9999, "failed"), line("build", 1800), "kaputt"].join("\n"));
  assert.deepEqual(s.build, { seconds: 1200, samples: 3 });
  assert.deepEqual(s.check, { seconds: DEFAULT_SECONDS.check, samples: 0 });
});

test("Fortschritt: tasks.md wird gelesen, (Mensch) zählt nicht mit", () => {
  const t = parseTasks("# Plan\n- [x] 1. Route anlegen\n  - [x] 1.1 Test\n- [ ] 2. ACL _Anforderungen: 4.5_\n- [ ] 3. Konto anlegen (Mensch)\ntext");
  assert.equal(t.length, 4);
  assert.deepEqual(t[1], { text: "1.1 Test", done: true, human: false, level: 1 });
  assert.equal(t[2].text, "2. ACL");
  assert.equal(t[3].human, true);
});

test("Fortschritt: Umsetzung mit Aufgaben ergibt Prozent und Restzeit aus dem Tempo", () => {
  const stats = phaseDurations(history(6));
  const tasks = parseTasks("- [x] a\n- [x] b\n- [x] c\n- [ ] d\n- [ ] e\n- [ ] f\n- [ ] g\n- [ ] h (Mensch)");
  const p = estimateProgress({ phase: "build", elapsedSeconds: 900, stats, tasks, tasksFile: ".kiro/specs/x/tasks.md" });
  assert.equal(p.basis, "tasks");
  // Gewichte 300/600/1800/300 von 3000: vorher 30 %, Umsetzung 60 % * 3/7
  assert.equal(p.percent, Math.round(30 + 60 * 3 / 7));
  // 900 s für 3 Aufgaben -> 4 offene = 1200 s, plus Abnahme 300 s
  assert.equal(p.remainingMinutes, 25);
  assert.equal(p.tasks?.current, "d");
  assert.deepEqual(p.phases.map((x) => x.fill), [1, 1, 0.43, 0]);
});

test("Fortschritt: ohne Aufgaben zählt die Zeit, gedeckelt und mit Hinweis bei Überlänge", () => {
  const stats = phaseDurations(history(6));
  const a = estimateProgress({ phase: "check", elapsedSeconds: 150, stats });
  assert.equal(a.basis, "time");
  assert.equal(a.phases[0].fill, 0.5);
  assert.equal(a.remainingMinutes, Math.round((150 + 600 + 1800 + 300) / 60));
  const b = estimateProgress({ phase: "check", elapsedSeconds: 1200, stats });
  assert.equal(b.phases[0].fill, 0.9);
  assert.equal(b.overdue, true);
  assert.equal(b.remainingMinutes, null);
});

test("Fortschritt: ohne Historie keine Minuten, ohne Design-Phase drei Abschnitte", () => {
  const p = estimateProgress({ phase: "accept", elapsedSeconds: 60, stats: phaseDurations(""), designPhase: false });
  assert.equal(p.remainingMinutes, null);
  assert.deepEqual(p.phases.map((x) => x.key), ["check", "build", "accept"]);
  assert.ok(p.percent > 80 && p.percent < 100);
});

test("Fortschritt: nach Rückgabe aus der Abnahme zählt die Zeit, nicht die fertige tasks.md", () => {
  const p = estimateProgress({ phase: "build", mode: "rework", elapsedSeconds: 60, stats: phaseDurations(""), tasks: parseTasks("- [x] a\n- [x] b") });
  assert.equal(p.basis, "time");
  assert.equal(p.tasks?.done, 2);
});

test("Fortschritt: tasks.md aus dem Verlauf des Agents, nur innerhalb des Repos", () => {
  const stream = [
    JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Read", input: { file_path: "/work/repo/.kiro/specs/alt/tasks.md" } }] } }),
    JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Edit", input: { file_path: "/work/repo/.kiro/specs/webui/tasks.md" } }] } }),
  ].join("\n");
  assert.equal(tasksPathFromStream(stream), ".kiro/specs/webui/tasks.md");
  assert.equal(tasksPathFromStream(stream.replaceAll(".kiro", ".DTG-Factory")), ".DTG-Factory/specs/webui/tasks.md");
  assert.equal(tasksPathFromStream(""), null);

  const dir = mkdtempSync(join(tmpdir(), "sf-prog-"));
  mkdirSync(join(dir, "repo/.kiro/specs/webui"), { recursive: true });
  writeFileSync(join(dir, "repo/.kiro/specs/webui/tasks.md"), "- [x] a\n- [ ] b");
  assert.deepEqual(jobTasks(dir, 7, stream)?.tasks.map((t) => t.done), [true, false]);
  // Ohne Hinweis im Verlauf: die einzige tasks.md mit offenen Aufgaben
  assert.equal(jobTasks(dir, 7, "")?.file, ".kiro/specs/webui/tasks.md");
  // Symlink aus dem Repo heraus wird nicht gelesen
  const outside = mkdtempSync(join(tmpdir(), "sf-out-"));
  writeFileSync(join(outside, "tasks.md"), "- [ ] geheim");
  symlinkSync(outside, join(dir, "repo/.kiro/specs/evil"));
  assert.equal(jobTasks(dir, 7, stream.replace(/webui/g, "evil")), null);
});

test("Fortschritt: tasks.md im neuen Ordner .DTG-Factory, auch bei Bugs ohne Hinweis im Verlauf", () => {
  for (const root of [".DTG-Factory", ".kiro"]) {
    const dir = mkdtempSync(join(tmpdir(), "sf-prog-"));
    for (const s of ["bug-7", "andere"]) {
      mkdirSync(join(dir, `repo/${root}/specs/${s}`), { recursive: true });
      writeFileSync(join(dir, `repo/${root}/specs/${s}/tasks.md`), "- [ ] a");
    }
    assert.equal(jobTasks(dir, 7, "")?.file, `${root}/specs/bug-7/tasks.md`);
    assert.equal(jobTasks(dir, 8, ""), null, "mehrere offene Listen: nicht raten");
  }
});
