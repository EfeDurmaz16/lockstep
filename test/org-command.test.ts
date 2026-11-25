// lockstep org end to end on real sockets: a GitHub API recording server, a smart-HTTP git server for the
// repositories, a raw server that answers 429 (files come from the partial clones), a registry server, and a
// probe target. Then the recorded snapshot replays offline, byte for byte, with no request.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ORG_FLAGS, parseOrgFlags, runOrg, UsageError } from "../src/commands/org.js";
import type { OrgFactsReport } from "../src/org/report/facts.js";
import { createRuntimeContext, type RuntimeContext } from "../src/runtime/index.js";
import { type RecordingServer, type Script } from "../src/wirekit/index.js";
import { registryEndpoints, serve } from "./fixtures/org/scripts.js";
import { fixtureFiles, makeBareRepo, startGitHttpServer, type BareRepo, type GitHttpServer } from "./helpers/runtime-git-http.js";

const NOW = new Date("2026-11-18T12:00:00Z");
const GIT_ENV = { PATH: process.env.PATH };
const root = mkdtempSync(join(tmpdir(), "lockstep-org-command-"));
let git: GitHttpServer;
let api: RecordingServer;
let raw: RecordingServer;
let registry: RecordingServer;
let target: RecordingServer;
let node: BareRepo;

const stainless = "// File generated from our OpenAPI spec by Stainless. See CONTRIBUTING.md for details.\n";
const apiMd = (routes: string[]): string => `# Items\n\nMethods:\n\n${routes.map((route) => `- <code title="${route}">client.items.<a href="./src/x.ts">call</a>(...) -> X</code>`).join("\n")}\n`;

function listing(name: string, description: string, language: string, owner = "acme"): Record<string, unknown> {
  return { name, owner: { login: owner }, description, language, topics: ["sdk"], archived: false, fork: false, disabled: false, size: 12, pushed_at: "2026-10-01T00:00:00Z", default_branch: "main", homepage: "", stargazers_count: 3 };
}

function context(now: () => Date = () => NOW): RuntimeContext {
  return createRuntimeContext({
    processEnv: GIT_ENV,
    cacheDir: join(root, "cache"),
    allowLoopbackRepos: true,
    now,
    endpoints: { githubApi: api.url, githubWeb: git.url, githubRaw: raw.url, ...registryEndpoints(registry.url) },
  });
}

async function org(argv: string[], ctx = context()): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await runOrg(argv, ctx, { out: (text) => (out += text), err: (text) => (err += text) }, { probeIntervalMs: 0 });
  return { code, out, err };
}

function requestsSoFar(): number {
  return git.requests.length + api.exchanges().length + raw.exchanges().length + registry.exchanges().length + target.exchanges().length;
}

