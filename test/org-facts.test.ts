// The fact rules of design-pr2.md 5.6 and the show rules of 5.7, on hand-built inventories: one positive and one
// refusal case per rule, the hiding order of the sibling kinds, and fingerprints that hold when versions move.
import { describe, expect, it } from "vitest";
import { isFinding } from "../src/findings/index.js";
import { deriveFacts, FACT_KINDS, type OrgFact } from "../src/org/facts.js";
import { factSentence, notComparedSentence } from "../src/org/report/wording.js";
import type { OrgInventory, OrgSurface, ProbeResult } from "../src/org/types.js";
import { byKind, fixture, inventoryOf, manifest, NO_GENERATOR, OPENAPI_GENERATOR, ops, PROBE, registry, SHA, SPEAKEASY, surface } from "./fixtures/org/facts/inventory.js";

/** Facts of one kind, as [surface or pair, shown] rows. */
function rows(facts: readonly OrgFact[], kind: string): Array<[string, boolean]> {
  return byKind(facts, kind).map((fact) => {
    const detail = fact.detail;
    const who = detail.kind === "manifest-endpoint-gap" ? `${detail.has}>${detail.lacks}` : detail.kind === "generator-input-lag" ? detail.values.map((row) => row.surface).join(",") : "surface" in detail ? detail.surface : detail.operationKey;
    return [who, fact.shown];
  });
}

function reasons(inventory: OrgInventory, what: string, extra: { probe?: ProbeResult } = {}): Array<[string, string]> {
  return deriveFacts(inventory, extra)
    .notCompared.filter((row) => row.what === what)
    .map((row) => [row.reason, row.surfaces.join(",")]);
}

/** The same inventory with every version and date moved: fingerprints must not change. */
function bumped(inventory: OrgInventory, pairs: Array<[string, string]>): OrgInventory {
  let text = JSON.stringify(inventory);
  for (const [from, to] of pairs) text = text.replaceAll(from, to);
  return JSON.parse(text) as OrgInventory;
}

function expectStableFingerprints(inventory: OrgInventory, pairs: Array<[string, string]>, extra: { probe?: ProbeResult } = {}): void {
  const before = deriveFacts(inventory, extra).facts;
  const after = deriveFacts(bumped(inventory, pairs), extra).facts;
  expect(after.map((fact) => fact.kind)).toEqual(before.map((fact) => fact.kind));
  expect(after.map((fact) => fact.finding.fingerprint)).toEqual(before.map((fact) => fact.finding.fingerprint));
  expect(new Set(before.map((fact) => fact.finding.fingerprint)).size).toBe(before.length);
}

describe("org fact rules", () => {
  const { facts, notCompared } = deriveFacts(fixture(), { probe: PROBE });

  it("api-version-lag: the older numbered API version, shown; the gap on the same pair is hidden as weaker", () => {
    const [lag] = byKind(facts, "api-version-lag");
    expect(lag).toMatchObject({ shown: true, detail: { surface: "acme/acme-esign-go", newest: "72" } });
    expect(lag!.finding.evidence.map((row) => row.file)).toEqual([`https://github.com/acme/acme-esign-go/blob/${SHA}/api_envelopes.go#L4`, `https://github.com/acme/acme-esign-java/blob/${SHA}/ApiClient.java#L9`]);
    const gap = byKind(facts, "manifest-endpoint-gap").find((fact) => fact.detail.kind === "manifest-endpoint-gap" && fact.detail.family === "esign");
    expect(gap).toMatchObject({ shown: false, hiddenBecause: "the same surfaces already have a shown api-version-lag fact" });
  });

  it("generator-input-lag: two Stainless spec hashes differ; the operation gap of that pair is hidden", () => {
    const [lag] = byKind(facts, "generator-input-lag");
    expect(lag).toMatchObject({ shown: true, detail: { generator: "stainless", field: "specHash" } });
    expect(factSentence(lag!)).toBe("The stainless answer keys of 2 surfaces record different spec hashes: acme/acme-node has aaaa1111bbbb and acme/acme-python has dddd3333eeee.");
    const gap = byKind(facts, "manifest-endpoint-gap").find((fact) => fact.detail.kind === "manifest-endpoint-gap" && fact.detail.family === "");
    expect(gap).toMatchObject({ shown: false, detail: { has: "acme/acme-node", lacks: "acme/acme-python", count: 1, total: 5 } });
  });

  it("surface rules: release lag, repo ahead, dead pointer, archived still installable, pinned SDK, live deprecation", () => {
    expect(byKind(facts, "release-lag").map((fact) => [fact.detail.kind === "release-lag" && fact.detail.surface, fact.shown])).toEqual([
      ["acme/acme-node", true],
      ["acme/acme-ruby", false],
    ]);
    expect(byKind(facts, "release-lag")[1]!.hiddenBecause).toBe("the repository is archived");
    expect(byKind(facts, "registry-vs-repo-mismatch").map((fact) => [fact.detail.kind === "registry-vs-repo-mismatch" && fact.detail.surface, fact.shown, fact.hiddenBecause])).toEqual([
      ["acme/acme-go", false, "release-please owns the version in the manifest (.release-please-manifest.json)"],
      ["acme/acme-node", true, undefined],
    ]);
    const [dead] = byKind(facts, "dead-package-pointer");
    expect(factSentence(dead!)).toBe("acme 3.0.0b1 on PyPI names https://github.com/acme/acme-python-next as its source repository, and that page answers 404 to a reader who is not signed in.");
    expect(byKind(facts, "deprecated-or-archived-still-installable")).toHaveLength(1);
    expect(factSentence(byKind(facts, "deprecated-or-archived-still-installable")[0]!)).toBe("acme/acme-ruby is archived on GitHub, and acme 1.9.0 is the default version on RubyGems with no deprecation mark.");
    expect(byKind(facts, "surface-pins-old-sdk")).toMatchObject([{ shown: true, detail: { surface: "acme/acme-cli", pinned: "1.4.0", latest: "2.0.0" } }]);
    const [live] = byKind(facts, "endpoint-deprecated-live");
    expect(live).toMatchObject({ shown: true, finding: { operationKey: "GET /user/folders", evidenceClass: "executed-wire", blame: "api" } });
    expect(factSentence(live!)).toContain("The answer points to Label feature endpoints.");
  });

  it("writes refusals and limits as rows, never as facts", () => {
    const reasonRows = notCompared.map((row) => [row.reason, row.surfaces.join(",")]);
    expect(reasonRows).toContainEqual(["single-surface", "acme/acme-rooms-node"]);
    expect(reasonRows).toContainEqual(["registry-unknown", "acme/acme-python"]);
    expect(notCompared.some((row) => row.what === "endpoint-deprecated-live")).toBe(false);
    const off = deriveFacts(fixture()).notCompared.filter((row) => row.what === "endpoint-deprecated-live");
    expect(off).toEqual([{ family: "", surfaces: [], what: "endpoint-deprecated-live", reason: "probe-off", detail: "the probe runs only with --probe" }]);
  });

  it("every fact is a kernel finding with tool org, severity info, and at least two evidence links", () => {
    expect(new Set(facts.map((fact) => fact.kind))).toEqual(new Set(FACT_KINDS));
    for (const fact of facts) {
      expect(fact.finding).toMatchObject({ tool: "org", severity: "info", kind: fact.kind });
      // The kernel's own check: "org" must be in TOOLS, not only in the Tool type.
      expect(isFinding(fact.finding), fact.kind).toBe(true);
      expect(fact.finding.code).toMatch(/^LS-ORG-/);
      expect(fact.finding.claim).toBe(factSentence(fact));
      if (fact.shown) expect(fact.finding.evidence.filter((row) => row.file?.startsWith("https://")).length).toBeGreaterThanOrEqual(2);
    }
  });

  it("keeps each fingerprint when versions and dates move", () => {
    const bumpedInventory = JSON.parse(JSON.stringify(fixture()).replaceAll("2.0.0", "2.0.9").replaceAll("2.1.0", "2.1.9").replaceAll("\"72\"", "\"73\"").replaceAll("2024-06-01", "2024-05-01")) as OrgInventory;
    const before = new Map(facts.map((fact) => [`${fact.kind}:${fact.finding.anchors?.join(",")}`, fact.finding.fingerprint]));
    const after = deriveFacts(bumpedInventory, { probe: PROBE }).facts;
    expect(after).toHaveLength(facts.length);
    for (const fact of after) expect(before.get(`${fact.kind}:${fact.finding.anchors?.join(",")}`)).toBe(fact.finding.fingerprint);
  });

  it("refuses an API version comparison across forms and an operation comparison across scopes or prefixes", () => {
    const inventory = fixture();
    const esign = inventory.apis[1]!;
    esign.surfaces[1]!.manifests[1]!.apiVersion = "2025-10";
    esign.surfaces[1]!.manifests[0]!.operations = ops("GET /accounts", "GET /accounts/{id}", "GET /billing", "GET /billing/{id}", "GET /users");
    const derived = deriveFacts(inventory);
    expect(byKind(derived.facts, "api-version-lag")).toHaveLength(0);
    expect(derived.notCompared.map((row) => [row.what, row.reason])).toEqual(expect.arrayContaining([["api-version-lag", "different-scope"], ["manifest-endpoint-gap", "different-scope"]]));
    const prefixed = fixture();
    prefixed.apis[1]!.surfaces[1]!.manifests[0]!.operations = ops("GET /v2.1/envelopes", "POST /v2.1/envelopes", "GET /v2.1/envelopes/{id}", "GET /v2.1/templates");
    expect(deriveFacts(prefixed).notCompared.map((row) => row.reason)).toContain("prefix-unresolved");
  });
});

