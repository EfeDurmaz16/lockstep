import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { classifyProbeAnswer, DEFAULT_PROBE_BUDGET, docsProbeRoutes, inferBaseUrl, probeCandidates, probeRoutes, probeUserAgent, replacementIn, sdkReadProbeRoutes } from "../src/org/probe.js";
import type { OrgInventory, OrgSurface, ProbeRoute } from "../src/org/types.js";
import { createRuntimeContext, type RuntimeContext } from "../src/runtime/index.js";
import { header, startRecordingServer, type RecordingServer, type Script } from "../src/wirekit/index.js";
import { typedNodeClient } from "./helpers/read.js";
import { fixtureFiles, makeBareRepo, startGitHttpServer, type BareRepo, type GitHttpServer } from "./helpers/runtime-git-http.js";

const JOTFORM_BODY = { responseCode: 400, message: "This endpoint is deprecated. Please refer to the Label feature endpoints", content: "", duration: "12.03ms" };

const SCRIPT: Script = {
  steps: [
    { match: { method: "GET", path: "/v1/items" }, respond: [{ status: 200, headers: { deprecation: "@1767225599", link: '<https://api.example.test/v2/items>; rel="successor-version"', "content-type": "application/json" }, body: { json: [] } }] },
    { match: { method: "GET", path: "/v1/legacy" }, respond: [{ status: 200, headers: { sunset: "Thu, 31 Dec 2026 23:59:59 GMT", "content-type": "application/json" }, body: { json: {} } }] },
    { match: { method: "GET", path: "/user/folders" }, respond: [{ status: 400, headers: { "content-type": "application/json" }, body: { json: JOTFORM_BODY } }] },
    { match: { method: "GET", path: "/folder/1" }, respond: [{ status: 400, headers: { "content-type": "application/json" }, body: { json: JOTFORM_BODY } }] },
    { match: { method: "GET", path: "/form/1" }, respond: [{ status: 401, headers: { "content-type": "application/json" }, body: { json: { message: "You're not authorized to use (/form-id) " } } }] },
    { match: { method: "GET", path: "/missing" }, respond: [{ status: 404, body: { json: { message: "Not found" } } }] },
    { match: { method: "GET", path: "/busy" }, respond: [{ status: 429, headers: { "retry-after": "60" }, body: { text: "Too Many Requests" } }] },
    { match: { method: "GET", path: "/away" }, respond: [{ status: 302, headers: { location: "https://elsewhere.example.test/x" } }] },
  ],
  fallback: { status: 200, headers: { "content-type": "application/json" }, body: { json: { ok: true } } },
};

const root = mkdtempSync(join(tmpdir(), "lockstep-org-probe-"));
let server: RecordingServer;
let ctx: RuntimeContext;

function route(path: string, extra: Partial<ProbeRoute> = {}): ProbeRoute {
  return { operationKey: `GET ${path}`, path, calledBy: [], source: "docs", listedAt: `https://docs.example.test/api#${path}`, ...extra };
}

beforeAll(async () => {
  server = await startRecordingServer();
  server.load(SCRIPT);
  ctx = createRuntimeContext({ processEnv: {}, cacheDir: join(root, "cache") });
  // A registered secret must never ride along on a probe request.
  ctx.creds.add("LOCKSTEP_TOKEN", "sk_live_probe_canary_0123456789", { from: "env" });
});

afterAll(async () => {
  await server?.close();
  rmSync(root, { recursive: true, force: true });
});

