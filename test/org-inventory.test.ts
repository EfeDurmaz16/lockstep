// The inventory orchestrator on real sockets: a GitHub API recording server, a smart-HTTP git server for the
// repositories, a raw server that answers 429 (files come from the partial clones) and a registry server. Each case
// is about how a run ends: one repository that cannot be read, and what a recorded run replays.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runOrg } from "../src/commands/org.js";
import { buildInventory } from "../src/org/inventory.js";
import { memoryFactStore } from "../src/org/store.js";
import { createRuntimeContext, type RuntimeContext } from "../src/runtime/index.js";
import type { RecordingServer, Script } from "../src/wirekit/index.js";
import { registryEndpoints, serve } from "./fixtures/org/scripts.js";
import { makeBareRepo, startGitHttpServer, type GitHttpServer } from "./helpers/runtime-git-http.js";

const NOW = new Date("2026-11-18T12:00:00Z");
const GIT_ENV = { PATH: process.env.PATH };
const root = mkdtempSync(join(tmpdir(), "lockstep-org-inventory-"));
let git: GitHttpServer;
let api: RecordingServer;
let raw: RecordingServer;
let registry: RecordingServer;

function listing(name: string, pushedAt: string, defaultBranch = "main"): Record<string, unknown> {
  return { name, owner: { login: "acme" }, description: "Official Acme SDK", language: "TypeScript", topics: ["sdk"], archived: false, fork: false, disabled: false, size: 12, pushed_at: pushedAt, default_branch: defaultBranch, homepage: "", stargazers_count: 1 };
}

function github(listings: Array<Record<string, unknown>>): Script {
  return {
    steps: [
      { match: { method: "GET", path: "/users/acme" }, respond: [{ status: 200, headers: { "content-type": "application/json", "x-ratelimit-remaining": "50" }, body: { json: { login: "acme", type: "Organization", blog: "" } } }] },
      { match: { method: "GET", path: "/orgs/acme/repos" }, respond: [{ status: 200, headers: { "content-type": "application/json", "x-ratelimit-remaining": "49" }, body: { json: listings } }] },
    ],
    fallback: { status: 404, headers: { "content-type": "application/json" }, body: { json: { message: "Not Found" } } },
  };
}

function context(): RuntimeContext {
  return createRuntimeContext({
    processEnv: GIT_ENV,
    cacheDir: mkdtempSync(join(root, "cache-")),
    allowLoopbackRepos: true,
    now: () => NOW,
    endpoints: { githubApi: api.url, githubWeb: git.url, githubRaw: raw.url, ...registryEndpoints(registry.url) },
  });
}

const GOOD = [listing("acme-node", "2026-10-01T00:00:00Z"), listing("acme-python", "2026-10-01T00:00:00Z")];
// Ranked first (pushed later), so with one reader at a time they are read before the good ones.
const BROKEN = listing("acme-broken", "2026-11-10T00:00:00Z");
const ODD = listing("acme-odd", "2026-11-09T00:00:00Z", "bad..branch");