/** Two OpenAPI Generator SDKs of one family, each with a version header. */
function versioned(left: Partial<OrgSurface["manifests"][number]>, right: Partial<OrgSurface["manifests"][number]>, more: { leftExtra?: OrgSurface["manifests"]; rightExtra?: OrgSurface["manifests"] } = {}): OrgInventory {
  const go = surface("acme/acme-go", { language: "go", generator: OPENAPI_GENERATOR, provenance: "first-party", manifests: [manifest("api_items.go", "acme", "acme-go", { kind: "version-header", at: { apiVersion: 4, specVersion: 4 }, ...left }), ...(more.leftExtra ?? [])] });
  const java = surface("acme/acme-java", { language: "java", generator: OPENAPI_GENERATOR, provenance: "first-party", manifests: [manifest("ApiClient.java", "acme", "acme-java", { kind: "version-header", at: { apiVersion: 9, specVersion: 9 }, ...right }), ...(more.rightExtra ?? [])] });
  return inventoryOf([go, java]);
}

describe("api-version-lag", () => {
  it("states the older date and the newer one, shown, with both lines linked", () => {
    const { facts } = deriveFacts(versioned({ apiVersion: "2025-10-01" }, { apiVersion: "2026-07-01" }));
    expect(rows(facts, "api-version-lag")).toEqual([["acme/acme-go", true]]);
    expect(factSentence(byKind(facts, "api-version-lag")[0]!)).toBe("acme/acme-go targets API version 2025-10-01, and acme/acme-java targets 2026-07-01.");
  });

  it("refuses a number against a date, a month against a day, and v-numbers against bare numbers", () => {
    for (const [a, b] of [
      ["71", "2025-10"],
      ["2025-10", "2025-10-01"],
      ["v2", "3"],
    ] as const) {
      const inventory = versioned({ apiVersion: a }, { apiVersion: b });
      expect(byKind(deriveFacts(inventory).facts, "api-version-lag"), `${a} ${b}`).toHaveLength(0);
      expect(reasons(inventory, "api-version-lag")).toEqual([["different-scope", "acme/acme-go,acme/acme-java"]]);
    }
    const [row] = deriveFacts(versioned({ apiVersion: "2025-10" }, { apiVersion: "2025-10-01" })).notCompared.filter((entry) => entry.what === "api-version-lag");
    expect(notComparedSentence(row!)).toBe("API versions of acme/acme-go and acme/acme-java were not compared: they are written in different forms (2025-10, 2025-10-01).");
  });

  it("leaves out a surface that states two API versions in one scope, and compares versions only inside one scope", () => {
    const two = versioned({ apiVersion: "71" }, { apiVersion: "72" }, { leftExtra: [manifest("api_orders.go", "acme", "acme-go", { kind: "version-header", apiVersion: "73", at: { apiVersion: 4 } })] });
    expect(byKind(deriveFacts(two).facts, "api-version-lag")).toHaveLength(0);
    expect(reasons(two, "api-version-lag")).toEqual([["different-scope", "acme/acme-go"], ["no-answer-key", "acme/acme-java"]]);
    const scoped = versioned({ apiVersion: "71", scope: "Checkout API" }, { apiVersion: "68", scope: "Payments API" });
    expect(byKind(deriveFacts(scoped).facts, "api-version-lag")).toHaveLength(0);
    const same = versioned({ apiVersion: "71", scope: "Checkout API" }, { apiVersion: "70", scope: "Checkout API" });
    expect(deriveFacts(same).facts.find((fact) => fact.kind === "api-version-lag")).toMatchObject({ shown: true, detail: { surface: "acme/acme-java", scope: "Checkout API" } });
    expect(factSentence(byKind(deriveFacts(same).facts, "api-version-lag")[0]!)).toBe("acme/acme-java targets API version 70 of Checkout API, and acme/acme-go targets 71.");
  });
});