describe("org probe", () => {
  it("reads a Deprecation header, a Sunset header and the Jotform 400 body as deprecated, with signal and replacement", async () => {
    server.reset();
    server.load(SCRIPT);
    const result = await probeRoutes([route("/v1/items"), route("/v1/legacy"), route("/user/folders"), route("/folder/{id}"), route("/form/{id}"), route("/missing"), route("/ok")], server.url, ctx, { minIntervalMs: 0 });
    const by = new Map(result.observations.map((row) => [row.operationKey, row]));
    expect(by.get("GET /v1/items")).toMatchObject({ outcome: "deprecated", signal: "deprecation-header", text: "Deprecation: @1767225599", replacement: "https://api.example.test/v2/items" });
    expect(by.get("GET /v1/legacy")).toMatchObject({ outcome: "deprecated", signal: "sunset-header", text: "Sunset: Thu, 31 Dec 2026 23:59:59 GMT" });
    expect(by.get("GET /user/folders")).toMatchObject({ status: 400, outcome: "deprecated", signal: "body-text", replacement: "Label feature endpoints" });
    expect(by.get("GET /user/folders")!.text).toContain("This endpoint is deprecated");
    expect(by.get("GET /folder/{id}")).toMatchObject({ url: `${server.url}/folder/1`, outcome: "deprecated", signal: "body-text", replacement: "Label feature endpoints" });
    expect(by.get("GET /form/{id}")?.outcome).toBe("auth-required");
    expect(by.get("GET /missing")?.outcome).toBe("not-found");
    expect(by.get("GET /ok")?.outcome).toBe("public");
    expect(result).toMatchObject({ sent: 7, skipped: 0 });
    expect(result.stoppedBy).toBeUndefined();
  });

  it("sends only GET, with no authorization and no cookie, and names itself in the user agent", async () => {
    server.reset();
    server.load(SCRIPT);
    await probeRoutes([route("/v1/items"), route("/user/folders"), route("/ok")], server.url, ctx, { minIntervalMs: 0 }, { contact: "facts@example.test" });
    const exchanges = server.exchanges();
    expect(exchanges).toHaveLength(3);
    for (const exchange of exchanges) {
      expect(exchange.request.method).toBe("GET");
      expect(header(exchange.request, "authorization")).toBeUndefined();
      expect(header(exchange.request, "cookie")).toBeUndefined();
      expect(header(exchange.request, "accept")).toBe("application/json");
      expect(header(exchange.request, "user-agent")).toBe(probeUserAgent(ctx.version, "facts@example.test"));
      expect(JSON.stringify(exchange.request.headers)).not.toContain("probe_canary");
    }
    expect(probeUserAgent("1.2.3")).toBe("lockstep/1.2.3 (facts probe; GET only)");
  });

  it("does not send the 26th request", async () => {
    server.reset();
    server.load(SCRIPT);
    const routes = Array.from({ length: 30 }, (_, i) => route(`/r${i}`));
    const result = await probeRoutes(routes, server.url, ctx, { minIntervalMs: 0 });
    expect(DEFAULT_PROBE_BUDGET.maxRequests).toBe(25);
    expect(result).toMatchObject({ sent: 25, skipped: 5, stoppedBy: "budget" });
    expect(server.exchanges()).toHaveLength(25);
  });

  it("stops at a 429", async () => {
    server.reset();
    server.load(SCRIPT);
    const result = await probeRoutes([route("/ok"), route("/busy"), route("/after")], server.url, ctx, { minIntervalMs: 0 });
    expect(result).toMatchObject({ sent: 2, skipped: 1, stoppedBy: "blocked" });
    expect(server.exchanges().map((exchange) => exchange.request.path)).toEqual(["/ok", "/busy"]);
  });

  it("does not follow a redirect to another origin, and stops", async () => {
    server.reset();
    server.load(SCRIPT);
    const result = await probeRoutes([route("/away"), route("/ok")], server.url, ctx, { minIntervalMs: 0 });
    expect(result).toMatchObject({ sent: 1, stoppedBy: "network" });
    expect(result.observations[0]).toMatchObject({ outcome: "error" });
    expect(server.exchanges()).toHaveLength(1);
  });

  it("keeps requests at least minIntervalMs apart", async () => {
    server.reset();
    server.load(SCRIPT);
    await probeRoutes([route("/a"), route("/b"), route("/c")], server.url, ctx, { minIntervalMs: 250 });
    const starts = server.exchanges().map((exchange) => exchange.startedMs);
    expect(starts).toHaveLength(3);
    for (let i = 1; i < starts.length; i += 1) expect(starts[i]! - starts[i - 1]!).toBeGreaterThanOrEqual(240);
  });

  it("classifies a block page and reads replacements", () => {
    expect(classifyProbeAnswer(403, { "content-type": "text/html" }, "<title>Attention Required! | Cloudflare</title>")).toMatchObject({ blocked: true });
    expect(classifyProbeAnswer(403, { "content-type": "application/json" }, '{"error":"forbidden"}')).toEqual({ outcome: "auth-required" });
    expect(classifyProbeAnswer(200, { deprecation: "false" }, "{}")).toEqual({ outcome: "public" });
    expect(classifyProbeAnswer(200, { link: '<https://x.test/v2>; rel="deprecation"' }, "{}")).toMatchObject({ outcome: "deprecated", signal: "link-rel" });
    expect(classifyProbeAnswer(500, {}, "This endpoint is deprecated.")).toEqual({ outcome: "other" });
    expect(replacementIn("This route has been retired. Use /v2/charges instead.")).toBe("/v2/charges");
    expect(replacementIn("Deprecated: replaced by the Payments API.")).toBe("Payments API");
    expect(replacementIn("No longer available.")).toBeUndefined();
  });
});

