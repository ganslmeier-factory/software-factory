// Zuarbeiter: Platzwahl, Ausfall, Abholen. Docker ist hier nachgestellt.
// Ausführen: node --test runner/workers.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  LOST_MINUTES, HEARTBEAT_MINUTES, collectFinal, dropJob, findPlace, homeOf, hostsView, imageTransfers, resetWorkers, runOnWorker, setWorkerClock, syncWorkers, workerJobs, workersOf,
} from "./workers.ts";

const TAROX = { name: "TAROX", host: "ssh://factory@tarox", slots: 1, repos: ["a/b"] };
const ME = { uid: process.getuid!(), gid: process.getgid!() };

/** Nachgestellter Zuarbeiter: remote = was dort liegt, calls = alle Aufrufe ohne das vorangestellte timeout */
const remote = { up: true, containers: [] as any[], images: [] as string[], volumes: [] as string[], files: "", time: 0 };
const calls: string[][] = [];
(globalThis as any).Bun = {
  spawn(cmd: string[], opts: any) {
    const c = cmd[0] === "timeout" ? cmd.slice(4) : cmd;
    calls.push(c);
    const reply = (out: string, code = 0) => ({ stdout: new Blob([out]).stream(), stderr: new Blob([""]).stream(), kill() {}, exited: Promise.resolve(code) });
    if (c[0] === "bash") {
      // Abholen: Der Inhalt des Containers kommt aus einem echten tar
      if (c[2].includes("tar -xf - -C")) {
        const p = spawn("bash", ["-c", 'tar -C "$1" -cf - . | tar -xf - -C "$2"', "x", remote.files, c[5]]);
        return { stdout: new Blob([""]).stream(), stderr: new Blob([""]).stream(), kill() {}, exited: new Promise((r) => p.on("exit", r)) };
      }
      return reply("", remote.up ? 0 : 1);
    }
    if (c[1] !== "-H") return reply(c.includes("{{.Id}}") ? "sha256:0123456789abcdef\n" : "");
    if (!remote.up) return reply('{"ServerErrors":["Cannot connect"]}', 1);
    const a = c.slice(3);
    if (a[0] === "info") return reply(JSON.stringify({ ServerVersion: "29", SystemTime: new Date(Date.now() + remote.time).toISOString(), NCPU: 12, MemTotal: 32 * 1024 ** 3 }));
    if (a[0] === "ps") return reply(remote.containers.map((x) => x.Name.slice(1)).join("\n"));
    if (a[0] === "inspect") return reply(a.includes("--format") ? "img:1" : JSON.stringify(remote.containers));
    if (a[0] === "images") return reply(remote.images.join("\n"));
    if (a[0] === "rm") remote.containers = remote.containers.filter((x) => x.Name.slice(1) !== a[2]);
    if (a[0] === "volume" && a[1] === "ls") return reply(remote.volumes.join("\n"));
    if (a[0] === "volume" && a[1] === "rm") remote.volumes = remote.volumes.filter((v) => !a.includes(v));
    return reply("");
  },
};

let now = 0;
setWorkerClock(() => now);
function setup(workers: any[] = [TAROX]) {
  resetWorkers(); calls.length = 0; now = 0;
  Object.assign(remote, { up: true, containers: [], images: ["sf-job-base:0123456789ab"], volumes: [], files: "", time: 0 });
  return { dataDir: mkdtempSync(join(tmpdir(), "sf-w-")), image: "job:latest", maxParallel: 1, workers } as any;
}
const container = (running = true, exit = 0) => ({ Name: "/sf-a-b-7", Config: { Labels: { "sf.repo": "a/b", "sf.issue": "7", "sf.phase": "check" } },
  State: { Running: running, ExitCode: exit, StartedAt: "2027-01-01T10:00:00Z", FinishedAt: "2027-01-01T10:05:00Z" } });
const job = (o = {}) => ({ container: "sf-a-b-7", repo: "a/b", allowed: true, testAccess: false, continues: false, ...o });
const events: string[] = [];
const log = (e: string) => { events.push(e); };
const place = async (cfg: any, free: number, o = {}) => { const p = await findPlace(cfg, job(o), free, async () => "job:latest", log); return p && (p.worker?.name ?? "Master"); };
const start = (cfg: any, args: string[] = ["run", "-d"]) => runOnWorker(cfg, TAROX, { name: "sf-a-b-7", repo: "a/b", issue: 7, phase: "check", mode: "new", running: true, startedAt: "", finishedAt: "", exitCode: 0 },
  args, {}, "img:1", { keep: false, stale: ["status.json"] });