beforeAll(async () => {
  const srv = join(root, "srv");
  node = makeBareRepo(srv, "acme/acme-node", [
    {
      files: {
        "package.json": JSON.stringify({ name: "acme", version: "1.0.0", repository: "github:acme/acme-node" }, null, 2),
        ".stats.yml": "configured_endpoints: 3\nopenapi_spec_hash: aaaa1111bbbb2222cccc3333\n",
        "api.md": apiMd(["get /v1/items", "post /v1/items", "get /v1/orders"]),
        "README.md": "# Acme Node.js SDK\n\nCalls https://api.acme.test for you.\n",
        "src/client.ts": `${stainless}export class Client {}\n`,
        "src/items.ts": `${stainless}export class Items {}\n`,
        "src/orders.ts": `${stainless}export class Orders {}\n`,
      },
      tag: "v1.0.0",
    },
    { files: { "src/client.ts": `${stainless}export class Client { items() {} }\n` } },
  ]);
  makeBareRepo(srv, "acme/acme-python", [
    {
      files: {
        "pyproject.toml": '[project]\nname = "acme"\nversion = "1.0.0"\n',
        ".stats.yml": "configured_endpoints: 2\nopenapi_spec_hash: dddd4444eeee5555ffff6666\n",
        "api.md": apiMd(["get /v1/items", "post /v1/items"]),
        "README.md": "# Acme Python SDK\n\nBase URL: https://api.acme.test\n",
        "src/acme/_client.py": `# File generated from our OpenAPI spec by Stainless. See CONTRIBUTING.md for details.\nclass Client: ...\n`,
        "src/acme/items.py": `# File generated from our OpenAPI spec by Stainless. See CONTRIBUTING.md for details.\nclass Items: ...\n`,
        "src/acme/orders.py": `# File generated from our OpenAPI spec by Stainless. See CONTRIBUTING.md for details.\nclass Orders: ...\n`,
      },
      tag: "v1.0.0",
    },
  ]);
  // A monorepo with two generators: Stainless in packages/node, OpenAPI Generator in packages/web.
  makeBareRepo(srv, "initech/initech-sdks", [{ files: fixtureFiles("test/fixtures/org/monorepo-generators") }]);
  // A build-tool monorepo that is not a surface, with an API client package in a folder.
  makeBareRepo(srv, "globex/build", [{ files: fixtureFiles("test/fixtures/org/classify/tooling-monorepo") }]);
  git = await startGitHttpServer(srv, { smart: true });
  const github: Script = {
    steps: [
      { match: { method: "GET", path: "/users/initech" }, respond: [{ status: 200, headers: { "content-type": "application/json", "x-ratelimit-remaining": "48" }, body: { json: { login: "initech", type: "Organization", blog: "" } } }] },
      { match: { method: "GET", path: "/orgs/initech/repos" }, respond: [{ status: 200, headers: { "content-type": "application/json", "x-ratelimit-remaining": "47" }, body: { json: [listing("initech-sdks", "Official Initech SDKs", "TypeScript", "initech")] } }] },
      { match: { method: "GET", path: "/users/globex" }, respond: [{ status: 200, headers: { "content-type": "application/json", "x-ratelimit-remaining": "46" }, body: { json: { login: "globex", type: "Organization", blog: "" } } }] },
      { match: { method: "GET", path: "/orgs/globex/repos" }, respond: [{ status: 200, headers: { "content-type": "application/json", "x-ratelimit-remaining": "45" }, body: { json: [{ ...listing("build", "Runs the build command and bundles functions", "TypeScript", "globex"), topics: ["build", "functions"] }] } }] },
      { match: { method: "GET", path: "/users/acme" }, respond: [{ status: 200, headers: { "content-type": "application/json", "x-ratelimit-remaining": "50" }, body: { json: { login: "acme", type: "Organization", blog: "" } } }] },
      {
        match: { method: "GET", path: "/orgs/acme/repos" },
        respond: [{ status: 200, headers: { "content-type": "application/json", "x-ratelimit-remaining": "49", etag: '"listing-1"' }, body: { json: [listing("acme-node", "Official Acme Node.js SDK", "TypeScript"), listing("acme-python", "Official Acme Python SDK", "Python")] } }],
      },
    ],
    fallback: { status: 404, headers: { "content-type": "application/json" }, body: { json: { message: "Not Found" } } },
  };
  api = await serve(github);
  raw = await serve({ steps: [], fallback: { status: 429, body: { text: "Too Many Requests" } } });
  registry = await serve({
    steps: [
      {
        match: { method: "GET", path: "/acme" },
        respond: [{ status: 200, headers: { "content-type": "application/json" }, body: { json: { name: "acme", "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": { repository: { type: "git", url: "git+https://github.com/acme/acme-node.git" } } }, time: { "1.0.0": "2024-06-01T00:00:00.000Z" } } } }],
      },
      {
        match: { method: "GET", path: "/pypi/acme/json" },
        respond: [{ status: 200, headers: { "content-type": "application/json" }, body: { json: { info: { version: "1.0.0", project_urls: { Source: "https://github.com/acme/acme-python" } }, releases: { "1.0.0": [{ upload_time_iso_8601: "2026-10-01T00:00:00Z" }] }, urls: [{ upload_time_iso_8601: "2026-10-01T00:00:00Z" }] } } }],
      },
    ],
    fallback: { status: 404, headers: { "content-type": "application/json" }, body: { json: { error: "not found" } } },
  });
  target = await serve({
    steps: [{ match: { method: "GET", path: "/v1/items" }, respond: [{ status: 200, headers: { "content-type": "application/json", deprecation: "true", link: '<https://api.acme.test/v2/items>; rel="successor-version"' }, body: { json: [] } }] }],
    fallback: { status: 401, headers: { "content-type": "application/json" }, body: { json: { message: "unauthorized" } } },
  });
}, 60_000);

afterAll(async () => {
  await git?.close();
  await api?.close();
  await raw?.close();
  await registry?.close();
  await target?.close();
  rmSync(root, { recursive: true, force: true });
});