describe("generator-input-lag", () => {
  const speakeasy = (id: string, files: OrgSurface["manifests"]): OrgSurface => surface(id, { generator: SPEAKEASY, manifests: files });
  const genLock = (repo: string, hash: string, version?: string) => manifest(".speakeasy/gen.lock", "acme", repo, { kind: "gen-lock", specHash: hash, ...(version ? { specVersion: version } : {}), at: { specHash: 3, specVersion: 4 } });
  const workflowLock = (repo: string, hash: string) => manifest(".speakeasy/workflow.lock", "acme", repo, { kind: "gen-lock", specHash: hash, at: { specHash: 12 } });

  it("states two spec hashes from the same lock file, shown", () => {
    const inventory = inventoryOf([speakeasy("acme/acme-ts", [genLock("acme-ts", "d0c5aaaaaaaaaaaa")]), speakeasy("acme/acme-py", [genLock("acme-py", "d0c5bbbbbbbbbbbb")])]);
    expect(rows(deriveFacts(inventory).facts, "generator-input-lag")).toEqual([["acme/acme-py,acme/acme-ts", true]]);
  });

  it("refuses across generators, and never compares a gen.lock hash with a workflow.lock digest", () => {
    const across = inventoryOf([speakeasy("acme/acme-ts", [genLock("acme-ts", "d0c5aaaaaaaaaaaa")]), surface("acme/acme-py", { manifests: [manifest(".stats.yml", "acme", "acme-py", { kind: "stats", specHash: "ffff0000ffff0000", at: { specHash: 2 } })] })]);
    expect(byKind(deriveFacts(across).facts, "generator-input-lag")).toHaveLength(0);
    expect(reasons(across, "generator-input-lag")).toEqual([["different-generators", "acme/acme-ts,acme/acme-py"]]);
    const files = inventoryOf([speakeasy("acme/acme-ts", [genLock("acme-ts", "d0c5aaaaaaaaaaaa")]), speakeasy("acme/acme-py", [workflowLock("acme-py", "sha256:1234")])]);
    expect(byKind(deriveFacts(files).facts, "generator-input-lag")).toHaveLength(0);
    expect(deriveFacts(files).notCompared.find((row) => row.what === "generator-input-lag")?.detail).toBe("the spec hashes come from different files (acme/acme-py in .speakeasy/workflow.lock, acme/acme-ts in .speakeasy/gen.lock)");
  });

  it("compares spec versions inside one scope only, and reads v2.1 and 2.1 as the same version", () => {
    const go = (scope: string, version: string) => manifest(`api_${scope}.go`, "acme", "acme-go", { kind: "version-header", specVersion: version, scope, at: { specVersion: 3 } });
    const java = (scope: string, version: string) => manifest(`${scope}Api.java`, "acme", "acme-java", { kind: "version-header", specVersion: version, scope, at: { specVersion: 3 } });
    const inventory = inventoryOf([
      surface("acme/acme-go", { generator: OPENAPI_GENERATOR, manifests: [go("Checkout API", "1.2.0"), go("Payments API", "v68")] }),
      surface("acme/acme-java", { generator: OPENAPI_GENERATOR, manifests: [java("Checkout API", "1.3.0"), java("Payments API", "68")] }),
    ]);
    const lags = byKind(deriveFacts(inventory).facts, "generator-input-lag");
    expect(lags.map((fact) => fact.detail.kind === "generator-input-lag" && [fact.detail.scope, fact.detail.values.map((row) => row.value)])).toEqual([["Checkout API", ["1.2.0", "1.3.0"]]]);
    expect(factSentence(lags[0]!)).toBe("The openapi-generator answer keys of 2 surfaces record different spec versions for Checkout API: acme/acme-go has 1.2.0 and acme/acme-java has 1.3.0.");
  });

  it("leaves out a surface whose own files state two spec versions, and compares the rest from one kind of file", () => {
    // Recorded on getbrevo/brevo-go and clerk/clerk-sdk-java: a README or a spec copy says one version, the lock or the header another.
    const header = (repo: string, version: string) => manifest("lib/configuration.go", "acme", repo, { kind: "version-header", specVersion: version, scope: "Acme API", at: { specVersion: 3 } });
    const readme = (repo: string, version: string) => manifest("README.md", "acme", repo, { kind: "readme-table", specVersion: version, at: { specVersion: 5 } });
    const inventory = inventoryOf([
      surface("acme/acme-csharp", { generator: OPENAPI_GENERATOR, manifests: [readme("acme-csharp", "3.0.0")] }),
      surface("acme/acme-go", { generator: OPENAPI_GENERATOR, manifests: [header("acme-go", "3.0.0"), readme("acme-go", "3.x.x")] }),
    ]);
    expect(byKind(deriveFacts(inventory).facts, "generator-input-lag")).toHaveLength(0);
    const rowsOf = deriveFacts(inventory).notCompared.filter((row) => row.what === "generator-input-lag");
    expect(rowsOf.map((row) => [row.reason, row.surfaces.join(","), row.detail])).toEqual([
      ["different-scope", "acme/acme-go", "acme/acme-go states more than one spec version (3.0.0 in lib/configuration.go, 3.x.x in README.md)"],
      ["no-answer-key", "acme/acme-csharp,acme/acme-go", "only acme/acme-csharp in README.md states a spec version"],
    ]);
    const lock = (repo: string, version: string) => manifest(".speakeasy/gen.lock", "acme", repo, { kind: "gen-lock", specVersion: version, at: { specVersion: 4 } });
    const copy = (repo: string, version: string) => manifest(".speakeasy/out.openapi.yaml", "acme", repo, { kind: "embedded-spec", specVersion: version, scope: "Acme API", at: { specVersion: 6 } });
    const agree = inventoryOf([
      surface("acme/acme-java", { generator: SPEAKEASY, manifests: [lock("acme-java", "2026-05-12"), copy("acme-java", "v1")] }),
      surface("acme/acme-ruby", { generator: SPEAKEASY, manifests: [lock("acme-ruby", "2026-05-12"), copy("acme-ruby", "2026-05-12")] }),
      surface("acme/acme-python", { generator: SPEAKEASY, manifests: [lock("acme-python", "2026-05-12")] }),
    ]);
    expect(byKind(deriveFacts(agree).facts, "generator-input-lag")).toHaveLength(0);
  });

  it("compares endpoint counts only between surfaces with no spec hash", () => {
    const stats = (repo: string, count: number, hash?: string) => manifest(".stats.yml", "acme", repo, { kind: "stats", endpointCount: count, ...(hash ? { specHash: hash } : {}), at: { endpointCount: 1, specHash: 2 } });
    const counts = inventoryOf([surface("acme/a", { manifests: [stats("a", 10)] }), surface("acme/b", { manifests: [stats("b", 12)] })]);
    expect(byKind(deriveFacts(counts).facts, "generator-input-lag").map((fact) => fact.detail.kind === "generator-input-lag" && fact.detail.field)).toEqual(["endpointCount"]);
    const mixed = inventoryOf([surface("acme/a", { manifests: [stats("a", 10, "aaaa")] }), surface("acme/b", { manifests: [stats("b", 12)] }), surface("acme/c", { manifests: [stats("c", 14)] })]);
    const fields = byKind(deriveFacts(mixed).facts, "generator-input-lag").map((fact) => fact.detail.kind === "generator-input-lag" && [fact.detail.field, fact.detail.values.map((row) => row.surface)]);
    expect(fields).toEqual([["endpointCount", ["acme/b", "acme/c"]]]);
    expect(deriveFacts(mixed).notCompared.filter((row) => row.what === "generator-input-lag").map((row) => row.detail)).toEqual(["only acme/a in .stats.yml states a spec hash"]);
  });
});