test("Config: Ungültige Zuarbeiter fallen mit Warnung weg, der Rest bleibt", () => {
  const r = workersOf({ workers: [TAROX, TAROX, { ...TAROX, name: "Master" }, { ...TAROX, name: "b", host: "-oProxyCommand=x" }, { ...TAROX, name: "c", slots: 99 }, { ...TAROX, name: "d", repos: undefined }, null] } as any);
  assert.deepEqual(r.workers.map((w) => w.name), ["TAROX"]);
  assert.equal(r.warnings.length, 6);
  assert.deepEqual(workersOf({} as any), { workers: [], warnings: [] });
});

test("Platz: zuerst der Master, bei vollen Plätzen der Zuarbeiter, sonst warten", async () => {
  const cfg = setup();
  assert.equal(await place(cfg, 0), null, "noch nie erreicht");
  await syncWorkers(cfg, log);
  assert.equal(await place(cfg, 1), "Master");
  assert.equal(await place(cfg, 0), "TAROX");
  await start(cfg);
  assert.equal(await place(cfg, 0, { container: "sf-a-b-8" }), null, "einziger Platz belegt");
});

test("Platz: nur freigegebene Repos, keine persönlichen Zugänge, Test-Zugänge nur mit Erlaubnis", async () => {
  const cfg = setup();
  await syncWorkers(cfg, log);
  assert.equal(await place(cfg, 0, { repo: "a/anderes" }), null);
  assert.equal(await place(cfg, 0, { allowed: false }), null);
  assert.equal(await place(cfg, 0, { testAccess: true }), null);
  cfg.workers = [{ ...TAROX, testAccess: ["a/b"] }];
  assert.equal(await place(cfg, 0, { testAccess: true }), "TAROX");
  cfg.workers = [{ ...TAROX, enabled: false }];
  assert.equal(await place(cfg, 0), null, "abgemeldet");
});

test("Platz: falsche Uhr sperrt, ein fehlendes Image wird erst übertragen", async () => {
  const cfg = setup();
  remote.time = 10 * 60_000;
  await syncWorkers(cfg, log);
  assert.equal(await place(cfg, 0), null);
  assert.match(hostsView(cfg, 0, "")[1].text, /Uhr geht \d+ Sekunden vor/);
  remote.time = 0; remote.images = [];
  await syncWorkers(cfg, log);
  assert.equal(await place(cfg, 0), null, "Übertragung läuft");
  await imageTransfers();
  assert.ok(calls.some((c) => c[2]?.includes("docker save")));
  assert.equal(await place(cfg, 0), "TAROX");
});

test("Platz: Wer weitermacht, bleibt auf seinem Rechner. Ist der aus, geht es woanders weiter", async () => {
  const cfg = setup();
  await syncWorkers(cfg, log);
  await start(cfg);
  remote.containers = [container()];
  await dropJob(cfg, workerJobs(cfg)[0]);
  assert.equal(homeOf(cfg, "sf-a-b-7"), "TAROX");
  assert.equal(await place(cfg, 1, { continues: true }), "TAROX", "auch bei freiem Master");
  assert.equal(await place(cfg, 1, { continues: true, avoid: "TAROX" }), "Master");
  assert.equal(await place(cfg, 0, { continues: true, container: "sf-a-b-9" }), null, "Ordner liegt beim Master");
  remote.up = false;
  await syncWorkers(cfg, log);
  assert.equal(await place(cfg, 1, { continues: true }), "Master");
});

test("Start: Ordner werden Volumes, der Job bekommt das Lebenszeichen, Werte stehen nicht auf der Kommandozeile", async () => {
  const cfg = setup(), dir = mkdtempSync(join(tmpdir(), "sf-d-"));
  await syncWorkers(cfg, log);
  await start(cfg, ["run", "-d", "--name", "sf-a-b-7", "-e", "GEHEIM", "-v", `${dir}:/work`, "-v", `${dir}:/run/gh:ro`, "-v", "sf-locks:/run/factory:ro"]);
  const run = calls.findLast((c) => c[3] === "run" && c.includes("-d"))!;
  assert.ok(run.includes("sf-a-b-7-work:/work") && run.includes("sf-a-b-7-run-gh:/run/gh:ro") && run.includes("sf-locks:/run/factory:ro"));
  assert.ok(!run.some((a) => a.includes(dir)), "kein Pfad des Masters");
  assert.ok(run.includes(`FACTORY_HEARTBEAT_MINUTES=${HEARTBEAT_MINUTES}`) && run.includes("--init"));
  assert.equal(run.at(-1), "img:1");
});

