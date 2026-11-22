import { describe, expect, it } from "vitest";
import { isFinding } from "../src/findings/index.js";
import { deriveFacts, FACT_KINDS, type NotComparedReason, type OrgFact } from "../src/org/facts.js";
import { groupFamilies, familyStem, orgTokensOf } from "../src/org/family.js";
import { buildFactsReport, toJson } from "../src/org/report/facts.js";
import { renderFactsHtml } from "../src/org/report/html.js";
import { renderFactsText } from "../src/org/report/text.js";
import { factSentence, forbiddenWordIn, KIND_TITLES, LABELS, notComparedSentence, REPORT_NOTES, SECTION_TITLES, completeLine, probeLine, hiddenFactsLine, skippedSummary, limitsLine } from "../src/org/report/wording.js";
import type { Manifest } from "../src/read/manifests/types.js";
import type { RegistryFact } from "../src/org/registry.js";
import type { ApiFamily, OrgInventory, OrgSurface, ProbeResult } from "../src/org/types.js";

const SHA = "0123456789abcdef0123456789abcdef01234567";

function manifest(file: string, owner: string, repo: string, extra: Partial<Manifest>): Manifest {
  return { kind: "apimd", file, link: `https://github.com/${owner}/${repo}/blob/${SHA}/${file}`, at: {}, ...extra };
}

function registry(system: RegistryFact["ref"]["system"], name: string, version: string, publishedAt: string, extra: Partial<RegistryFact> = {}): RegistryFact {
  return { ref: { system, name }, status: "published", sources: [{ name: "deps.dev", url: `https://api.deps.dev/v3/systems/${system}/packages/${name}`, status: 200 }], defaultVersion: version, defaultPublishedAt: publishedAt, versions: 3, deprecated: false, checkedAt: "2026-11-18T00:00:00Z", ...extra };
}

function surface(id: string, extra: Partial<OrgSurface>): OrgSurface {
  const [slug, dir = ""] = id.split("#") as [string, string?];
  const [owner, name] = slug.split("/") as [string, string];
  return {
    id,
    kind: "sdk",
    language: "typescript",
    repo: { host: "github.com", owner, name, sha: SHA, defaultBranch: "main" },
    dir,
    otherPackages: [],
    generator: { generator: "stainless", confidence: "certain", markers: [{ marker: ".stats.yml", path: ".stats.yml" }], also: [] },
    provenance: "vendor-generated",
    because: [{ rule: "provenance:vendor-generated", file: ".stats.yml", text: "stainless" }],
    archived: false,
    pushedAt: "2026-10-01T00:00:00Z",
    description: "",
    manifests: [],
    ...extra,
  };
}

const ops = (...keys: string[]) => keys.map((key, i) => ({ verb: key.split(" ")[0]!, path: key.split(" ")[1]!, line: i + 3 }));