describe("manifest-endpoint-gap", () => {
  const node = (keys: string[]) => surface("acme/acme-node", { manifests: [manifest("api.md", "acme", "acme-node", { operations: ops(...keys) })] });
  const python = (keys: string[]) => surface("acme/acme-python", { language: "python", manifests: [manifest("api.md", "acme", "acme-python", { operations: ops(...keys) })] });

  it("shows the gap against the surface with the most operations and hides the reverse gap", () => {
    const inventory = inventoryOf([node(["GET /v1/a", "GET /v1/b", "GET /v1/c", "GET /v1/d"]), python(["GET /v1/a", "GET /v1/b", "GET /v1/c", "GET /v1/e"])]);
    const { facts } = deriveFacts(inventory);
    expect(rows(facts, "manifest-endpoint-gap")).toEqual([
      ["acme/acme-node>acme/acme-python", true],
      ["acme/acme-python>acme/acme-node", false],
    ]);
    expect(factSentence(byKind(facts, "manifest-endpoint-gap")[0]!)).toBe("acme/acme-node lists 1 operation in api.md that acme/acme-python does not list in api.md (1 under /v1/d).");
  });

  it("refuses different scopes, unresolved prefixes and different generators", () => {
    const scope = inventoryOf([node(["GET /v1/a", "GET /v1/b", "GET /v1/c"]), python(["GET /v1/x", "GET /v1/y", "GET /v1/a"])]);
    expect(reasons(scope, "manifest-endpoint-gap")).toEqual([["different-scope", "acme/acme-node,acme/acme-python"]]);
    const prefix = inventoryOf([node(["GET /v1/a", "GET /v1/b", "GET /v1/c"]), python(["GET /v2/a", "GET /v2/b", "GET /v2/c", "GET /v2/d"])]);
    expect(reasons(prefix, "manifest-endpoint-gap")).toEqual([["prefix-unresolved", "acme/acme-node,acme/acme-python"]]);
    const generators = inventoryOf([node(["GET /v1/a", "GET /v1/b"]), { ...python(["GET /v1/a"]), generator: OPENAPI_GENERATOR }]);
    expect(byKind(deriveFacts(generators).facts, "manifest-endpoint-gap")).toHaveLength(0);
    expect(reasons(generators, "manifest-endpoint-gap")).toEqual([["different-generators", "acme/acme-node,acme/acme-python"]]);
  });

  it("takes the reference among surfaces that were compared: a larger key of another generator does not hide the gap", () => {
    const java = surface("acme/acme-java", { language: "java", generator: OPENAPI_GENERATOR, manifests: [manifest("README.md", "acme", "acme-java", { kind: "readme-table", operations: ops("GET /v1/a", "GET /v1/b", "GET /v1/c", "GET /v1/d", "GET /v1/e", "GET /v1/f") })] });
    const inventory = inventoryOf([java, node(["GET /v1/a", "GET /v1/b", "GET /v1/c"]), python(["GET /v1/a", "GET /v1/b"])]);
    expect(rows(deriveFacts(inventory).facts, "manifest-endpoint-gap")).toEqual([["acme/acme-node>acme/acme-python", true]]);
  });
});

describe("release-lag", () => {
  const sdk = (extra: Partial<OrgSurface>, published: string): OrgSurface =>
    surface("acme/acme-node", { package: { system: "npm", name: "acme", version: "3.1.0", manifest: "package.json" }, registry: registry("npm", "acme", "3.1.0", published), ...extra });
  const commits = (count: number, oldest: string): OrgSurface["release"] => ({ state: "unreleased-code-changes", version: "3.1.0", tag: "v3.1.0", codeCommitsSince: count, docOnlyCommitsSince: 0, oldestCodeCommitAt: oldest, compareLink: `https://github.com/acme/acme-node/compare/v3.1.0...${SHA}`, why: "" });

  it("shows a release a year old, and five code commits whose oldest is 90 days old", () => {
    const old = deriveFacts(inventoryOf([sdk({}, "2025-11-18T00:00:00Z")])).facts;
    expect(rows(old, "release-lag")).toEqual([["acme/acme-node", true]]);
    expect(factSentence(byKind(old, "release-lag")[0]!)).toBe("acme 3.1.0 on npm was published on 2025-11-18, 365 days before this scan. No release tag for it was found in acme/acme-node, so commits since were not counted.");
    const busy = deriveFacts(inventoryOf([sdk({ release: commits(5, "2026-08-20T00:00:00Z") }, "2026-08-01T00:00:00Z")])).facts;
    expect(rows(busy, "release-lag")).toEqual([["acme/acme-node", true]]);
    expect(byKind(busy, "release-lag")[0]!.finding.evidence.map((row) => row.file)).toEqual(["https://www.npmjs.com/package/acme/v/3.1.0", `https://github.com/acme/acme-node/compare/v3.1.0...${SHA}`]);
  });

  it("holds back what is outside the show rule: 364 days, four commits, an oldest commit of 89 days, an archived repository", () => {
    const young = deriveFacts(inventoryOf([sdk({ release: commits(4, "2025-01-01T00:00:00Z") }, "2025-11-19T00:00:00Z")])).facts;
    expect(rows(young, "release-lag")).toEqual([["acme/acme-node", false]]);
    expect(byKind(young, "release-lag")[0]!.hiddenBecause).toBe("younger than a year, and fewer than 5 code commits since the release or the oldest of them is younger than 90 days");
    const recent = deriveFacts(inventoryOf([sdk({ release: commits(9, "2026-08-21T00:00:00Z") }, "2026-08-01T00:00:00Z")])).facts;
    expect(rows(recent, "release-lag")).toEqual([["acme/acme-node", false]]);
    const archived = deriveFacts(inventoryOf([sdk({ archived: true }, "2024-01-01T00:00:00Z")])).facts;
    expect(byKind(archived, "release-lag")[0]).toMatchObject({ shown: false, hiddenBecause: "the repository is archived" });
  });

  it("holds back the release of a package whose default version names another repository", () => {
    const moved = sdk({}, "2024-01-01T00:00:00Z");
    moved.registry = { ...moved.registry!, sourceRepo: { url: "git+https://github.com/acme/acme-js.git" } };
    expect(byKind(deriveFacts(inventoryOf([moved])).facts, "release-lag")[0]).toMatchObject({ shown: false, hiddenBecause: "acme 3.1.0 names acme/acme-js as its source repository" });
  });

  // pusher/cli on the Go proxy (review of 2026-11-25): "v0.0.0-20230605152704-7e022013999e ... was published on
  // 2023-06-05" stated a release that was never made; the time is the commit's.
  it("holds back a Go pseudo-version default: a commit, not a release", () => {
    const pseudo = "v0.0.0-20230605152704-7e022013999e";
    const cli = surface("pusher/cli", { kind: "cli", language: "go", package: { system: "go", name: "github.com/pusher/cli", manifest: "go.mod" }, registry: registry("go", "github.com/pusher/cli", pseudo, "2023-06-05T15:27:04Z") });
    expect(byKind(deriveFacts(inventoryOf([cli])).facts, "release-lag")[0]).toMatchObject({ shown: false, hiddenBecause: `the default version ${pseudo} is a Go pseudo-version, a commit and not a tagged release` });
  });

  it("with no tag found states no commit count, and is shown only by age", () => {
    const noTag: OrgSurface["release"] = { state: "unknown", version: "3.1.0", why: "no tag for 3.1.0 among 12 tags" };
    expect(byKind(deriveFacts(inventoryOf([sdk({ release: noTag }, "2026-05-01T00:00:00Z")])).facts, "release-lag")).toHaveLength(0);
    const [old] = byKind(deriveFacts(inventoryOf([sdk({ release: noTag }, "2025-01-01T00:00:00Z")])).facts, "release-lag");
    expect(old).toMatchObject({ shown: true });
    expect(old!.detail).not.toHaveProperty("codeCommitsSince");
  });
});