describe("lockstep org", () => {
  const snapshot = (): string => join(root, "acme.json.gz");

  it("reads an org from its name and writes the report, the HTML file and a snapshot", async () => {
    const out = join(root, "out");
    const run = await org(["acme", "--json", "--out", out, "--record", snapshot()]);
    expect(run.err).not.toMatch(/partial/);
    expect(run.code).toBe(0);
    const report = JSON.parse(run.out) as OrgFactsReport;
    expect(report.schema).toBe("lockstep.org-facts/v1");
    expect(report.surfaces).toEqual(["acme/acme-node", "acme/acme-python"]);
    const [family] = report.inventory.apis;
    expect(family!.surfaces.map((surface) => [surface.id, surface.kind, surface.language, surface.package?.name, surface.provenance])).toEqual([
      ["acme/acme-node", "sdk", "typescript", "acme", "vendor-generated"],
      ["acme/acme-python", "sdk", "python", "acme", "vendor-generated"],
    ]);
    expect(family!.surfaces[0]!.release).toMatchObject({ state: "unreleased-code-changes", tag: "v1.0.0", codeCommitsSince: 1 });
    // The API origins a README names feed only the probe: a run without --probe does not read them.
    expect(family!.surfaces[0]!.readmeApiOrigins).toBeUndefined();
    const shown = report.facts.filter((fact) => fact.shown).map((fact) => fact.kind);
    expect(shown).toEqual(["generator-input-lag", "release-lag"]);
    expect(report.facts.find((fact) => fact.kind === "manifest-endpoint-gap")).toMatchObject({ shown: false });
    expect(report.notCompared.map((row) => row.reason)).toContain("probe-off");
    expect(report.inventory.limits).toMatchObject({ complete: true, offline: false });
    expect(existsSync(join(out, "facts.json")) && existsSync(join(out, "inventory.json"))).toBe(true);
    const html = readFileSync(join(out, "facts.html"), "utf8");
    expect(html).toContain("record different spec hashes");
    expect(html).not.toMatch(/<script/i);
    expect(existsSync(snapshot())).toBe(true);
  }, 120_000);

  it("replays the snapshot offline with no request, byte for byte, twice", async () => {
    const before = requestsSoFar();
    // A clock that moves on every read: the replay must take its date from the snapshot, not from the clock.
    let tick = Date.parse("2027-03-01T00:00:00Z");
    const moving = (): Date => new Date((tick += 1000));
    const first = await org(["acme", "--offline", "--store", snapshot(), "--json"], context(moving));
    const second = await org(["acme", "--offline", "--store", snapshot(), "--json"], context(moving));
    expect(first.code).toBe(0);
    expect(second.out).toBe(first.out);
    expect(requestsSoFar()).toBe(before);
    const report = JSON.parse(first.out) as OrgFactsReport;
    expect(report.inventory.limits).toMatchObject({ offline: true, complete: true, wallMs: 0 });
    expect(report.generatedAt).toBe(NOW.toISOString());
    expect(report.facts.filter((fact) => fact.shown).map((fact) => fact.kind)).toEqual(["generator-input-lag", "release-lag"]);
  }, 60_000);

  it("exits 2 on an offline miss and names it", async () => {
    const run = await org(["globex", "--store", snapshot(), "--json"]);
    expect(run.code).toBe(2);
    expect(run.err).toContain("not in the snapshot");
    expect(run.out).toBe("");
  });

  it("sends the probe only with --probe, GET only, and reports a live deprecation with two links", async () => {
    const before = target.exchanges().length;
    await org(["acme", "--json"]);
    expect(target.exchanges().length).toBe(before);
    const run = await org(["acme", "--json", "--probe", "--api-base-url", target.url, "--probe-contact", "facts@example.test"]);
    expect(run.code).toBe(0);
    const sent = target.exchanges().slice(before);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((exchange) => exchange.request.method === "GET")).toBe(true);
    const report = JSON.parse(run.out) as OrgFactsReport;
    expect(report.probe).toMatchObject({ baseUrl: target.url, baseUrlFrom: "--api-base-url" });
    expect(report.inventory.apis[0]!.surfaces[0]!.readmeApiOrigins).toEqual(["https://api.acme.test"]);
    const live = report.facts.find((fact) => fact.kind === "endpoint-deprecated-live");
    // The test target is plain http on loopback, so its link is not an https link a reader can open: the fact stays
    // in the JSON, held back. Against a real API (https only) the same fact is shown (test/org-report.test.ts).
    expect(live).toMatchObject({ shown: false, hiddenBecause: "fewer than two evidence links could be built", detail: { operationKey: "GET /v1/items", signal: "deprecation-header", replacement: "https://api.acme.test/v2/items" } });
    expect(live!.finding.evidence.map((row) => row.file)).toEqual([`${target.url}/v1/items`, `https://github.com/acme/acme-node/blob/${node.shas[1]}/api.md#L5`]);
  }, 60_000);

  it("reads the client package of a monorepo that is not itself a surface, and leaves its root out", async () => {
    const run = await org(["globex", "--json"]);
    expect(run.code).toBe(0);
    const report = JSON.parse(run.out) as OrgFactsReport;
    const surfaces = report.inventory.apis.flatMap((family) => family.surfaces.map((surface) => [surface.id, surface.kind, surface.dir]));
    expect(surfaces).toEqual([["globex/build#packages/js-client", "sdk", "packages/js-client"]]);
    expect(report.inventory.skipped.map((row) => row.repo)).not.toContain("globex/build");
  }, 60_000);

  it("gives each part of a monorepo the generator of its own folder, and compares only parts built the same way", async () => {
    const run = await org(["initech", "--json"]);
    expect(run.code).toBe(0);
    const report = JSON.parse(run.out) as OrgFactsReport;
    const surfaces = report.inventory.apis.flatMap((family) => family.surfaces.map((surface) => [surface.id, surface.generator.generator, surface.generator.confidence, surface.generator.version, surface.generator.markers.map((hit) => hit.path)]));
    expect(surfaces).toEqual([
      ["initech/initech-sdks", "stainless", "certain", undefined, ["packages/node/.stats.yml"]],
      ["initech/initech-sdks#packages/node", "stainless", "certain", undefined, ["packages/node/.stats.yml"]],
      ["initech/initech-sdks#packages/web", "openapi-generator", "certain", "7.10.0", ["packages/web/.openapi-generator/VERSION"]],
    ]);
    // The provenance follows the part's own generator: OpenAPI Generator is not a vendor generator.
    const provenance = report.inventory.apis.flatMap((family) => family.surfaces.map((surface) => [surface.id, surface.provenance, surface.because.filter((row) => row.rule.startsWith("provenance:")).map((row) => row.rule)]));
    expect(provenance).toEqual([
      ["initech/initech-sdks", "vendor-generated", ["provenance:vendor-generated"]],
      ["initech/initech-sdks#packages/node", "vendor-generated", ["provenance:vendor-generated"]],
      ["initech/initech-sdks#packages/web", "first-party", ["provenance:first-party"]],
    ]);
    // A Stainless api.md and an OpenAPI Generator README table are not two lists of the same thing.
    expect(report.facts.filter((fact) => fact.kind === "manifest-endpoint-gap")).toEqual([]);
    expect(report.notCompared).toContainEqual(expect.objectContaining({ what: "manifest-endpoint-gap", reason: "different-generators", surfaces: ["initech/initech-sdks#packages/node", "initech/initech-sdks#packages/web"] }));
  }, 60_000);

  it("refuses bad input and unknown flags with exit 2, never 1", async () => {
    expect((await org([])).code).toBe(2);
    expect((await org(["acme", "--bogus"])).code).toBe(2);
    expect((await org(["acme", "--probe-contact", "a b"])).code).toBe(2);
    expect((await org(["not a name"])).code).toBe(2);
  });

  // One list for the help page and the parser (review of 2026-11-25: the parser was a switch of its own).
  it("parses every flag ORG_FLAGS lists, and only those", () => {
    for (const spec of ORG_FLAGS) {
      const value = spec.name === "--depth" ? "facts" : spec.name === "--max-repos" ? "5" : "x";
      expect(() => parseOrgFlags(["acme", spec.name, ...(spec.kind === "value" ? [value] : [])]), spec.name).not.toThrow();
    }
    expect(parseOrgFlags(["acme", "--also", "a", "--also", "b", "--json", "--max-repos", "3"])).toMatchObject({ input: "acme", also: ["a", "b"], json: true, maxRepos: 3, depth: "facts" });
    expect(() => parseOrgFlags(["acme", "--bogus"])).toThrow(UsageError);
    expect(() => parseOrgFlags(["acme", "--out"])).toThrow(/--out needs a value/);
    expect(() => parseOrgFlags(["acme", "--max-repos", "0"])).toThrow(/positive integer/);
  });

  it("refuses --depth artifacts without --probe, before any request, because it would read nothing more", async () => {
    const before = requestsSoFar();
    const run = await org(["acme", "--json", "--depth", "artifacts"]);
    expect(run.code).toBe(2);
    expect(run.err).toContain("--depth artifacts clones SDKs only to read GET routes for the probe; it does nothing without --probe");
    expect(run.out).toBe("");
    expect(requestsSoFar()).toBe(before);
  });

  it("is a registered command: the built CLI's org --help lists every ORG_FLAGS flag and exits 0", () => {
    const help = spawnSync(process.execPath, [resolve("dist/src/cli.js"), "org", "--help"], { encoding: "utf8", env: { PATH: process.env.PATH } });
    expect(help.status).toBe(0);
    expect(help.stdout + help.stderr).not.toContain("unknown command");
    for (const flag of ORG_FLAGS) expect(help.stdout, flag.name).toContain(flag.name);
    const all = spawnSync(process.execPath, [resolve("dist/src/cli.js"), "help", "--all"], { encoding: "utf8", env: { PATH: process.env.PATH } });
    expect(all.stdout).toMatch(/\n  org </);
  });
});