beforeAll(async () => {
  const srv = join(root, "srv");
  makeBareRepo(srv, "acme/acme-node", [{ files: { "package.json": JSON.stringify({ name: "acme", version: "1.0.0", repository: "github:acme/acme-node" }), "README.md": "# Acme Node.js SDK\n", "src/index.ts": "export {};\n" }, tag: "v1.0.0" }]);
  makeBareRepo(srv, "acme/acme-python", [{ files: { "pyproject.toml": '[project]\nname = "acme"\nversion = "1.0.0"\n', "README.md": "# Acme Python SDK\n", "src/acme/__init__.py": "\n" }, tag: "v1.0.0" }]);
  // Its commits and trees are served, its blobs are gone: the blobless clone lists the tree, then reading a file fails.
  const broken = makeBareRepo(srv, "acme/acme-broken", [{ files: { "package.json": JSON.stringify({ name: "acme-broken", version: "1.0.0" }), "README.md": "# broken\n" } }]);
  const objects = spawnSync("git", ["cat-file", "--batch-all-objects", "--batch-check=%(objecttype) %(objectname)"], { cwd: broken.dir, encoding: "utf8", env: GIT_ENV });
  for (const line of objects.stdout.split("\n")) {
    const [type, sha] = line.split(" ");
    if (type === "blob" && sha) rmSync(join(broken.dir, "objects", sha.slice(0, 2), sha.slice(2)));
  }
  git = await startGitHttpServer(srv, { smart: true });
  api = await serve(github([BROKEN, ODD, ...GOOD]));
  raw = await serve({ steps: [], fallback: { status: 429, body: { text: "Too Many Requests" } } });
  registry = await serve({
    steps: [
      { match: { method: "GET", path: "/acme" }, respond: [{ status: 200, headers: { "content-type": "application/json" }, body: { json: { name: "acme", "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": { repository: { type: "git", url: "git+https://github.com/acme/acme-node.git" } } }, time: { "1.0.0": "2026-10-01T00:00:00.000Z" } } } }] },
      { match: { method: "GET", path: "/pypi/acme/json" }, respond: [{ status: 200, headers: { "content-type": "application/json" }, body: { json: { info: { version: "1.0.0", project_urls: { Source: "https://github.com/acme/acme-python" } }, releases: { "1.0.0": [{ upload_time_iso_8601: "2026-10-01T00:00:00Z" }] }, urls: [{ upload_time_iso_8601: "2026-10-01T00:00:00Z" }] } } }] },
    ],
    fallback: { status: 404, headers: { "content-type": "application/json" }, body: { json: { error: "not found" } } },
  });
}, 60_000);

afterAll(async () => {
  await git?.close();
  await api?.close();
  await raw?.close();
  await registry?.close();
  rmSync(root, { recursive: true, force: true });
});

describe("org inventory: one repository that cannot be read", () => {
  it("lists it as unreadable with its error and still reads the others; a network error leaves the run incomplete", async () => {
    api.load(github([BROKEN, ODD, ...GOOD]));
    const inventory = await buildInventory({ kind: "org", login: "acme" }, context(), { depth: "facts", store: memoryFactStore(() => NOW), concurrency: 1 });
    const ids = inventory.apis.flatMap((family) => family.surfaces.map((surface) => surface.id)).sort();
    expect(ids).toEqual(["acme/acme-node", "acme/acme-python"]);
    const broken = inventory.skipped.find((row) => row.repo === "acme/acme-broken");
    expect(broken).toMatchObject({ reason: "unreadable" });
    expect(broken?.detail).toMatch(/git .*acme-broken.* failed/);
    expect(broken?.detail).toContain("a second run may read it");
    // A refusal by Lockstep's own rules is the same on every run: listed, and not a reason to call the run partial.
    const odd = inventory.skipped.find((row) => row.repo === "acme/acme-odd");
    expect(odd).toMatchObject({ reason: "unreadable" });
    expect(odd?.detail).toMatch(/^refused: "bad\.\.branch" is not a branch, tag or sha name/);
    expect(inventory.skipped.filter((row) => row.reason === "budget")).toEqual([]);
    expect(inventory.limits).toMatchObject({ complete: false, networkErrors: 1 });
    expect(inventory.limits.stoppedBy).toBeUndefined();
  }, 60_000);

  it("calls the run complete when the only unreadable repository was refused by rule", async () => {
    api.load(github([ODD, ...GOOD]));
    const inventory = await buildInventory({ kind: "org", login: "acme" }, context(), { depth: "facts", store: memoryFactStore(() => NOW), concurrency: 1 });
    expect(inventory.apis.flatMap((family) => family.surfaces.map((surface) => surface.id)).sort()).toEqual(["acme/acme-node", "acme/acme-python"]);
    expect(inventory.skipped).toContainEqual(expect.objectContaining({ repo: "acme/acme-odd", reason: "unreadable" }));
    expect(inventory.limits.complete).toBe(true);
    expect(inventory.limits.networkErrors).toBeUndefined();
  }, 60_000);

  it("exits 2 through the command when a network error kept a repository out, and says why", async () => {
    api.load(github([BROKEN, ...GOOD]));
    let err = "";
    let out = "";
    const code = await runOrg(["acme", "--json"], context(), { out: (text) => (out += text), err: (text) => (err += text) });
    expect(code).toBe(2);
    expect(err).toContain("1 repository could not be read because of a network error");
    const report = JSON.parse(out) as { inventory: { limits: { complete: boolean; networkErrors?: number } } };
    expect(report.inventory.limits).toMatchObject({ complete: false, networkErrors: 1 });
  }, 60_000);
});