describe("registry-vs-repo-mismatch", () => {
  const sdk = (declared: string, published: string, extra: Partial<OrgSurface> = {}): OrgInventory =>
    inventoryOf([surface("acme/acme-node", { package: { system: "npm", name: "acme", version: published, manifest: "package.json", declaredVersion: declared }, registry: registry("npm", "acme", published, "2026-10-01T00:00:00Z"), ...extra })]);
  const shown = (inventory: OrgInventory) => byKind(deriveFacts(inventory).facts, "registry-vs-repo-mismatch").map((fact) => [fact.detail.kind === "registry-vs-repo-mismatch" && fact.detail.direction, fact.shown, fact.hiddenBecause]);

  it("shows the repository ahead with a released number, and the registry ahead", () => {
    expect(shown(sdk("2.1.0", "2.0.0"))).toEqual([["repo-ahead", true, undefined]]);
    expect(shown(sdk("1.9.0", "2.0.0"))).toEqual([["registry-ahead", true, undefined]]);
    expect(factSentence(byKind(deriveFacts(sdk("1.9.0", "2.0.0")).facts, "registry-vs-repo-mismatch")[0]!)).toBe("acme/acme-node declares version 1.9.0 in package.json on its default branch, and the default version of acme on npm is 2.0.0.");
    expect(shown(sdk("2.0.0", "2.0.0"))).toEqual([]);
  });

  it("says nothing when the registry's default is a prerelease, and holds back a version published from another repository", () => {
    // dev.13 against dev.3 does not order as text; a prerelease default often belongs to another artifact.
    expect(shown(sdk("1.0.0-dev.13", "1.0.0-dev.3"))).toEqual([]);
    expect(shown(sdk("4.50.0", "4.0.0-beta.5"))).toEqual([]);
    const moved = sdk("1.12.5", "4.49.0");
    moved.apis[0]!.surfaces[0]!.registry!.sourceRepo = { url: "https://github.com/acme/acme-node-next" };
    expect(shown(moved)).toEqual([["registry-ahead", false, "acme 4.49.0 names acme/acme-node-next as its source repository"]]);
  });

  it("holds back a prerelease, a 0.0.0 placeholder, a release-please manifest and a semantic-release repository", () => {
    expect(shown(sdk("2.1.0-beta.1", "2.0.0"))).toEqual([["repo-ahead", false, "the manifest holds 2.1.0-beta.1, a prerelease or placeholder, not a released number"]]);
    expect(shown(sdk("0.0.0-development", "4.2.0"))).toEqual([["registry-ahead", false, "the manifest holds 0.0.0-development, a placeholder that a release tool replaces"]]);
    expect(shown(sdk("0.0.0", "4.2.0"))).toEqual([["registry-ahead", false, "the manifest holds 0.0.0, a placeholder that a release tool replaces"]]);
    expect(shown(sdk("2.1.0", "2.0.0", { releaseManagedBy: { tool: "release-please", file: "release-please-config.json" } }))).toEqual([["repo-ahead", false, "release-please owns the version in the manifest (release-please-config.json)"]]);
    expect(shown(sdk("1.0.0", "4.2.0", { releaseManagedBy: { tool: "semantic-release", file: ".releaserc.json" } }))).toEqual([["registry-ahead", false, "semantic-release does not write the released version back to the manifest (.releaserc.json)"]]);
    expect(shown(sdk("1.0.0", "4.2.0", { releaseManagedBy: { tool: "release-please", file: "release-please-config.json" } }))).toEqual([["registry-ahead", true, undefined]]);
  });
});

describe("dead-package-pointer", () => {
  const pointer = (version: string, repo: string, pageStatus: number, resolves: boolean) => ({ package: { system: "npm" as const, name: "acme" }, version, url: `git+https://github.com/${repo}.git`, repo, pageStatus, resolves, registryLink: `https://www.npmjs.com/package/acme/v/${version}` });
  const sdk = (pointers: OrgSurface["pointers"]) => inventoryOf([surface("acme/acme-node", { package: { system: "npm", name: "acme", manifest: "package.json" }, registry: registry("npm", "acme", "2.0.0", "2026-10-01T00:00:00Z"), pointers })]);

  it("states a 404 page that git cannot find either, once per package and repository", () => {
    const { facts } = deriveFacts(sdk([pointer("2.0.0", "acme/old-node", 404, false), pointer("3.0.0-beta.1", "acme/old-node", 404, false)]));
    expect(rows(facts, "dead-package-pointer")).toEqual([["acme/acme-node", true]]);
    expect(byKind(facts, "dead-package-pointer")[0]!.finding.evidence.map((row) => row.file)).toEqual(["https://www.npmjs.com/package/acme/v/2.0.0", "https://github.com/acme/old-node"]);
  });

  it("says registry-unknown when only one of the two holds", () => {
    const one = sdk([pointer("2.0.0", "acme/private-node", 404, true), pointer("3.0.0-beta.1", "acme/moved-node", 0, false)]);
    expect(byKind(deriveFacts(one).facts, "dead-package-pointer")).toHaveLength(0);
    expect(reasons(one, "dead-package-pointer")).toEqual([
      ["registry-unknown", "acme/acme-node"],
      ["registry-unknown", "acme/acme-node"],
    ]);
  });
});

describe("deprecated-or-archived-still-installable", () => {
  const deprecated = (extra: Partial<OrgSurface>, registryExtra: Parameters<typeof registry>[4] = {}): OrgInventory =>
    inventoryOf([
      surface("acme/acme-legacy", {
        provenance: "deprecated",
        generator: NO_GENERATOR,
        because: [{ rule: "provenance:deprecated-readme", file: "README.md", line: 3, text: "This package is deprecated, use acme-node instead." }],
        package: { system: "npm", name: "acme-legacy", manifest: "package.json" },
        registry: registry("npm", "acme-legacy", "0.9.0", "2023-01-01T00:00:00Z", registryExtra),
        ...extra,
      }),
    ]);

  it("states a README that says deprecated next to a registry with no mark", () => {
    const [fact] = byKind(deriveFacts(deprecated({})).facts, "deprecated-or-archived-still-installable");
    expect(fact).toMatchObject({ shown: true, finding: { confidence: "high" } });
    expect(factSentence(fact!)).toBe('The README of acme/acme-legacy says "This package is deprecated, use acme-node instead." (line 3), and acme-legacy 0.9.0 is the default version on npm with no deprecation mark.');
    expect(fact!.finding.evidence.map((row) => row.file)).toEqual([`https://github.com/acme/acme-legacy/blob/${SHA}/README.md#L3`, "https://www.npmjs.com/package/acme-legacy/v/0.9.0"]);
  });

  it("says nothing when the registry already marks it deprecated, and holds back a version published from another repository", () => {
    expect(byKind(deriveFacts(deprecated({}, { deprecated: true })).facts, "deprecated-or-archived-still-installable")).toHaveLength(0);
    expect(byKind(deriveFacts(deprecated({ because: [{ rule: "provenance:deprecated-registry", file: "https://api.deps.dev/x", text: "npm:acme-legacy 0.9.0 is marked deprecated" }] })).facts, "deprecated-or-archived-still-installable")).toHaveLength(0);
    const [moved] = byKind(deriveFacts(deprecated({}, { sourceRepo: { url: "git+https://github.com/acme/acme-monorepo.git" } })).facts, "deprecated-or-archived-still-installable");
    expect(moved).toMatchObject({ shown: false, hiddenBecause: "acme-legacy 0.9.0 names acme/acme-monorepo as its source repository" });
  });
});

