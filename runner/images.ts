// Software Factory – removes superseded project images and stale build cache from the factory server.
// Each update of the factory gives the shared job image a new id, and with it every project image (imageFor in main.ts) a new tag.
// A tag built on an earlier job image is never asked for again, yet nothing else removes it.
// Only names made by imageFor are touched, never with force: Docker keeps whatever a container still uses, even a stopped one.

import type { Log } from "./workers.ts";

type Docker = (args: string[], env?: Record<string, string>, timeoutMs?: number) => Promise<string>;

/** Image name of a project without its tag */
export const projectImage = (repo: string) => `sf-job-${repo.replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase()}`;
/** Id of the shared job image as it appears in project tags */
export const baseId = (id: string) => id.trim().replace("sha256:", "").slice(0, 12);

const TAG = /^(sf-job-[a-z0-9-]+):[0-9a-f]{12}-([0-9a-f]{12})$/;
const EVERY_MS = 6 * 3600_000, LIMIT_MS = 30 * 60_000;
/** Docker spares cache that existing images share, so this only bounds what is left of removed ones. Two days let a failed build retry cheaply. */
const CACHE_AGE = "48h";

/**
 * Which tags can go? `tags` is ordered newest first.
 * Kept: everything on the current job image, everything a container uses, and, until a project has an image on the current job image,
 * its newest earlier one. That one holds the layers in the build cache that make the next build fast.
 */
export function staleImages(tags: string[], base: string, repos: string[], used: string[]): string[] {
  const active = new Set(repos.map(projectImage)), covered = new Set<string>(), inUse = new Set(used);
  const own = tags.map((tag) => ({ tag, m: tag.match(TAG) })).filter((t) => t.m).map((t) => ({ tag: t.tag, name: t.m![1], current: t.m![2] === base }));
  for (const t of own) if (t.current) covered.add(t.name);
  return own.filter((t) => {
    if (inUse.has(t.tag)) return false;
    if (!active.has(t.name)) return true;
    if (t.current) return false;
    if (covered.has(t.name)) return true;
    covered.add(t.name);
    return false;
  }).map((t) => t.tag);
}

/** CreatedAt of docker image ls, e.g. "2027-01-01 07:00:00 +0100 CET" */
const createdAt = (s: string) => Date.parse(s.replace(/^(\S+) (\S+) ([+-]\d\d)(\d\d).*$/, "$1T$2$3:$4")) || 0;

let last = -Infinity, running: Promise<void> | undefined;
/** Is a cleanup under way? The maintenance stop waits for it. */
export const cleaningImages = () => !!running;

/**
 * Starts a cleanup in the background, at most every six hours and after each start of the runner. With many images it takes minutes, jobs go on meanwhile:
 * A job only ever asks for a tag on the current job image, and those are never removed for an active project.
 */
export function cleanImages(docker: Docker, image: string, repos: string[], log: Log, now = Date.now()): Promise<void> | undefined {
  if (running || now - last < EVERY_MS) return running;
  last = now;
  return running = clean(docker, image, repos, log)
    .catch((e) => log("images:error", { error: String(e).slice(0, 300) }))
    .finally(() => { running = undefined; });
}

async function clean(docker: Docker, image: string, repos: string[], log: Log) {
  const lines = async (args: string[]) => (await docker(args, undefined, LIMIT_MS)).split("\n").map((l) => l.trim()).filter(Boolean);
  const tags = (await lines(["image", "ls", "--filter", "reference=sf-job-*", "--format", "{{.Repository}}:{{.Tag}}|{{.CreatedAt}}"]))
    .map((l) => l.split("|")).map(([tag, at]) => ({ tag, at: createdAt(at ?? "") })).sort((a, b) => b.at - a.at).map((t) => t.tag);
  // After the list: If an update replaces the job image meanwhile, no image built on the new one can be taken for an old one
  const base = baseId(await docker(["image", "inspect", image, "--format", "{{.Id}}"], undefined, LIMIT_MS));
  if (!/^[0-9a-f]{12}$/.test(base)) return;
  const removed: string[] = [];
  for (const tag of staleImages(tags, base, repos, await lines(["ps", "-a", "--format", "{{.Image}}"]))) {
    await docker(["rmi", tag], undefined, LIMIT_MS).then(() => removed.push(tag), (e) => log("images:kept", { tag, error: String(e).slice(0, 200) }));
  }
  // Earlier job images without a name that a container still used during the last update
  await docker(["image", "prune", "-f", "--filter", "label=sf.image=job"], undefined, LIMIT_MS);
  // Removing an image frees little on its own, its layers stay in the build cache
  const cache = (await docker(["builder", "prune", "-f", "--filter", `until=${CACHE_AGE}`], undefined, 2 * LIMIT_MS)).match(/Total(?: reclaimed space)?:\s*(\S+)/)?.[1] ?? "";
  if (removed.length || (cache && cache !== "0B")) log("images:cleaned", { removed, cache });
}