function surface(id: string, extra: Partial<OrgSurface>): OrgSurface {
  const [owner, name] = id.split("/") as [string, string];
  return {
    id,
    kind: "sdk",
    language: "typescript",
    repo: { host: "github.com", owner, name, sha: "a".repeat(40), defaultBranch: "main" },
    dir: "",
    otherPackages: [],
    generator: { generator: "none", confidence: "none", markers: [], also: [] },
    provenance: "first-party",
    because: [],
    archived: false,
    pushedAt: "2026-01-01T00:00:00Z",
    description: "",
    manifests: [],
    ...extra,
  };
}

function inventoryOf(surfaces: OrgSurface[], specs: OrgInventory["apis"][number]["specs"] = []): OrgInventory {
  return {
    schema: "lockstep.inventory/v1",
    org: "acme",
    logins: ["acme"],
    input: { kind: "org", login: "acme" },
    scannedAt: "2026-11-18T00:00:00.000Z",
    apis: [{ id: "", name: "acme", specs, surfaces }],
    skipped: [],
    limits: { restCalls: 0, rawFetches: 0, registryCalls: 0, gitFetches: 0, clones: 0, wallMs: 0, offline: true, complete: true },
  };
}

describe("org probe candidates and base URL", () => {
  it("orders routes with no hole first, keeps one-hole routes, drops writes and two-hole routes, and records who lists them", () => {
    const node = surface("acme/acme-node", {
      manifests: [
        {
          kind: "apimd",
          file: "api.md",
          link: "https://github.com/acme/acme-node/blob/sha/api.md",
          operations: [
            { verb: "GET", path: "/v1/items/{id}", line: 4 },
            { verb: "POST", path: "/v1/items", line: 5 },
            { verb: "GET", path: "/v1/items", line: 6 },
            { verb: "GET", path: "/v1/items/{id}/parts/{part}", line: 7 },
          ],
          at: {},
        },
      ],
    });
    const inventory = inventoryOf([node], [{ repo: node.repo, path: "openapi.yaml", baseUrl: "https://api.acme.test", getPaths: ["/v1/status", "/v1/items/{item_id}"] }]);
    const routes = probeCandidates(inventory, { docs: [route("/v1/docs-only")] });
    expect(routes.map((row) => row.operationKey)).toEqual(["GET /v1/status", "GET /v1/items", "GET /v1/docs-only", "GET /v1/items/{item_id}"]);
    expect(routes.find((row) => row.operationKey === "GET /v1/items")).toMatchObject({ source: "manifest", calledBy: ["acme/acme-node"], listedAt: "https://github.com/acme/acme-node/blob/sha/api.md#L6" });
    expect(routes.find((row) => row.operationKey === "GET /v1/items/{item_id}")).toMatchObject({ source: "spec", calledBy: ["acme/acme-node"] });
    expect(inferBaseUrl(inventory)).toMatchObject({ url: "https://api.acme.test" });
    expect(inferBaseUrl(inventory, "https://api.override.test")).toEqual({ url: "https://api.override.test", from: "--api-base-url" });
  });

  it("takes an api origin from two READMEs, and nothing from one", () => {
    const one = inventoryOf([surface("acme/a", { readmeApiOrigins: ["https://api.acme.test"] }), surface("acme/b", { readmeApiOrigins: ["https://api.other.test"] })]);
    expect(inferBaseUrl(one)).toBeUndefined();
    const two = inventoryOf([surface("acme/a", { readmeApiOrigins: ["https://api.acme.test"] }), surface("acme/b", { readmeApiOrigins: ["https://api.acme.test"] })]);
    expect(inferBaseUrl(two)).toMatchObject({ url: "https://api.acme.test" });
  });
});