describe("surface-pins-old-sdk", () => {
  const pins = (range: string, latest: string, pinnedAt: string, latestAt: string): OrgFact[] =>
    byKind(
      deriveFacts(
        inventoryOf([
          surface("acme/acme-cli", { kind: "cli", generator: NO_GENERATOR, dependencies: [{ system: "npm", name: "acme", range, manifest: "package.json", pinnedPublishedAt: pinnedAt }] }),
          surface("acme/acme-node", { package: { system: "npm", name: "acme", manifest: "package.json" }, registry: registry("npm", "acme", latest, latestAt) }),
        ]),
      ).facts,
      "surface-pins-old-sdk",
    );

  it("shows another major, and the same major 180 days or more apart", () => {
    expect(pins("^1.4.0", "2.0.0", "2026-10-01T00:00:00Z", "2026-11-01T00:00:00Z").map((fact) => fact.shown)).toEqual([true]);
    expect(pins("1.4.0", "1.9.0", "2026-01-01T00:00:00Z", "2026-06-30T00:00:00Z").map((fact) => fact.shown)).toEqual([true]);
  });

  it("holds back the same major inside 180 days, and says nothing for a range at or above the default version", () => {
    const [near] = pins("~1.8.0", "1.9.0", "2026-01-01T00:00:00Z", "2026-06-29T00:00:00Z");
    expect(near).toMatchObject({ shown: false, hiddenBecause: "same major version, and the lowest allowed version is less than 180 days older than the default version (or its date is not known)" });
    expect(pins("^1.9.0", "1.9.0", "2026-01-01T00:00:00Z", "2026-06-29T00:00:00Z")).toHaveLength(0);
    expect(pins("workspace:*", "1.9.0", "2026-01-01T00:00:00Z", "2026-06-29T00:00:00Z")).toHaveLength(0);
  });

  // elevenlabs ^2.31.0 with 2.79.0, makenotion ^5.1.0 with 5.31.1, knock-mcp ^1.32.0 with 1.41.1 (review of
  // 2026-11-25): a fresh install resolves to the default version, so the old floor says nothing a user meets.
  it("holds back a range that admits the default version, however old its floor", () => {
    const [caret] = pins("^2.31.0", "2.79.0", "2025-01-01T00:00:00Z", "2026-11-01T00:00:00Z");
    expect(caret).toMatchObject({ shown: false, hiddenBecause: "the range ^2.31.0 allows the default version 2.79.0" });
    expect(pins(">=1.2.0,<2", "1.9.0", "2025-01-01T00:00:00Z", "2026-11-01T00:00:00Z")[0]).toMatchObject({ shown: false });
    expect(pins("~> 1.2", "1.9.0", "2025-01-01T00:00:00Z", "2026-11-01T00:00:00Z")[0]).toMatchObject({ shown: false });
    // ^0.3.1 stops below 0.4.0, and an exact pin admits nothing else: both stay shown.
    expect(pins("^0.3.1", "0.9.0", "2025-01-01T00:00:00Z", "2026-11-01T00:00:00Z")[0]).toMatchObject({ shown: true });
    expect(pins("1.4.0", "1.9.0", "2025-01-01T00:00:00Z", "2026-11-01T00:00:00Z")[0]).toMatchObject({ shown: true });
  });
});

describe("endpoint-deprecated-live", () => {
  const sdk = surface("acme/acme-node", {});
  const probe = (observations: ProbeResult["observations"]): ProbeResult => ({ baseUrl: "https://api.acme.test", baseUrlFrom: "--api-base-url", sent: observations.length, skipped: 0, observations });
  const observed = (outcome: ProbeResult["observations"][number]["outcome"], extra: Partial<ProbeResult["observations"][number]> = {}) => ({
    operationKey: "GET /v1/legacy",
    url: "https://api.acme.test/v1/legacy",
    status: 200,
    outcome,
    calledBy: ["acme/acme-node"],
    listedAt: `https://github.com/acme/acme-node/blob/${SHA}/api.md#L7`,
    exchange: { requestHeaders: {}, responseHeaders: {}, bodyExcerpt: "" },
    ...extra,
  });

  it("states a Sunset header with the answer key line that lists the route", () => {
    const { facts } = deriveFacts(inventoryOf([sdk]), { probe: probe([observed("deprecated", { signal: "sunset-header", text: "Sunset: Thu, 31 Dec 2026 23:59:59 GMT" })]) });
    expect(rows(facts, "endpoint-deprecated-live")).toEqual([["GET /v1/legacy", true]]);
    expect(factSentence(byKind(facts, "endpoint-deprecated-live")[0]!)).toBe("GET /v1/legacy sent without credentials to https://api.acme.test/v1/legacy answered 200 with a Sunset header (Sunset: Thu, 31 Dec 2026 23:59:59 GMT).");
  });

  it("makes no fact from an answer with no deprecation signal, and keeps a route listed only in a local folder hidden", () => {
    const plain = deriveFacts(inventoryOf([sdk]), { probe: probe([observed("public"), observed("auth-required", { status: 401 }), observed("not-found", { status: 404 }), observed("deprecated")]) });
    expect(byKind(plain.facts, "endpoint-deprecated-live")).toHaveLength(0);
    const local = deriveFacts(inventoryOf([sdk]), { probe: probe([observed("deprecated", { signal: "deprecation-header", text: "Deprecation: true", listedAt: "docs/api.md#L12" })]) });
    expect(byKind(local.facts, "endpoint-deprecated-live")[0]).toMatchObject({ shown: false, hiddenBecause: "fewer than two evidence links could be built" });
  });
});

describe("show rules", () => {
  it("hides in the order api-version-lag, generator-input-lag, manifest-endpoint-gap on the same pair", () => {
    const readme = (repo: string, keys: string[]) => manifest("README.md", "acme", repo, { kind: "readme-table", operations: ops(...keys) });
    const inventory = versioned({ apiVersion: "71", specVersion: "71" }, { apiVersion: "72", specVersion: "72" }, { leftExtra: [readme("acme-go", ["GET /envelopes", "POST /envelopes"])], rightExtra: [readme("acme-java", ["GET /envelopes", "POST /envelopes", "GET /templates"])] });
    const { facts } = deriveFacts(inventory);
    expect(facts.map((fact) => [fact.kind, fact.shown, fact.hiddenBecause])).toEqual([
      ["api-version-lag", true, undefined],
      ["generator-input-lag", false, "the same surfaces already have a shown api-version-lag fact"],
      ["manifest-endpoint-gap", false, "the same surfaces already have a shown api-version-lag fact"],
    ]);
    // Without the API version, the spec version is the strongest fact and hides the gap.
    const noApi = versioned({ specVersion: "71" }, { specVersion: "72" }, { leftExtra: [readme("acme-go", ["GET /envelopes", "POST /envelopes"])], rightExtra: [readme("acme-java", ["GET /envelopes", "POST /envelopes", "GET /templates"])] });
    expect(deriveFacts(noApi).facts.map((fact) => [fact.kind, fact.shown, fact.hiddenBecause])).toEqual([
      ["generator-input-lag", true, undefined],
      ["manifest-endpoint-gap", false, "the same surfaces already have a shown generator-input-lag fact"],
    ]);
  });

  it("keeps every hidden fact in the result with the reason it is hidden", () => {
    const { facts } = deriveFacts(fixture(), { probe: PROBE });
    const hidden = facts.filter((fact) => !fact.shown);
    expect(hidden.length).toBeGreaterThanOrEqual(4);
    for (const fact of hidden) expect(fact.hiddenBecause, fact.kind).toMatch(/\S/);
    for (const fact of facts.filter((row) => row.shown)) expect(fact.hiddenBecause).toBeUndefined();
  });

  it("hides a fact with fewer than two https links", () => {
    const inventory = fixture();
    const ruby = inventory.apis[0]!.surfaces.find((row) => row.id === "acme/acme-ruby")!;
    // A URL that is not https is not a link a reader is sent to, and it is never taken for a path in the repository.
    ruby.because = [{ rule: "provenance:archived", file: "http://github.example.test/acme/acme-ruby", text: "GitHub marks the repository archived" }];
    const archived = byKind(deriveFacts(inventory).facts, "deprecated-or-archived-still-installable")[0]!;
    expect(archived).toMatchObject({ shown: false, hiddenBecause: "fewer than two evidence links could be built" });
    expect(archived.finding.evidence[0]!.file).toBe("http://github.example.test/acme/acme-ruby");
    const python = inventory.apis[0]!.surfaces.find((row) => row.id === "acme/acme-python")!;
    python.pointers = [{ ...python.pointers![0]!, registryLink: "" }];
    expect(byKind(deriveFacts(inventory).facts, "dead-package-pointer")[0]).toMatchObject({ shown: false, hiddenBecause: "fewer than two evidence links could be built" });
  });

  it("keeps every fingerprint when the versions and dates of every rule's fixture move", () => {
    expectStableFingerprints(versioned({ apiVersion: "71", specVersion: "1.0.0" }, { apiVersion: "72", specVersion: "1.1.0" }), [
      ["\"71\"", "\"81\""],
      ["\"72\"", "\"82\""],
      ["1.0.0", "1.0.5"],
    ]);
    expectStableFingerprints(fixture(), [
      ["2.1.0", "2.1.7"],
      ["2.0.0", "2.0.4"],
      ["3.0.0b1", "3.1.0b2"],
      ["2024-06-01", "2024-02-01"],
      ["2022-01-01", "2021-01-01"],
      ["^1.4.0", "^1.5.0"],
    ], { probe: PROBE });
  });
});