function fixture(): OrgInventory {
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
    generator: { generator: "none", confidence: "none", markers: [], also: [] },
    because: [{ rule: "provenance:archived", file: "https://github.com/acme/acme-ruby", text: "GitHub marks the repository archived" }],
    package: { system: "rubygems", name: "acme", version: "1.9.0", manifest: "acme.gemspec" },
    registry: registry("rubygems", "acme", "1.9.0", "2022-01-01T00:00:00Z"),
  });
  const cli = surface("acme/acme-cli", {
    kind: "cli",
    generator: { generator: "none", confidence: "none", markers: [], also: [] },
    provenance: "first-party",
    because: [{ rule: "provenance:first-party", text: "under the company's login" }],
    dependencies: [{ system: "npm", name: "acme", range: "^1.4.0", manifest: "package.json", pinnedPublishedAt: "2023-01-01T00:00:00Z" }],
  });
  const managed = surface("acme/acme-go", {
    language: "go",
    generator: { generator: "none", confidence: "none", markers: [], also: [] },
    provenance: "first-party",
    because: [],
    package: { system: "npm", name: "acme-go-shim", version: "1.0.0", manifest: "package.json", declaredVersion: "1.1.0" },
    registry: registry("npm", "acme-go-shim", "1.0.0", "2026-11-01T00:00:00Z"),
    releaseManagedBy: { tool: "release-please", file: ".release-please-manifest.json" },
  });
  const esignGo = surface("acme/acme-esign-go", {
    language: "go",
    generator: { generator: "openapi-generator", confidence: "certain", markers: [{ marker: ".openapi-generator/VERSION", path: ".openapi-generator/VERSION" }], also: [] },
    provenance: "first-party",
    manifests: [
      manifest("README.md", "acme", "acme-esign-go", { kind: "readme-table", operations: ops("GET /envelopes", "POST /envelopes", "GET /envelopes/{id}") }),
      manifest("api_envelopes.go", "acme", "acme-esign-go", { kind: "version-header", apiVersion: "71", at: { apiVersion: 4 } }),
    ],
  });
  const esignJava = surface("acme/acme-esign-java", {
    language: "java",
    generator: { generator: "openapi-generator", confidence: "certain", markers: [{ marker: ".openapi-generator/VERSION", path: ".openapi-generator/VERSION" }], also: [] },
    provenance: "first-party",
    manifests: [
      manifest("README.md", "acme", "acme-esign-java", { kind: "readme-table", operations: ops("GET /envelopes", "POST /envelopes", "GET /envelopes/{id}", "GET /templates") }),
      manifest("ApiClient.java", "acme", "acme-esign-java", { kind: "version-header", apiVersion: "72", at: { apiVersion: 9 } }),
    ],
  });
  const roomsOnly = surface("acme/acme-rooms-node", { generator: { generator: "none", confidence: "none", markers: [], also: [] }, provenance: "first-party", because: [] });
  const apis: ApiFamily[] = [
    { id: "", name: "acme", specs: [], surfaces: [cli, managed, node, python, ruby] },
    { id: "esign", name: "esign", specs: [], surfaces: [esignGo, esignJava] },
    { id: "rooms", name: "rooms", specs: [], surfaces: [roomsOnly] },
  ];
  return {
    schema: "lockstep.inventory/v1",
    org: "acme",
    logins: ["acme"],
    input: { kind: "org", login: "acme" },
    via: [{ login: "acme", how: "the name is a GitHub organization <img src=x>", url: "https://github.com/acme" }],
    scannedAt: "2026-11-18T00:00:00.000Z",
    apis,
    skipped: [{ repo: "acme/acme-website", reason: "not-a-surface", detail: "listing score 0" }],
    limits: { restCalls: 3, rawFetches: 10, registryCalls: 6, gitFetches: 4, clones: 0, wallMs: 1200, offline: false, complete: true },
  };
}