const DOCS_PAGE = `<!doctype html><html><body>
<h1>Acme API</h1>
<h2 id="list-forms">List forms</h2>
<pre><code>GET /user/forms</code></pre>
<h2 id="get-form">Get a form</h2>
<pre><code>GET /form/{id}</code></pre>
<h2 id="create-form">Create a form</h2>
<pre><code>POST /user/forms</code></pre>
<h2>Folders</h2>
<pre><code>curl -X GET "https://api.example.test/user/folders"</code></pre>
</body></html>`;

describe("org probe routes from docs and from SDK source", () => {
  const scratch = mkdtempSync(join(tmpdir(), "lockstep-org-probe-routes-"));
  let docs: RecordingServer;
  let git: GitHttpServer;
  let node: BareRepo;
  let mono: BareRepo;
  let routesCtx: RuntimeContext;

  beforeAll(async () => {
    docs = await startRecordingServer();
    docs.load({ steps: [{ match: { method: "GET", path: "/docs/api" }, respond: [{ status: 200, headers: { "content-type": "text/html; charset=utf-8" }, body: { text: DOCS_PAGE } }] }], fallback: { status: 404, body: { text: "not found" } } });
    const srv = join(scratch, "srv");
    // The transport typed as jotform-api-nodejs types it: an untyped `inner.get` only names its verb, which the reader never takes for a request.
    const sdk = { ...fixtureFiles("test/fixtures/fleet/node"), "lib/client.ts": typedNodeClient() };
    node = makeBareRepo(srv, "acme/acme-node", [{ files: sdk }]);
    mono = makeBareRepo(srv, "acme/acme-sdks", [{ files: { "README.md": "# Acme SDKs\n", ...fixtureFiles("test/fixtures/fleet/node", "packages/node/"), "packages/node/lib/client.ts": typedNodeClient() } }]);
    git = await startGitHttpServer(srv, { smart: true });
    routesCtx = createRuntimeContext({ processEnv: { PATH: process.env.PATH }, cacheDir: join(scratch, "cache"), allowLoopbackRepos: true, endpoints: { githubWeb: git.url } });
  }, 60_000);

  afterAll(async () => {
    await docs?.close();
    await git?.close();
    rmSync(scratch, { recursive: true, force: true });
  });

  it("reads the GET routes of a docs page on a real socket, each with the page and the id above it", async () => {
    const url = `${docs.url}/docs/api`;
    const { routes } = await docsProbeRoutes(url, ctx);
    expect(routes).toEqual([
      { operationKey: "GET /user/forms", path: "/user/forms", calledBy: [], source: "docs", listedAt: `${url}#list-forms` },
      { operationKey: "GET /form/{id}", path: "/form/{id}", calledBy: [], source: "docs", listedAt: `${url}#get-form` },
      { operationKey: "GET /user/folders", path: "/user/folders", calledBy: [], source: "docs", listedAt: url },
    ]);
    const exchanges = docs.exchanges();
    expect(exchanges.map((exchange) => `${exchange.request.method} ${exchange.request.path}`)).toEqual(["GET /docs/api"]);
    expect(header(exchanges[0]!.request, "authorization")).toBeUndefined();
  });

  it("reads the GET routes of SDK source on a clone (--depth artifacts), each linked to the line that calls it", async () => {
    const at = (repo: BareRepo, name: string, dir = ""): OrgSurface => surface(`acme/${name}${dir ? `#${dir}` : ""}`, { repo: { host: "github.com", owner: "acme", name, sha: repo.shas[0]!, defaultBranch: "main" }, dir });
    const inventory = inventoryOf([at(node, "acme-node"), at(mono, "acme-sdks", "packages/node")]);
    // Each SDK clone counts on the run's limits, as a partial clone does.
    const meter = { gitFetches: 3, clones: 1 };
    const routes = await sdkReadProbeRoutes(inventory, routesCtx, { meter });
    expect(meter).toEqual({ gitFetches: 5, clones: 3 });
    const blob = (name: string, file: string, line: number) => `https://github.com/acme/${name}/blob/${name === "acme-node" ? node.shas[0] : mono.shas[0]}/${file}#L${line}`;
    expect(routes.filter((row) => row.calledBy[0] === "acme/acme-node")).toEqual([
      { operationKey: "GET /form/{formId}", path: "/form/{formId}", calledBy: ["acme/acme-node"], source: "sdk-read", listedAt: blob("acme-node", "lib/form.ts", 9) },
      { operationKey: "GET /form/{formId}/questions", path: "/form/{formId}/questions", calledBy: ["acme/acme-node"], source: "sdk-read", listedAt: blob("acme-node", "lib/form.ts", 14) },
      { operationKey: "GET /user", path: "/user", calledBy: ["acme/acme-node"], source: "sdk-read", listedAt: blob("acme-node", "lib/user.ts", 8) },
      { operationKey: "GET /user/forms", path: "/user/forms", calledBy: ["acme/acme-node"], source: "sdk-read", listedAt: blob("acme-node", "lib/user.ts", 12) },
      { operationKey: "GET /v1/user/logout", path: "/v1/user/logout", calledBy: ["acme/acme-node"], source: "sdk-read", listedAt: blob("acme-node", "lib/user.ts", 24) },
    ]);
    // A part of a monorepo is read in its own folder, and its links carry the folder.
    expect(routes.filter((row) => row.calledBy[0] === "acme/acme-sdks#packages/node").map((row) => row.listedAt)).toContain(blob("acme-sdks", "packages/node/lib/user.ts", 8));
    expect(routes.every((row) => row.operationKey.startsWith("GET "))).toBe(true);
    // The routes feed the probe in order: no hole first, then one hole.
    expect(probeCandidates(inventory, { sdkRead: routes }).map((row) => row.operationKey)).toEqual(["GET /user", "GET /user/forms", "GET /v1/user/logout", "GET /form/{formId}", "GET /form/{formId}/questions"]);
  }, 60_000);

  it("clones nothing for a family that has a spec or an answer key, or for an archived SDK", async () => {
    const before = git.uploadPacks();
    const listed = surface("acme/acme-node", { repo: { host: "github.com", owner: "acme", name: "acme-node", sha: node.shas[0]!, defaultBranch: "main" }, manifests: [{ kind: "apimd", file: "api.md", link: "https://github.com/acme/acme-node/blob/sha/api.md", operations: [{ verb: "GET", path: "/user" }], at: {} }] });
    expect(await sdkReadProbeRoutes(inventoryOf([listed]), routesCtx)).toEqual([]);
    const archived = surface("acme/acme-node", { archived: true, repo: { host: "github.com", owner: "acme", name: "acme-node", sha: node.shas[0]!, defaultBranch: "main" } });
    expect(await sdkReadProbeRoutes(inventoryOf([archived]), routesCtx)).toEqual([]);
    const specced = inventoryOf([surface("acme/acme-node", { repo: { host: "github.com", owner: "acme", name: "acme-node", sha: node.shas[0]!, defaultBranch: "main" } })], [{ path: "openapi.yaml" }]);
    const meter = { gitFetches: 0, clones: 0 };
    expect(await sdkReadProbeRoutes(specced, routesCtx, { meter })).toEqual([]);
    expect(meter).toEqual({ gitFetches: 0, clones: 0 });
    expect(git.uploadPacks()).toBe(before);
  });

  it("prefers a listing a reader can open: an answer-key line beats a local docs file for the same route", () => {
    const inventory = inventoryOf([surface("acme/acme-node", { manifests: [{ kind: "apimd", file: "api.md", link: "https://github.com/acme/acme-node/blob/sha/api.md", operations: [{ verb: "GET", path: "/user/forms", line: 3 }], at: {} }] })]);
    const local = route("/user/forms", { listedAt: "docs/api.md#L4" });
    expect(probeCandidates(inventory, { docs: [local] })[0]).toMatchObject({ source: "manifest", listedAt: "https://github.com/acme/acme-node/blob/sha/api.md#L3" });
    const docsFirst = probeCandidates(inventoryOf([]), { docs: [local, route("/user/forms", { listedAt: "https://docs.example.test/api#forms" })] });
    expect(docsFirst[0]).toMatchObject({ listedAt: "https://docs.example.test/api#forms" });
  });
});