// Each case below is one false fact of the 200-fact hand check (bench/data/labels/wire/org/facts.json, 2026-11-22),
// rebuilt as the inventory the readers produced: the rule now holds that fact back, or states only what is true.
describe("rules fixed after the 200-fact hand check", () => {
  const ruby = (name: string, version: string, publishedAt: string, extra: Parameters<typeof registry>[4] = {}): Partial<OrgSurface> => ({
    language: "ruby",
    package: { system: "rubygems", name, version, manifest: `${name}-ruby.gemspec`, declaredVersion: "0.0.19" },
    registry: registry("rubygems", name, version, publishedAt, extra),
  });

  it("holds back a package whose registry names no source repository: ssf on RubyGems is another project's gem (stripe/ssf-ruby)", () => {
    const inventory = inventoryOf([surface("stripe/ssf-ruby", ruby("ssf", "8.0.0", "2023-06-12T07:23:34Z", { sourceRepo: undefined }))]);
    const facts = deriveFacts(inventory).facts;
    expect(byKind(facts, "release-lag")[0]).toMatchObject({ shown: false, hiddenBecause: "ssf 8.0.0 names no source repository on the registry, so it is not known to be the package of stripe/ssf-ruby" });
    expect(byKind(facts, "registry-vs-repo-mismatch")[0]).toMatchObject({ shown: false });
    // The same package with a back pointer is the repository's, and both facts are shown.
    const paired = deriveFacts(inventoryOf([surface("stripe/ssf-ruby", ruby("ssf", "8.0.0", "2023-06-12T07:23:34Z"))])).facts;
    expect(byKind(paired, "release-lag")[0]!.shown).toBe(true);
    expect(byKind(paired, "registry-vs-repo-mismatch")[0]!.shown).toBe(true);
  });

  it("holds back the release lag of a default version when a later version was published (contentful experience-delivery)", () => {
    const sdk = surface("contentful/contentful-experience-delivery.js", {
      package: { system: "npm", name: "@contentful/experience-delivery", version: "1.0.0-dev.3", manifest: "package.json" },
      registry: registry("npm", "@contentful/experience-delivery", "1.0.0-dev.3", "2026-06-02T13:05:49Z", { latestAny: { version: "1.0.0-dev.13", publishedAt: "2026-11-10T22:28:36Z" } }),
      release: { state: "unreleased-code-changes", version: "1.0.0-dev.3", tag: "v1.0.0-dev.3", codeCommitsSince: 59, docOnlyCommitsSince: 0, oldestCodeCommitAt: "2026-06-03T00:00:00Z", why: "" },
    });
    expect(byKind(deriveFacts(inventoryOf([sdk])).facts, "release-lag")[0]).toMatchObject({
      shown: false,
      hiddenBecause: "1.0.0-dev.13 was published on 2026-11-10, after the default version 1.0.0-dev.3, so the default is not the last release",
    });
  });

  // The replays of 2026-11-22 after the rule above: a Go pseudo-version (planetscale-go, vault-client-go) and a 0.0.0
  // canary are not later releases, so those release lags stay shown.
  it("does not count a Go pseudo-version or a lower version published later as a later release", () => {
    const go = (latest: string) =>
      surface("planetscale/planetscale-go", {
        language: "go",
        package: { system: "go", name: "github.com/planetscale/planetscale-go", version: "v0.178.0", manifest: "go.mod" },
        registry: registry("go", "github.com/planetscale/planetscale-go", "v0.178.0", "2025-07-09T00:00:00Z", { latestAny: { version: latest, publishedAt: "2026-10-29T14:42:55Z" } }),
      });
    expect(byKind(deriveFacts(inventoryOf([go("v0.178.1-0.20261029144255-9f93a8f48a82")])).facts, "release-lag")[0]!.shown).toBe(true);
    expect(byKind(deriveFacts(inventoryOf([go("v0.179.0")])).facts, "release-lag")[0]!.shown).toBe(false);
    const canary = surface("acme/acme-node", { package: { system: "npm", name: "acme", version: "1.19.0", manifest: "package.json" }, registry: registry("npm", "acme", "1.19.0", "2025-06-06T00:00:00Z", { latestAny: { version: "0.0.0-experimental-49946fa38-20261030", publishedAt: "2026-10-30T09:58:55Z" } }) });
    expect(byKind(deriveFacts(inventoryOf([canary])).facts, "release-lag")[0]!.shown).toBe(true);
  });

  // True facts the first version of the pairing rule held back (replays of 2026-11-22): an npm scope or a Maven
  // group named for the company is a namespace only its owner can publish under, so its package is the company's
  // even when its metadata names no repository. A PyPI or RubyGems name has no such owner.
  it("takes a package in the company's npm scope or Maven group as its own, and holds back a bare name", () => {
    const of = (id: string, system: "npm" | "maven" | "pypi", name: string) =>
      byKind(deriveFacts(inventoryOf([surface(id, { package: { system, name, version: "1.0.0", manifest: "package.json" }, registry: registry(system, name, "1.0.0", "2024-01-01T00:00:00Z", { sourceRepo: undefined }) })])).facts, "release-lag")[0]!;
    expect(of("acme/angular-sdk", "npm", "@acme/angular-sdk").shown).toBe(true);
    expect(of("acme/acme-android", "maven", "com.acme.android:acme-android-sdk").shown).toBe(true);
    expect(of("acme/acme-python", "pypi", "acme-sdk").shown).toBe(false);
    expect(of("acme/angular-sdk", "npm", "@someone/angular-sdk").shown).toBe(false);
  });

  // firebase-admin-python: 0.7.0rc0 came after the released default 0.6.0, and the hand check ruled the release lag
  // of 0.6.0 true; a prerelease after a prerelease default (contentful dev.13 after dev.3) is the next release.
  it("does not count a prerelease after a released default as a later release", () => {
    const sdk = (latest: string) =>
      surface("firebase/firebase-admin-python", { language: "python", package: { system: "pypi", name: "firebase-admin", version: "0.6.0", manifest: "setup.py" }, registry: registry("pypi", "firebase-admin", "0.6.0", "2024-01-01T00:00:00Z", { latestAny: { version: latest, publishedAt: "2026-11-12T00:00:00Z" } }) });
    expect(byKind(deriveFacts(inventoryOf([sdk("0.7.0rc0")])).facts, "release-lag")[0]!.shown).toBe(true);
    expect(byKind(deriveFacts(inventoryOf([sdk("0.7.0")])).facts, "release-lag")[0]!.shown).toBe(false);
  });

  it("states a commit count from a walk that stopped as a lower bound, with no oldest date (ory/hydra, 539 commits after the tag)", () => {
    const sdk = surface("ory/hydra", {
      language: "go",
      package: { system: "go", name: "github.com/ory/hydra/v2", version: "v2.3.0", manifest: "go.mod" },
      registry: registry("go", "github.com/ory/hydra/v2", "v2.3.0", "2025-01-17T00:00:00Z"),
      release: { state: "unreleased-code-changes", version: "v2.3.0", tag: "v2.3.0", codeCommitsSince: 185, docOnlyCommitsSince: 15, oldestCodeCommitAt: "2025-12-04T00:00:00Z", commitsListed: 200, why: "" },
    });
    const [lag] = byKind(deriveFacts(inventoryOf([sdk])).facts, "release-lag");
    expect(lag!.shown).toBe(true);
    expect(factSentence(lag!)).toBe(
      "github.com/ory/hydra/v2 v2.3.0 on the Go module proxy was published on 2025-01-17, 670 days before this scan, and ory/hydra has at least 185 commits that change code after tag v2.3.0 (counted among the newest 200 commits after it).",
    );
  });

  it("names a version-only tag it did not take in a repository of several packages (Vonage/vonage-python-sdk#sms and v1.2.0)", () => {
    const sms = surface("Vonage/vonage-python-sdk#sms", {
      language: "python",
      package: { system: "pypi", name: "vonage-sms", version: "1.2.0", manifest: "sms/pyproject.toml" },
      registry: registry("pypi", "vonage-sms", "1.2.0", "2025-04-22T00:00:00Z", { sourceRepo: { url: "https://github.com/Vonage/vonage-python-sdk" } }),
      release: { state: "unknown", version: "1.2.0", tagSkipped: "v1.2.0", why: "" },
    });
    const [lag] = byKind(deriveFacts(inventoryOf([sms])).facts, "release-lag");
    expect(lag!.detail).not.toHaveProperty("codeCommitsSince");
    expect(factSentence(lag!)).toContain("Vonage/vonage-python-sdk#sms has the tag v1.2.0, but the repository publishes more than one package and the tag names only the version, so it was not taken as this release and commits since were not counted.");
  });

  it("reads two spellings of one Python version as equal (cloudflare-cli4 2.19.4-3 and 2.19.4.post3)", () => {
    const cli = (declared: string, published: string) =>
      inventoryOf([surface("cloudflare/python-cloudflare-cli4", { kind: "cli", language: "python", package: { system: "pypi", name: "cloudflare-cli4", version: published, manifest: "pyproject.toml", declaredVersion: declared }, registry: registry("pypi", "cloudflare-cli4", published, "2024-01-01T00:00:00Z") })]);
    expect(byKind(deriveFacts(cli("2.19.4-3", "2.19.4.post3")).facts, "registry-vs-repo-mismatch")).toHaveLength(0);
    expect(byKind(deriveFacts(cli("2.19.4.post4", "2.19.4.post3")).facts, "registry-vs-repo-mismatch")).toHaveLength(1);
    expect(byKind(deriveFacts(cli("2.19.4rc1", "2.19.4")).facts, "registry-vs-repo-mismatch")[0]!.detail).toMatchObject({ direction: "registry-ahead" });
  });

  it("holds back a repository ahead when the registry lists its version (kinde react-native-sdk-0-7x 2.3.1)", () => {
    const sdk = surface("kinde-oss/kinde-react-native-sdk-0-7x", {
      package: { system: "npm", name: "@kinde-oss/react-native-sdk-0-7x", version: "2.3.0", manifest: "package.json", declaredVersion: "2.3.1" },
      registry: registry("npm", "@kinde-oss/react-native-sdk-0-7x", "2.3.0", "2026-06-17T11:41:41Z", { latestAny: { version: "2.3.1", publishedAt: "2026-08-17T05:14:02Z" } }),
    });
    expect(byKind(deriveFacts(inventoryOf([sdk])).facts, "registry-vs-repo-mismatch")[0]).toMatchObject({ shown: false, hiddenBecause: "2.3.1 is published on the registry (2026-08-17); only the version the registry marks default is older" });
  });

  it("names the file a Gradle version was read from (algolia gradle.properties, not build.gradle.kts)", () => {
    const sdk = surface("algolia/algoliasearch-client-kotlin", {
      language: "kotlin",
      package: { system: "maven", name: "com.algolia:algoliasearch-client-kotlin", version: "3.54.0", manifest: "build.gradle.kts", declaredVersion: "3.55.0", versionFile: "gradle.properties" },
      registry: registry("maven", "com.algolia:algoliasearch-client-kotlin", "3.54.0", "2026-10-01T00:00:00Z"),
    });
    const [mismatch] = byKind(deriveFacts(inventoryOf([sdk])).facts, "registry-vs-repo-mismatch");
    expect(factSentence(mismatch!)).toBe("algolia/algoliasearch-client-kotlin declares version 3.55.0 in gradle.properties on its default branch, and the default version of com.algolia:algoliasearch-client-kotlin on Maven Central is 3.54.0.");
    expect(mismatch!.finding.evidence[0]!.file).toBe(`https://github.com/algolia/algoliasearch-client-kotlin/blob/${SHA}/gradle.properties`);
  });

  it("quotes the part of a README line that says it, never a word the line does not hold (Asana/ruby-asana line 8)", () => {
    const sdk = surface("Asana/ruby-asana", {
      language: "ruby",
      provenance: "deprecated",
      generator: NO_GENERATOR,
      because: [{ rule: "provenance:deprecated-readme", file: "README.md", line: 8, text: "The Asana Ruby SDK is no longer supported and will not receive bug fixes." }],
      package: { system: "rubygems", name: "asana", version: "2.0.3", manifest: "asana.gemspec" },
      registry: registry("rubygems", "asana", "2.0.3", "2024-01-01T00:00:00Z"),
    });
    const [fact] = byKind(deriveFacts(inventoryOf([sdk])).facts, "deprecated-or-archived-still-installable");
    expect(factSentence(fact!)).toBe('The README of Asana/ruby-asana says "The Asana Ruby SDK is no longer supported" (line 8), and asana 2.0.3 is the default version on RubyGems with no deprecation mark.');
  });
});