test("Ausfall: erst weg, nach der Frist verloren, bei der Rückkehr wird aufgeräumt", async () => {
  const cfg = setup();
  await syncWorkers(cfg, log);
  await start(cfg);
  remote.containers = [container()]; remote.volumes = ["sf-a-b-7-work", "sf-a-b-7-run-gh"];
  const [c] = await syncWorkers(cfg, log);
  assert.ok(c.running && !c.away && !c.lost && c.host === "TAROX");
  assert.ok(LOST_MINUTES > HEARTBEAT_MINUTES, "der alte Lauf muss sicher vorbei sein");
  remote.up = false; now = (LOST_MINUTES - 1) * 60_000;
  const [away] = await syncWorkers(cfg, log);
  assert.ok(away.running && away.away && !away.lost, "gilt weiter als laufend");
  assert.equal(hostsView(cfg, 0, "")[1].state, "away");
  now = (LOST_MINUTES + 1) * 60_000;
  const [lost] = await syncWorkers(cfg, log);
  assert.match(lost.lost!, /nicht erreichbar/);
  await dropJob(cfg, lost, false);
  remote.up = true;
  assert.deepEqual(await syncWorkers(cfg, log), []);
  assert.deepEqual(remote.containers, [], "der alte Container ist weg");
  assert.deepEqual(remote.volumes, [], "Zugänge und Arbeitsordner auch");
});

test("Ausfall: Nach einem Neustart des Runners beginnt die Frist neu, ein verschwundener Container gilt sofort als verloren", async () => {
  const cfg = setup();
  await syncWorkers(cfg, log);
  await start(cfg);
  resetWorkers(); now = 60 * 60_000; remote.up = false;
  assert.equal((await syncWorkers(cfg, log))[0].lost, undefined);
  remote.up = true; remote.containers = [];
  assert.match((await syncWorkers(cfg, log))[0].lost!, /nicht mehr vorhanden/);
});

test("Abholen: nur normale Dateien, keine Links, Fehlendes verschwindet auch hier", { skip: ME.uid !== 0 && "braucht root für chown" }, async () => {
  const cfg = setup(), dir = join(cfg.dataDir, "jobs", "a__b__7"), scen = join(cfg.dataDir, "scenarios", "a__b__7");
  mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "built.json"), "alt");
  await syncWorkers(cfg, log);
  await start(cfg);
  remote.files = mkdtempSync(join(tmpdir(), "sf-r-"));
  mkdirSync(join(remote.files, "work")); mkdirSync(join(remote.files, "scenarios"));
  writeFileSync(join(remote.files, "work/status.json"), '{"status":"approved"}');
  writeFileSync(join(remote.files, "scenarios/scenarios.md"), "Szenario");
  // Relative Links, damit jedes tar sie als Link auspackt
  symlinkSync("status.json", join(remote.files, "work/claude.jsonl"));
  symlinkSync("scenarios.md", join(remote.files, "scenarios/link.md"));
  await collectFinal(cfg, workerJobs(cfg)[0]);
  assert.equal(readFileSync(join(dir, "status.json"), "utf8"), '{"status":"approved"}');
  assert.ok(!existsSync(join(dir, "claude.jsonl")) && !existsSync(join(dir, "built.json")));
  assert.deepEqual(readdirSync(scen), ["scenarios.md"]);
  assert.deepEqual(readdirSync(join(cfg.dataDir, "transfer")), [], "nichts bleibt liegen");
});

test("Konsole: Zahlen je Rechner aus 7 Tagen, alte Zeilen ohne Rechner zählen zum Master", () => {
  const cfg = setup(), t = new Date().toISOString();
  const lines = [{ t, phase: "build", seconds: 3600 }, { t, phase: "check", seconds: 1800, host: "TAROX" }, { t, phase: "build", seconds: null, host: "TAROX", status: "host-lost" },
    { t, phase: "done" }, { t: "2020-01-01T00:00:00Z", phase: "build", seconds: 9999, host: "TAROX" }];
  const [m, w] = hostsView(cfg, 1, lines.map((l) => JSON.stringify(l)).join("\n"));
  assert.deepEqual([m.runs, m.hours, m.lost, m.used], [1, 1, 0, 1]);
  assert.deepEqual([w.runs, w.hours, w.lost, w.state], [2, 0.5, 1, "off"]);
});
