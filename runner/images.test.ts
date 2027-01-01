import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanImages, cleaningImages, projectImage, staleImages } from "./images.ts";

const NEW = "b".repeat(12), OLD = "a".repeat(12), OLDER = "9".repeat(12);
const tag = (base: string, hash = "1", repo = "o/r") => `${projectImage(repo)}:${hash.repeat(12)}-${base}`;

test("Images: superseded ones go as soon as the project has one on the current job image", () => {
  assert.deepEqual(staleImages([tag(NEW), tag(NEW, "2"), tag(OLD), tag(OLDER)], NEW, ["o/r"], []), [tag(OLD), tag(OLDER)]);
  assert.deepEqual(staleImages([tag(OLD), tag(NEW)], NEW, ["o/r"], []), [tag(OLD)], "a fully cached build may look older");
});

test("Images: without a current one the newest stays, its layers speed up the next build", () => {
  assert.deepEqual(staleImages([tag(OLD), tag(OLDER), tag(OLDER, "3", "o/other")], NEW, ["o/r", "o/other"], []), [tag(OLDER)]);
});

test("Images: what a container uses stays, removed projects go, foreign names are never touched", () => {
  assert.deepEqual(staleImages([tag(NEW), tag(OLD)], NEW, ["o/r"], [tag(OLD)]), []);
  assert.deepEqual(staleImages([tag(NEW), tag(OLD)], NEW, [], [tag(OLD)]), [tag(NEW)], "also after a repo was renamed");
  const foreign = ["sf-job-base:aaaaaaaaaaaa", "sf-job-o-r:latest", "praxis-pbx:1", `other/sf-job-o-r:${"1".repeat(12)}-${OLD}`, "sf-job-o-r:<none>"];
  assert.deepEqual(staleImages(foreign, NEW, [], []), []);
});

test("Images: cleaning never forces, runs every six hours and survives a refused removal", async () => {
  let list = `${tag(OLDER)}|2026-12-30 07:00:00 +0100 CET\n${tag(OLD)}|2026-12-31 07:00:00 +0100 CET\n${tag(NEW)}|2027-01-01 07:00:00 +0100 CET\n`;
  const calls: string[] = [], logs: [string, any][] = [];
  const docker = async (args: string[]) => {
    const a = args.join(" ");
    calls.push(a);
    if (a.startsWith("image inspect job ")) return `sha256:${NEW}ffff\n`;
    if (a.startsWith("image ls")) return list;
    if (a === `rmi ${tag(OLDER)}`) throw new Error("conflict");
    if (a.startsWith("builder prune")) return "ID\nTotal:\t734.2MB\n";
    return "";
  };
  const log = (event: string, data?: any) => { logs.push([event, data]); };
  const first = cleanImages(docker, "job", ["o/r"], log, 0);
  assert.ok(cleaningImages());
  assert.equal(cleanImages(docker, "job", ["o/r"], log, 1e9), first, "never two at once");
  await first;
  assert.ok(!cleaningImages());
  assert.deepEqual(calls.filter((c) => c.startsWith("rmi")).sort(), [`rmi ${tag(OLDER)}`, `rmi ${tag(OLD)}`].sort());
  assert.ok(!calls.some((c) => /^(rmi|image rm).* (-f|--force)/.test(c)));
  assert.ok(calls.includes("builder prune -f --filter until=48h"), "without --all, so cache of existing images stays");
  assert.deepEqual(logs.at(-1), ["images:cleaned", { removed: [tag(OLD)], cache: "734.2MB" }]);
  const n = calls.length;
  await cleanImages(docker, "job", ["o/r"], log, 6 * 3600_000 - 1);
  assert.equal(calls.length, n);
  await cleanImages(docker, "job", ["o/r"], log, 6 * 3600_000);
  assert.ok(calls.length > n);
  // No image on the current job image yet: the newest by date stays, whatever the order of the list
  calls.length = 0;
  list = `${tag(OLDER)}|2026-12-30 07:00:00 +0100 CET\n${tag(OLD)}|2026-12-31 07:00:00 +0100 CET\n`;
  await cleanImages(docker, "job", ["o/r"], log, 12 * 3600_000);
  assert.deepEqual(calls.filter((c) => c.startsWith("rmi")), [`rmi ${tag(OLDER)}`]);
});
