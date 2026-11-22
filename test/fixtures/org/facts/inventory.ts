/**
 * Hand-built org inventories for the fact rules, the families and the report (test/org-facts.test.ts,
 * test/org-family.test.ts, test/org-report.test.ts). No network: an inventory is what the readers would have
 * produced, so each rule is tested on exactly the input it reads.
 */
import type { OrgFact } from "../../../../src/org/facts.js";
import type { RegistryFact } from "../../../../src/org/registry.js";
import type { ApiFamily, OrgInventory, OrgSurface, ProbeResult } from "../../../../src/org/types.js";
import type { Manifest } from "../../../../src/read/manifests/types.js";

export const SHA = "0123456789abcdef0123456789abcdef01234567";
export const SCANNED_AT = "2026-11-18T00:00:00.000Z";

export function manifest(file: string, owner: string, repo: string, extra: Partial<Manifest>): Manifest {
  return { kind: "apimd", file, link: `https://github.com/${owner}/${repo}/blob/${SHA}/${file}`, at: {}, ...extra };
}

export function registry(system: RegistryFact["ref"]["system"], name: string, version: string, publishedAt: string, extra: Partial<RegistryFact> = {}): RegistryFact {
  return { ref: { system, name }, status: "published", sources: [{ name: "deps.dev", url: `https://api.deps.dev/v3/systems/${system}/packages/${name}`, status: 200 }], defaultVersion: version, defaultPublishedAt: publishedAt, versions: 3, deprecated: false, checkedAt: "2026-11-18T00:00:00Z", ...extra };
}

export const NO_GENERATOR: OrgSurface["generator"] = { generator: "none", confidence: "none", markers: [], also: [] };
export const STAINLESS: OrgSurface["generator"] = { generator: "stainless", confidence: "certain", markers: [{ marker: ".stats.yml", path: ".stats.yml" }], also: [] };
export const OPENAPI_GENERATOR: OrgSurface["generator"] = { generator: "openapi-generator", confidence: "certain", markers: [{ marker: ".openapi-generator/VERSION", path: ".openapi-generator/VERSION" }], also: [] };
export const SPEAKEASY: OrgSurface["generator"] = { generator: "speakeasy", confidence: "certain", markers: [{ marker: ".speakeasy/gen.lock", path: ".speakeasy/gen.lock" }], also: [] };

/**
 * One surface. A registry answer given without a `sourceRepo` key names the surface's own repository, as a
 * registry that points back does; pass `sourceRepo: undefined` for a package whose registry names none.
 */
export function surface(id: string, extra: Partial<OrgSurface>): OrgSurface {
  const [slug, dir = ""] = id.split("#") as [string, string?];
  const [owner, name] = slug.split("/") as [string, string];
  if (extra.registry && !("sourceRepo" in extra.registry)) extra = { ...extra, registry: { ...extra.registry, sourceRepo: { url: `https://github.com/${owner}/${name}` } } };
  return {
    id,
    kind: "sdk",
    language: "typescript",
    repo: { host: "github.com", owner, name, sha: SHA, defaultBranch: "main" },
    dir,
    otherPackages: [],
    generator: STAINLESS,
    provenance: "vendor-generated",
    because: [{ rule: "provenance:vendor-generated", file: ".stats.yml", text: "stainless" }],
    archived: false,
    pushedAt: "2026-10-01T00:00:00Z",
    description: "",
    manifests: [],
    ...extra,
  };
}

/** Operations of an answer key, each on its own line from line 3. */
export const ops = (...keys: string[]) => keys.map((key, i) => ({ verb: key.split(" ")[0]!, path: key.split(" ")[1]!, line: i + 3 }));

/** One inventory around a list of families (or one family of the given surfaces). */
export function inventoryOf(apis: ApiFamily[] | OrgSurface[], extra: Partial<OrgInventory> = {}): OrgInventory {
  const families: ApiFamily[] = apis.length && "surfaces" in apis[0]! ? (apis as ApiFamily[]) : [{ id: "", name: "acme", specs: [], surfaces: apis as OrgSurface[] }];
  return {
    schema: "lockstep.inventory/v1",
    org: "acme",
    logins: ["acme"],
    input: { kind: "org", login: "acme" },
    scannedAt: SCANNED_AT,
    apis: families,
    skipped: [],
    limits: { restCalls: 3, rawFetches: 10, registryCalls: 6, gitFetches: 4, clones: 0, wallMs: 1200, offline: false, complete: true },
    ...extra,
  };
}