const PROBE: ProbeResult = {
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

function byKind(facts: OrgFact[], kind: string): OrgFact[] {
  return facts.filter((fact) => fact.kind === kind);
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
    const reasons = notCompared.map((row) => [row.reason, row.surfaces.join(",")]);
    expect(reasons).toContainEqual(["single-surface", "acme/acme-rooms-node"]);
    expect(reasons).toContainEqual(["registry-unknown", "acme/acme-python"]);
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
    const bumped = JSON.parse(JSON.stringify(fixture()).replaceAll("2.0.0", "2.0.9").replaceAll("2.1.0", "2.1.9").replaceAll("\"72\"", "\"73\"").replaceAll("2024-06-01", "2024-05-01")) as OrgInventory;
    const before = new Map(facts.map((fact) => [`${fact.kind}:${fact.finding.anchors?.join(",")}`, fact.finding.fingerprint]));
    const after = deriveFacts(bumped, { probe: PROBE }).facts;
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

describe("org families", () => {
  it("strips the company, language and role words from repository names", () => {
    const tokens = orgTokensOf(["getbrevo"], ["brevo"]);
    expect(tokens).toContain("brevo");
    expect(familyStem("brevo-python", undefined, tokens)).toBe("");
    expect(familyStem("jotform-api-nodejs", undefined, orgTokensOf(["jotform"]))).toBe("");
    expect(familyStem("docusign-esign-python-client", undefined, orgTokensOf(["docusign"]))).toBe("esign");
  });

  it("merges stems that share a spec hash and folds a lone stem into the main family", () => {
    const a = surface("acme/acme-node", { manifests: [manifest(".stats.yml", "acme", "acme-node", { kind: "stats", specHash: "same" })] });
    const b = surface("acme/acme-payments-python", { manifests: [manifest(".stats.yml", "acme", "acme-payments-python", { kind: "stats", specHash: "same" })] });
    const c = surface("acme/acme-widgets-go", {});
    const families = groupFamilies([a, b, c], [], orgTokensOf(["acme"]), { name: "acme" });
    expect(families.map((family) => [family.id, family.surfaces.map((row) => row.id)])).toEqual([["", ["acme/acme-node", "acme/acme-payments-python", "acme/acme-widgets-go"]]]);
  });
});

describe("org report", () => {
  const inventory = fixture();
  const derived = deriveFacts(inventory, { probe: PROBE });
  const report = buildFactsReport(inventory, derived, { probe: PROBE, version: "0.3.0", now: new Date("2026-11-18T00:00:00Z"), command: "lockstep org acme --probe" });
  const html = renderFactsHtml(report);
  const text = renderFactsText(report);
  const shown = report.facts.filter((fact) => fact.shown);

  it("is one static file: no script, no remote asset, every URL an evidence or table link over https", () => {
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/<[a-z][^>]*\ssrc\s*=|<link\b|<img\b|<iframe\b|<object\b|<embed\b|@import|url\(/i);
    expect(html).not.toMatch(/gradient|@keyframes|animation|transition/i);
    expect(html).not.toContain("<img src=x>");
    const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1]!);
    expect(hrefs.length).toBeGreaterThan(10);
    for (const href of hrefs) expect(href).toMatch(/^https:\/\//);
    // Every evidence link of every shown fact is a link a person can click.
    const linked = new Set(hrefs.map((href) => href.replace(/&amp;/g, "&")));
    for (const fact of shown) for (const row of fact.finding.evidence) expect(linked.has(row.file!)).toBe(true);
  });

  it("gives every shown fact two links, in the HTML and in the text", () => {
    const items = html.split('<ol class="facts">').slice(1).flatMap((block) => block.split("</ol>")[0]!.split("<li>").slice(1));
    expect(items).toHaveLength(shown.length);
    for (const item of items) expect((item.match(/<a href=/g) ?? []).length).toBeGreaterThanOrEqual(2);
    for (const fact of shown) {
      const sentence = factSentence(fact);
      expect(text).toContain(sentence);
      expect(html).toContain(sentence.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"));
    }
    for (const fact of report.facts.filter((row) => !row.shown)) expect(text).not.toContain(factSentence(fact));
  });

  it("holds no judgment word in any sentence it can print", () => {
    const sentences = [
      ...report.facts.map(factSentence),
      ...derived.notCompared.map(notComparedSentence),
      ...(["single-surface", "no-answer-key", "different-generators", "different-scope", "prefix-unresolved", "manifest-unreadable", "package-unresolved", "registry-unknown", "budget", "no-base-url", "probe-off"] as NotComparedReason[]).map((reason) =>
        notComparedSentence({ family: "", surfaces: ["acme/a"], what: "manifest-endpoint-gap", reason, detail: "request failed with a broken pipe" }),
      ),
      ...REPORT_NOTES,
      ...Object.values(KIND_TITLES),
      ...Object.values(SECTION_TITLES),
      ...Object.values(LABELS).flat(),
      completeLine(true, undefined),
      completeLine(false, "rate-limit"),
      completeLine(false, undefined, 2),
      probeLine(undefined),
      probeLine({ sent: 25, baseUrl: "https://api.acme.test", stoppedBy: "budget" }),
      hiddenFactsLine(2),
      skippedSummary(3),
      limitsLine(inventory.limits),
    ];
    for (const sentence of sentences) expect(forbiddenWordIn(sentence), sentence).toBeUndefined();
    expect(forbiddenWordIn("the build failed")).toBe("fail");
    expect(text).not.toMatch(/\u2014/);
    expect(html).not.toMatch(/\u2014/);
  });

  it("orders shown facts first and serializes the same bytes twice, with sorted keys", () => {
    expect(report.facts.findIndex((fact) => !fact.shown)).toBe(shown.length);
    expect(report.surfaces).toContain("acme/acme-node");
    const json = toJson(report);
    expect(toJson(JSON.parse(json))).toBe(json);
    expect(json.endsWith("}\n")).toBe(true);
    const keys = Object.keys(JSON.parse(json) as object);
    expect(keys).toEqual([...keys].sort());
  });

  it("lists the six sections in order", () => {
    const order = [LABELS.eyebrow, SECTION_TITLES.found, SECTION_TITLES.facts, SECTION_TITLES.notCompared, SECTION_TITLES.notes, SECTION_TITLES.footer];
    for (const rendered of [html, text]) {
      const at = order.map((title) => rendered.indexOf(title));
      expect(at.every((index) => index >= 0)).toBe(true);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
    }
  });
});
