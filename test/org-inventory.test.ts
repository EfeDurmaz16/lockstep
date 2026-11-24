// The inventory orchestrator on real sockets: a GitHub API recording server, a smart-HTTP git server for the
// repositories, a raw server that answers 429 (files come from the partial clones) and a registry server. Each case
// is about how a run ends: one repository that cannot be read, and what a recorded run replays.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runOrg } from "../src/commands/org.js";
import { buildInventory, tagFor } from "../src/org/inventory.js";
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
  // SDKs with no package manifest at all (copied in by hand, or built by Xcode or Gradle).
  makeBareRepo(srv, "acme/acme-swift", [{ files: { "README.md": "# Acme Swift SDK\n", "Sources/Acme/Client.swift": "public struct Client {}\n" } }]);
  makeBareRepo(srv, "acme/acme-kotlin", [{ files: { "README.md": "# Acme Kotlin SDK\n", "src/Client.kt": "class Client\n" } }]);
  makeBareRepo(srv, "acme/acme-ios", [{ files: { "README.md": "# Acme iOS SDK\n", "Package.swift": "// swift-tools-version:5.9\n", "Sources/Acme/Client.swift": "public struct Client {}\n" } }]);
  // A manifest whose name no registry lists (review of 2026-11-25). knocklabs/knock-php: composer.json says
  // knocklabs/knockphp, Packagist lists knocklabs/knock-php from this repository. ably/ably-chat-swift: a Swift package
  // whose package.json only holds dev tooling. acme-ruby is the one that is really not published.
  makeBareRepo(srv, "acme/acme-php", [{ files: { "composer.json": JSON.stringify({ name: "acme/acmephp", description: "Acme PHP SDK" }), "README.md": "# Acme PHP SDK\n", "src/Client.php": "<?php\n" } }]);
  makeBareRepo(srv, "acme/acme-chat-swift", [{ files: { "Package.swift": "// swift-tools-version:5.9\n", "package.json": JSON.stringify({ name: "acme-chat-swift-dev-tooling", devDependencies: { prettier: "^3.0.0" } }), "README.md": "# Acme Chat Swift SDK\n", "Sources/AcmeChat/Client.swift": "public struct Client {}\n" } }]);
  makeBareRepo(srv, "acme/acme-ruby", [{ files: { "acme-ruby.gemspec": 'Gem::Specification.new do |spec|\n  spec.name = "acme-ruby"\n  spec.version = "0.1.0"\nend\n', "README.md": "# Acme Ruby SDK\n", "lib/acme.rb": "module Acme; end\n" } }]);
  // After the release tag: a README commit, an image commit, a changelog commit and one code commit.
  makeBareRepo(srv, "acme/acme-js", [
    { files: { "package.json": JSON.stringify({ name: "acme-js", version: "1.0.0", main: "src/index.js" }), "README.md": "# Acme JS SDK\n", "src/index.js": "export {};\n" }, tag: "v1.0.0" },
    { files: { "README.md": "# Acme JS SDK\n\nInstall with npm.\n" }, message: "docs: install line" },
    { files: { "assets/logo.png": "not really a png\n", "docs/guide.md": "# Guide\n" }, message: "docs: a logo" },
    { files: { "CHANGELOG.md": "## 1.0.0\n" }, message: "chore: changelog" },
    { files: { "src/index.js": "export const version = '1.0.1';\n" }, message: "feat: version" },
  ]);
  git = await startGitHttpServer(srv, { smart: true });
  api = await serve(github([BROKEN, ODD, ...GOOD]));
  raw = await serve({ steps: [], fallback: { status: 429, body: { text: "Too Many Requests" } } });
  registry = await serve({
    steps: [
      { match: { method: "GET", path: "/acme" }, respond: [{ status: 200, headers: { "content-type": "application/json" }, body: { json: { name: "acme", "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": { repository: { type: "git", url: "git+https://github.com/acme/acme-node.git" } } }, time: { "1.0.0": "2026-10-01T00:00:00.000Z" } } } }] },
      { match: { method: "GET", path: "/pypi/acme/json" }, respond: [{ status: 200, headers: { "content-type": "application/json" }, body: { json: { info: { version: "1.0.0", project_urls: { Source: "https://github.com/acme/acme-python" } }, releases: { "1.0.0": [{ upload_time_iso_8601: "2026-10-01T00:00:00Z" }] }, urls: [{ upload_time_iso_8601: "2026-10-01T00:00:00Z" }] } } }] },
      { match: { method: "GET", path: "/p2/acme/acme-php.json" }, respond: [{ status: 200, headers: { "content-type": "application/json" }, body: { json: { minified: "composer/2.0", packages: { "acme/acme-php": [{ name: "acme/acme-php", version: "v0.3.0", version_normalized: "0.3.0.0", source: { url: "https://github.com/acme/acme-php.git", type: "git", reference: "1abac89b83bbb46e82ab1474b6bf75b0be2b8fe6" }, time: "2026-09-30T00:00:00+00:00" }] } } } }] },
      { match: { method: "GET", path: "/acme-js" }, respond: [{ status: 200, headers: { "content-type": "application/json" }, body: { json: { name: "acme-js", "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": { repository: { type: "git", url: "git+https://github.com/acme/acme-js.git" } } }, time: { "1.0.0": "2026-10-01T00:00:00.000Z" } } } }] },
      // deps.dev gives no answer about the Kotlin repository; about every other one it answers 404, the fallback.
      { match: { method: "GET", path: "/v3/projects/github.com%2Facme%2Facme-kotlin:packageversions" }, respond: [{ status: 503, body: { text: "unavailable" } }] },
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

  // CI that replays a snapshot may hold a GitHub token the recording did not: the replay still ends where the recording did.
  it("replays a budget-stopped run the same way when the replaying process holds a GitHub token", async () => {
    api.load(github(GOOD));
    const file = join(mkdtempSync(join(root, "snap-")), "token.json.gz");
    const recorded = await org(["acme", "--json", "--record", file], { budget: { maxRawFetches: 2 } });
    expect(recorded.code).toBe(2);
    const before = requestsSoFar();
    const replays: Array<{ code: number; out: string; err: string }> = [];
    for (let round = 0; round < 2; round += 1) {
      const ctx = context();
      ctx.creds.add("GITHUB_TOKEN", "ghp_replay_token_0000000000000000000000", { from: "env", origins: ["https://api.github.com"] });
      let out = "";
      let err = "";
      const code = await runOrg(["acme", "--json", "--store", file], ctx, { out: (text) => (out += text), err: (text) => (err += text) }, { budget: { maxRawFetches: 2 } });
      replays.push({ code, out, err });
    }
    expect(replays[0]!.err).not.toContain("not in the snapshot");
    expect(replays.map((replay) => replay.code)).toEqual([2, 2]);
    expect(replays[1]!.out).toBe(replays[0]!.out);
    expect(requestsSoFar()).toBe(before);
  }, 60_000);

  // A replay was dated by the last value the run stored, so a release 364.99 days old at the start of the live run
  // could be 365 days old in the replay (clerk, hashicorp: ageDays one higher than the live report).
  it("states the recorded run's start as scannedAt, not the time of the last value it stored", async () => {
    api.load(github(GOOD));
    let tick = 0;
    const moving = { ...context(), now: () => new Date(NOW.getTime() + 60_000 * tick++) };
    const file = join(mkdtempSync(join(root, "snap-")), "clock.json.gz");
    let live = "";
    expect(await runOrg(["acme", "--json", "--record", file], moving, { out: (text) => (live += text), err: () => undefined })).toBe(0);
    let replayed = "";
    expect(await runOrg(["acme", "--json", "--store", file], context(), { out: (text) => (replayed += text), err: () => undefined })).toBe(0);
    const scanned = (text: string): string => (JSON.parse(text) as { inventory: { scannedAt: string } }).inventory.scannedAt;
    expect(tick).toBeGreaterThan(2);
    expect(scanned(replayed)).toBe(scanned(live));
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

describe("org inventory: a surface with no package manifest", () => {
  it("is not published when deps.dev ties no package to its repository, and unknown when deps.dev gives no answer", async () => {
    api.load(github([listing("acme-swift", "2026-10-01T00:00:00Z"), listing("acme-kotlin", "2026-10-01T00:00:00Z"), listing("acme-ios", "2026-10-01T00:00:00Z")]));
    const inventory = await buildInventory({ kind: "org", login: "acme" }, context(), { depth: "facts", store: memoryFactStore(() => NOW) });
    const surfaces = new Map(inventory.apis.flatMap((family) => family.surfaces).map((surface) => [surface.id, surface]));
    expect([...surfaces.keys()].sort()).toEqual(["acme/acme-ios", "acme/acme-kotlin", "acme/acme-swift"]);
    // A manifest of a registry Lockstep does not read is not "no manifest": SwiftPM installs from git.
    expect(surfaces.get("acme/acme-ios")?.release).toEqual({ state: "unknown", why: "Package.swift names a package for a registry Lockstep does not read" });
    expect(surfaces.get("acme/acme-swift")?.package).toBeUndefined();
    expect(surfaces.get("acme/acme-swift")?.release).toEqual({ state: "not-published", why: "no package manifest in acme/acme-swift, and deps.dev ties no package to github.com/acme/acme-swift" });
    expect(surfaces.get("acme/acme-kotlin")?.release).toEqual({ state: "unknown", why: "no package manifest in acme/acme-kotlin, and deps.dev gave no answer about the packages of github.com/acme/acme-kotlin" });
  }, 60_000);
});

// Labelers ruled 10 of the 33 false facts of 2026-11-22 wrong on the commit count, and the rule that tells a code
// commit from a docs commit (inventory.ts NOT_CODE) had no test of its own: the fact tests pass in counted commits.
describe("org inventory: which commits after a release change code", () => {
  it("counts README, image, docs and changelog commits as docs, and the rest as code", async () => {
    api.load(github([listing("acme-js", "2026-10-01T00:00:00Z")]));
    const inventory = await buildInventory({ kind: "org", login: "acme" }, context(), { depth: "facts", store: memoryFactStore(() => NOW) });
    const surface = inventory.apis.flatMap((family) => family.surfaces).find((row) => row.id === "acme/acme-js");
    expect(surface?.release).toMatchObject({ state: "unreleased-code-changes", tag: "v1.0.0", codeCommitsSince: 1, docOnlyCommitsSince: 3 });
  }, 60_000);
});

describe("org inventory: a manifest that names a package no registry lists", () => {
  it("is not published only when nothing else says the repository's code is published", async () => {
    api.load(github([listing("acme-php", "2026-10-01T00:00:00Z"), listing("acme-chat-swift", "2026-10-01T00:00:00Z"), listing("acme-ruby", "2026-10-01T00:00:00Z")]));
    const inventory = await buildInventory({ kind: "org", login: "acme" }, context(), { depth: "facts", store: memoryFactStore(() => NOW) });
    const surfaces = new Map(inventory.apis.flatMap((family) => family.surfaces).map((surface) => [surface.id, surface]));
    expect([...surfaces.keys()].sort()).toEqual(["acme/acme-chat-swift", "acme/acme-php", "acme/acme-ruby"]);
    expect(surfaces.get("acme/acme-php")?.release).toEqual({ state: "unknown", why: "packagist:acme/acmephp (composer.json) is not on the registry, but packagist:acme/acme-php is published and names acme/acme-php as its source" });
    expect(surfaces.get("acme/acme-chat-swift")?.release).toEqual({ state: "unknown", why: "npm:acme-chat-swift-dev-tooling (package.json) is not on the registry, and Package.swift names a package for a registry Lockstep does not read" });
    expect(surfaces.get("acme/acme-ruby")?.release).toEqual({ state: "not-published", why: "rubygems:acme-ruby (acme-ruby.gemspec) is not on the registry: every source answered not found, and deps.dev ties no package to github.com/acme/acme-ruby" });
  }, 60_000);
});

// From the 200-fact hand check (2026-11-22): salesforcecli/mcp tags each package (mcp-provider-dx-core@0.10.0) and
// also holds a bare 0.10.0 of another release; Vonage/vonage-python-sdk's v1.2.0 is the 2019 release of the root
// package, not vonage-sms 1.2.0; cronofy-csharp tags rel-1.12.8.
describe("the tag a published version was cut from", () => {
  const tags = (...names: string[]) => names.map((name) => ({ name }));
  it("takes a tag that names the package over one that names only the version", () => {
    expect(tagFor("0.10.0", { system: "npm", name: "@salesforce/mcp-provider-dx-core" }, "packages/mcp-provider-dx-core", tags("0.10.0", "mcp-provider-dx-core@0.10.0"), 4)).toEqual({ tag: "mcp-provider-dx-core@0.10.0" });
    expect(tagFor("1.2.3", { system: "npm", name: "@acme/sdk" }, "packages/sdk", tags("v1.2.3", "@acme/sdk@1.2.3"), 2)).toEqual({ tag: "@acme/sdk@1.2.3" });
  });

  it("skips a version-only tag in a repository of several packages, and takes it in a repository of one", () => {
    expect(tagFor("1.2.0", { system: "pypi", name: "vonage-sms" }, "sms", tags("v1.0.0", "v1.2.0", "v4.8.0"), 12)).toEqual({ skipped: "v1.2.0" });
    expect(tagFor("1.2.0", { system: "pypi", name: "acme" }, "", tags("v1.2.0"), 1)).toEqual({ tag: "v1.2.0" });
  });

  it("knows rel- and release- tags", () => {
    expect(tagFor("1.12.8", { system: "nuget", name: "Cronofy" }, "", tags("rel-1.12.7", "rel-1.12.8"), 1)).toEqual({ tag: "rel-1.12.8" });
    expect(tagFor("2.0.0", { system: "maven", name: "com.acme:acme" }, "", tags("release-2.0.0"), 1)).toEqual({ tag: "release-2.0.0" });
    expect(tagFor("2.0.0", { system: "maven", name: "com.acme:acme" }, "", tags("v1.0.0"), 1)).toEqual({});
  });
});