/** The shared org: one fact of every kind, plus a show rule or a refusal on most of them. */
export function fixture(): OrgInventory {
  const node = surface("acme/acme-node", {
    manifests: [
      manifest(".stats.yml", "acme", "acme-node", { kind: "stats", specHash: "aaaa1111bbbb2222cccc", endpointCount: 5, at: { specHash: 2 } }),
      manifest("api.md", "acme", "acme-node", { operations: ops("GET /v1/items", "POST /v1/items", "GET /v1/items/{id}", "DELETE /v1/items/{id}", "GET /v1/orders") }),
    ],
    package: { system: "npm", name: "acme", version: "2.0.0", manifest: "package.json", declaredVersion: "2.1.0" },
    registry: registry("npm", "acme", "2.0.0", "2024-06-01T00:00:00Z"),
    release: { state: "unreleased-code-changes", version: "2.0.0", tag: "v2.0.0", codeCommitsSince: 3, docOnlyCommitsSince: 1, oldestCodeCommitAt: "2024-07-01T00:00:00Z", compareLink: `https://github.com/acme/acme-node/compare/v2.0.0...${SHA}`, why: "3 code commits after v2.0.0" },
  });
  const python = surface("acme/acme-python", {
    language: "python",
    manifests: [
      manifest(".stats.yml", "acme", "acme-python", { kind: "stats", specHash: "dddd3333eeee4444ffff", endpointCount: 4, at: { specHash: 2 } }),
      manifest("api.md", "acme", "acme-python", { operations: ops("GET /v1/items", "POST /v1/items", "GET /v1/items/{item_id}", "DELETE /v1/items/{item_id}") }),
    ],
    package: { system: "pypi", name: "acme", version: "2.3.0", manifest: "pyproject.toml", declaredVersion: "2.3.0" },
    registry: registry("pypi", "acme", "2.3.0", "2026-10-01T00:00:00Z", { latestAny: { version: "3.0.0b1" } }),
    pointers: [
      { package: { system: "pypi", name: "acme" }, version: "3.0.0b1", url: "https://github.com/acme/acme-python-next", repo: "acme/acme-python-next", pageStatus: 404, resolves: false, registryLink: "https://pypi.org/project/acme/3.0.0b1/" },
      { package: { system: "pypi", name: "acme" }, version: "2.3.0", url: "https://github.com/acme/private-mirror", repo: "acme/private-mirror", pageStatus: 404, resolves: true, registryLink: "https://pypi.org/project/acme/2.3.0/" },
    ],
  });
  const ruby = surface("acme/acme-ruby", {
    language: "ruby",
    archived: true,
    provenance: "archived",
    generator: NO_GENERATOR,
    because: [{ rule: "provenance:archived", file: "https://github.com/acme/acme-ruby", text: "GitHub marks the repository archived" }],
    package: { system: "rubygems", name: "acme", version: "1.9.0", manifest: "acme.gemspec" },
    registry: registry("rubygems", "acme", "1.9.0", "2022-01-01T00:00:00Z"),
  });
  const cli = surface("acme/acme-cli", {
    kind: "cli",
    generator: NO_GENERATOR,
    provenance: "first-party",
    because: [{ rule: "provenance:first-party", text: "under the company's login" }],
    dependencies: [{ system: "npm", name: "acme", range: "^1.4.0", manifest: "package.json", pinnedPublishedAt: "2023-01-01T00:00:00Z" }],
  });
  const managed = surface("acme/acme-go", {
    language: "go",
    generator: NO_GENERATOR,
    provenance: "first-party",
    because: [],
    package: { system: "npm", name: "acme-go-shim", version: "1.0.0", manifest: "package.json", declaredVersion: "1.1.0" },
    registry: registry("npm", "acme-go-shim", "1.0.0", "2026-11-01T00:00:00Z"),
    releaseManagedBy: { tool: "release-please", file: ".release-please-manifest.json" },
  });
  const esignGo = surface("acme/acme-esign-go", {
    language: "go",
    generator: OPENAPI_GENERATOR,
    provenance: "first-party",
    manifests: [
      manifest("README.md", "acme", "acme-esign-go", { kind: "readme-table", operations: ops("GET /envelopes", "POST /envelopes", "GET /envelopes/{id}") }),
      manifest("api_envelopes.go", "acme", "acme-esign-go", { kind: "version-header", apiVersion: "71", at: { apiVersion: 4 } }),
    ],
  });
  const esignJava = surface("acme/acme-esign-java", {
    language: "java",
    generator: OPENAPI_GENERATOR,
    provenance: "first-party",
    manifests: [
      manifest("README.md", "acme", "acme-esign-java", { kind: "readme-table", operations: ops("GET /envelopes", "POST /envelopes", "GET /envelopes/{id}", "GET /templates") }),
      manifest("ApiClient.java", "acme", "acme-esign-java", { kind: "version-header", apiVersion: "72", at: { apiVersion: 9 } }),
    ],
  });
  const roomsOnly = surface("acme/acme-rooms-node", { generator: NO_GENERATOR, provenance: "first-party", because: [] });
  const apis: ApiFamily[] = [
    { id: "", name: "acme", specs: [], surfaces: [cli, managed, node, python, ruby] },
    { id: "esign", name: "esign", specs: [], surfaces: [esignGo, esignJava] },
    { id: "rooms", name: "rooms", specs: [], surfaces: [roomsOnly] },
  ];
  return inventoryOf(apis, {
    via: [{ login: "acme", how: "the name is a GitHub organization <img src=x>", url: "https://github.com/acme" }],
    skipped: [{ repo: "acme/acme-website", reason: "not-a-surface", detail: "listing score 0" }],
  });
}

export const PROBE: ProbeResult = {
  baseUrl: "https://api.acme.test",
  baseUrlFrom: "--api-base-url",
  sent: 3,
  skipped: 0,
  observations: [
    {
      operationKey: "GET /user/folders",
      url: "https://api.acme.test/user/folders",
      status: 400,
      outcome: "deprecated",
      signal: "body-text",
      text: "This endpoint is deprecated. Please refer to the Label feature endpoints",
      replacement: "Label feature endpoints",
      calledBy: ["acme/acme-node"],
      listedAt: "https://docs.acme.test/api#user-folders",
      exchange: { requestHeaders: {}, responseHeaders: {}, bodyExcerpt: "" },
    },
    { operationKey: "GET /form/{id}", url: "https://api.acme.test/form/1", status: 401, outcome: "auth-required", exchange: { requestHeaders: {}, responseHeaders: {}, bodyExcerpt: "" } },
  ],
};

export function byKind(facts: readonly OrgFact[], kind: string): OrgFact[] {
  return facts.filter((fact) => fact.kind === kind);
}