describe("org inventory: a recorded run replays the way it ended", () => {
  function requestsSoFar(): number {
    return git.requests.length + api.exchanges().length + raw.exchanges().length + registry.exchanges().length;
  }

  async function org(argv: string[], seams: Parameters<typeof runOrg>[3] = {}): Promise<{ code: number; out: string; err: string }> {
    let out = "";
    let err = "";
    const code = await runOrg(argv, context(), { out: (text) => (out += text), err: (text) => (err += text) }, seams);
    return { code, out, err };
  }

  /** Records one run, then replays the snapshot twice: same bytes, same exit code, no request, no miss. */
  async function recordAndReplay(name: string, seams: Parameters<typeof runOrg>[3]): Promise<{ recorded: number; replayed: string }> {
    const file = join(mkdtempSync(join(root, "snap-")), `${name}.json.gz`);
    const recorded = await org(["acme", "--json", "--record", file], seams);
    const before = requestsSoFar();
    const first = await org(["acme", "--json", "--store", file], seams);
    const second = await org(["acme", "--json", "--store", file], seams);
    expect(first.err, name).not.toContain("not in the snapshot");
    expect(first.code, name).toBe(recorded.code);
    expect(second.code, name).toBe(recorded.code);
    expect(second.out, name).toBe(first.out);
    expect(requestsSoFar(), name).toBe(before);
    return { recorded: recorded.code, replayed: first.out };
  }

  it("replays a complete run", async () => {
    api.load(github(GOOD));
    const { recorded, replayed } = await recordAndReplay("complete", {});
    expect(recorded).toBe(0);
    expect((JSON.parse(replayed) as { inventory: { limits: { complete: boolean } } }).inventory.limits.complete).toBe(true);
  }, 60_000);

  it("replays a run the raw-read budget stopped", async () => {
    api.load(github(GOOD));
    const { recorded, replayed } = await recordAndReplay("raw", { budget: { maxRawFetches: 2 } });
    expect(recorded).toBe(2);
    expect((JSON.parse(replayed) as { inventory: { limits: { stoppedBy?: string } } }).inventory.limits.stoppedBy).toBe("budget");
  }, 60_000);

  it("replays a run the wall budget stopped", async () => {
    api.load(github(GOOD));
    const { recorded, replayed } = await recordAndReplay("wall", { budget: { wallMs: 1 }, concurrency: 1 });
    expect(recorded).toBe(2);
    const report = JSON.parse(replayed) as { inventory: { skipped: Array<{ detail?: string }> } };
    expect(report.inventory.skipped.some((row) => row.detail?.includes("wall budget"))).toBe(true);
  }, 60_000);

  it("replays a run the REST budget stopped while listing", async () => {
    api.load(github(GOOD));
    const { recorded, replayed } = await recordAndReplay("rest", { budget: { maxRestCalls: 1 } });
    expect(recorded).toBe(2);
    expect((JSON.parse(replayed) as { inventory: { limits: { stoppedBy?: string } } }).inventory.limits.stoppedBy).toBe("budget");
  }, 60_000);

  it("replays a run GitHub's rate limit stopped", async () => {
    const limited = github(GOOD);
    limited.steps[1] = { match: { method: "GET", path: "/orgs/acme/repos" }, respond: [{ status: 403, headers: { "content-type": "application/json", "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1795000000" }, body: { json: { message: "API rate limit exceeded" } } }] };
    api.load(limited);
    const { recorded, replayed } = await recordAndReplay("rate", {});
    expect(recorded).toBe(2);
    expect((JSON.parse(replayed) as { inventory: { limits: { stoppedBy?: string } } }).inventory.limits.stoppedBy).toBe("rate-limit");
  }, 60_000);
});
