// PR 9 stage A2: the surface audit rules (design 4.7) on a planted hand-built MCP server, the probe of a default
// host on a real recording server, the output schema check and the embedded PR 2 pin fact.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { makeFinding } from "../src/findings/fingerprint.js";
import type { OrgFact } from "../src/org/facts.js";
import { referenceFromSpec } from "../src/read/reference.js";
import { loadSpecView } from "../src/read/spec-view.js";
import type { RequestFact, SdkModel } from "../src/read/model.js";
import { createRuntimeContext } from "../src/runtime/context.js";
import { outputSchemaProblems } from "../src/surface-audit/blackbox.js";
import { auditSurface, probeDefaultHosts, withoutVersionedTwins } from "../src/surface-audit/index.js";
import { applySurfaceRules, hintContradiction, SURFACE_RULES, type RuleContext } from "../src/surface-audit/rules.js";
import type { SurfaceEntry, SurfaceInventory } from "../src/surface-audit/types.js";
import { SURFACE_CODES } from "../src/surface-audit/wording.js";
import { startRecordingServer } from "../src/wirekit/server.js";

const FIXTURE = resolve("test/fixtures/surface-audit/blackbox");
const scratch = mkdtempSync(join(tmpdir(), "lockstep-surface-rules-"));
const runtime = createRuntimeContext({ cwd: scratch, processEnv: process.env, cacheDir: join(scratch, "cache") });
afterAll(async () => {
  await runtime.workspace.dispose().catch(() => undefined);
  rmSync(scratch, { recursive: true, force: true });
});

function fact(verb: RequestFact["verb"], path: string, provenance: RequestFact["provenance"]["verb"] = "literal"): RequestFact {
  return {
    id: `rq_${verb}${path}`,
    verb,
    pathTemplate: path,
    shape: `${verb} ${path}`,
    segments: [],
    prefixUnknown: false,
    query: [],
    body: [],
    paramsOpen: false,
    impl: "handler",
    site: { file: "src/server.ts", line: 1 },
    via: [{ at: { file: "src/server.ts", line: 1 }, rule: "test" }],
    provenance: { verb: provenance, path: provenance },
    alternatives: 1,
    language: "ts",
    region: "notes",
  };
}

function entry(hints: SurfaceEntry["hints"], inputs: SurfaceEntry["inputs"] = []): SurfaceEntry {
  return { kind: "tool", name: "t", inputs, ...(hints ? { hints } : {}), requests: [], source: "declared" };
}

describe("hint-contradicts-method", () => {
  it("fires on readOnly with a write, destructive false with DELETE, idempotent with POST and no key", () => {
    expect(hintContradiction(entry({ readOnly: true }), [fact("GET", "/a"), fact("POST", "/a")])?.hint).toBe("readOnlyHint");
    expect(hintContradiction(entry({ destructive: false }), [fact("DELETE", "/a")])?.hint).toBe("destructiveHint");
    expect(hintContradiction(entry({ idempotent: true }), [fact("POST", "/a")])?.hint).toBe("idempotentHint");
    expect(hintContradiction(entry({ idempotent: true }, [{ name: "idempotency_key", required: false }]), [fact("POST", "/a")])).toBeUndefined();
    expect(hintContradiction(entry({ readOnly: true }), [fact("GET", "/a"), fact("HEAD", "/a")])).toBeUndefined();
    expect(hintContradiction(entry(undefined), [fact("DELETE", "/a")])).toBeUndefined();
  });
});

describe("auditSurface on a planted MCP server", () => {
  it("finds the planted hint, verb, deprecated and unknown-route drift, with blame from triangulation", async () => {
    const view = loadSpecView([join(FIXTURE, "notes.yaml")]);
    const report = await auditSurface({ kind: "mcp", label: "notes", root: join(FIXTURE, "planted-mcp"), reference: referenceFromSpec(view) }, runtime);
    expect(report.audited).toBe(true);
    expect(report.coverage.entries).toBe(8);
    const byKind = (kind: string) => report.findings.filter((finding) => finding.kind === kind);

    const hint = byKind("hint-contradicts-method");
    expect(hint.map((finding) => finding.anchors?.[1])).toEqual(["archive_note"]);
    expect(hint[0]!.blame).toBe("mcp");
    // Static evidence: medium (decision 7); high only once a socket saw it.
    expect(hint[0]!.severity).toBe("medium");
    expect(hint[0]!.claim).toBe("The tool archive_note declares readOnlyHint true and sends POST /v1/notes/{id}/archive.");

    const verb = byKind("entry-verb-differs");
    // update_note sends PUT on /v1/notes/{id}, which the spec has with GET, PATCH and DELETE: since fix-review this
    // is a verb difference (the netlify known item in bench/data/labels/wire/surface/known.json), not an unknown route.
    expect(verb.map((finding) => finding.anchors?.[1]).sort()).toEqual(["rename_tags", "update_note"]);
    verb.sort((a, b) => (a.anchors?.[1] ?? "").localeCompare(b.anchors?.[1] ?? ""));
    // One surface against one spec: two voices, nobody blamed (design 4.6 and the netlify known item).
    expect(verb[0]!.blame).toBe("ambiguous");
    expect(verb[0]!.claim).toBe("The tool rename_tags sends PUT /v1/tags, and the spec lists that path with GET.");

    expect(byKind("entry-calls-deprecated").map((finding) => finding.anchors?.[1])).toEqual(["purge_note"]);
    const unknown = byKind("entry-calls-unknown");
    expect(unknown.map((finding) => finding.anchors?.[1]).sort()).toEqual(["tag_note"]);
    expect(unknown[0]!.blame).toBe("ambiguous");
    expect(unknown[0]!.severity).toBe("low");
    for (const finding of report.findings) expect(finding.tool).toBe("audit-surface");

    // PATCH /v1/notes/{id} and GET /v1/tags are sent by nothing. PR 4 does not judge this source as a whole (its
    // fetch calls sit in tool lambdas), so no absence is proven and no operations-without-entry fact is emitted.
    expect(report.inventory.model.abstain?.code).toBe("call-style-unread");
    expect(report.facts).toEqual([]);
    expect(report.coverage.operationsWithEntry).toBe(4);
    expect(report.coverage.referenceOperations).toBe(6);
  });

  it("without a reference lists the inventory and is not audited (no-reference)", async () => {
    const report = await auditSurface({ kind: "mcp", label: "notes", root: join(FIXTURE, "planted-mcp") }, runtime);
    expect(report.audited).toBe(false);
    expect(report.notAudited?.code).toBe("no-reference");
    expect(report.inventory.entries.length).toBe(8);
    // The rules that need no reference still ran.
    expect(report.findings.map((finding) => finding.kind)).toEqual(["hint-contradicts-method"]);
  });
});

describe("dead-default-host", () => {
  const inventory = (url: string): SurfaceInventory => ({
    schema: "lockstep.surface-inventory/v1",
    surface: "mcp:probe",
    kind: "mcp",
    label: "probe",
    entries: [],
    defaultHosts: [{ url, host: new URL(url).host, at: { file: "src/options.ts", line: 4 } }],
    model: { schema: "lockstep.sdk-model/v1", source: "x", label: "probe", kind: "mcp", languages: [], requests: [], methods: [], unread: [], skipped: [], regions: [], graphShare: 1, sites: { graph: 0, package: 0, witnessedUnread: 0 }, producers: [], stats: { files: 0, bytes: 0, ms: 0 }, notes: [] },
    mode: { static: true, blackbox: "none" },
  });

  it("a host that answers 5xx twice is dead; one that recovers is not; GET / only", async () => {
    const server = await startRecordingServer({ responder: () => ({ status: 522 }) });
    try {
      const probes = await probeDefaultHosts(inventory(`${server.url}/api/ai/code-tool`), runtime, 20);
      expect(probes).toEqual([{ url: `${server.url}/`, host: new URL(server.url).host, dead: true, outcome: "HTTP 522" }]);
      expect(server.exchanges().map((exchange) => `${exchange.request.method} ${exchange.request.path}`)).toEqual(["GET /", "GET /"]);
      const context: RuleContext = { inventory: inventory(`${server.url}/x`), disagreements: [], probes, results: new Map(), operationsWithEntry: new Set(), entriesComplete: false };
      const { findings } = applySurfaceRules(context);
      expect(findings).toHaveLength(1);
      expect(findings[0]).toMatchObject({ code: "LS-SURF-DEAD-DEFAULT-HOST", kind: "dead-default-host", blame: "mcp", severity: "high", evidenceClass: "executed-wire" });
    } finally {
      await server.close();
    }
    let calls = 0;
    const flaky = await startRecordingServer({ responder: () => ({ status: calls++ === 0 ? 503 : 200 }) });
    try {
      const probes = await probeDefaultHosts(inventory(flaky.url), runtime, 20);
      expect(probes[0]!.dead).toBe(false);
    } finally {
      await flaky.close();
    }
  });
});

describe("output-schema-contradicted", () => {
  it("validates a result against the tool's own outputSchema, $defs included", () => {
    const schema = { type: "object", properties: { result: { type: "array", items: { $ref: "#/$defs/Note" } } }, $defs: { Note: { type: "object", required: ["id"], properties: { id: { type: "string" } } } } };
    expect(outputSchemaProblems(schema, { result: [{ id: "n_1" }] })).toEqual([]);
    expect(outputSchemaProblems(schema, { result: [{ id: 7 }] }).join(" ")).toContain("/result/0/id");
  });
});

describe("embedded PR 2 pin facts", () => {
  it("rows about this surface are embedded as they are, others are not", () => {
    const finding = makeFinding({ code: "LS-ORG-PINS-OLD-SDK", tool: "org", kind: "surface-pins-old-sdk", claim: "pinned", blame: "mcp", subject: "mcp", evidence: [{ class: "declared", source: "x" }], severity: "info", confidence: "high" });
    const pin = (surface: string): OrgFact => ({ kind: "surface-pins-old-sdk", finding, shown: true, detail: { surface } as unknown as OrgFact["detail"] });
    const context: RuleContext = {
      inventory: { schema: "lockstep.surface-inventory/v1", surface: "mcp:auth0-mcp-server", kind: "mcp", label: "auth0-mcp-server", entries: [], defaultHosts: [], model: { schema: "lockstep.sdk-model/v1", source: "x", label: "x", kind: "mcp", languages: [], requests: [], methods: [], unread: [], skipped: [], regions: [], graphShare: 1, sites: { graph: 0, package: 0, witnessedUnread: 0 }, producers: [], stats: { files: 0, bytes: 0, ms: 0 }, notes: [] }, mode: { static: true, blackbox: "none" } },
      disagreements: [],
      probes: [],
      results: new Map(),
      orgFacts: [pin("auth0/auth0-mcp-server"), pin("auth0/node-auth0")],
      operationsWithEntry: new Set(),
      entriesComplete: false,
    };
    const { facts, findings } = applySurfaceRules(context);
    expect(findings).toEqual([]);
    expect(facts).toEqual([finding]);
  });
});

describe("rule table", () => {
  it("has one rule per wording code plus the embedded pin fact", () => {
    expect(SURFACE_RULES.map((rule) => rule.code).sort()).toEqual([...SURFACE_CODES, "LS-ORG-PINS-OLD-SDK"].sort());
  });
});

describe("dead-default-host on a surface that is not audited (fix-review: the Stainless item was never probed)", () => {
  it("--probe still probes the default hosts and reports a dead one when no entry links", async () => {
    const server = await startRecordingServer({ responder: () => ({ status: 522 }) });
    // A real PolicyFetch whose requests to the fixture's host go to the recording server, so the probe crosses a
    // real socket without leaving the machine.
    const target = new URL(server.url);
    const http: typeof runtime.http = (url, init) => {
      const rewritten = new URL(url);
      rewritten.protocol = target.protocol;
      rewritten.host = target.host;
      return runtime.http(rewritten.toString(), init);
    };
    try {
      const report = await auditSurface({ kind: "mcp", label: "dead", root: join(FIXTURE, "unlinked-dead-host"), probe: true, probeIntervalMs: 20 }, { ...runtime, http });
      expect(report.audited).toBe(false);
      expect(report.notAudited?.code).toMatch(/entries-unlinked|source-not-judged/);
      expect(report.inventory.defaultHosts.map((host) => host.host)).toEqual(["api.deadhost.example.test"]);
      expect(report.findings.map((finding) => [finding.code, finding.severity])).toEqual([["LS-SURF-DEAD-DEFAULT-HOST", "high"]]);
      expect(server.exchanges().map((exchange) => `${exchange.request.method} ${exchange.request.path}`)).toEqual(["GET /", "GET /"]);
    } finally {
      await server.close();
    }
  });
});

describe("auditSurface on netlify-shaped tools (fix-review regressions)", () => {
  it("a request built on a constant base URL of another host is never judged against the API spec", async () => {
    const view = loadSpecView([join(FIXTURE, "sites.yaml")]);
    const report = await auditSurface({ kind: "mcp", label: "sites", root: join(FIXTURE, "foreign-host"), reference: referenceFromSpec(view) }, runtime);
    expect(report.audited).toBe(true);
    const entriesWith = (kind: string) => report.findings.filter((finding) => finding.kind === kind).map((finding) => finding.anchors?.[1]);
    expect(entriesWith("entry-calls-unknown")).toEqual([]);
    expect(report.findings.some((finding) => finding.anchors?.[1] === "get_extensions")).toBe(false);
  });

  it("a PUT on a template the spec has with other verbs is a verb difference, and a POST query under readOnlyHint is low and unblamed", async () => {
    const view = loadSpecView([join(FIXTURE, "sites.yaml")]);
    const report = await auditSurface({ kind: "mcp", label: "sites", root: join(FIXTURE, "foreign-host"), reference: referenceFromSpec(view) }, runtime);
    const verb = report.findings.filter((finding) => finding.code === "LS-SURF-VERB-DIFFERS");
    expect(verb.map((finding) => [finding.anchors?.[1], finding.blame])).toEqual([["update_site", "ambiguous"]]);
    expect(verb[0]!.claim).toContain("DELETE or GET or PATCH");
    const hint = report.findings.filter((finding) => finding.kind === "hint-contradicts-method");
    expect(hint.map((finding) => [finding.anchors?.[1], finding.blame, finding.severity])).toEqual([["get_counts", "ambiguous", "low"]]);
  });
});

describe("an SDK reference without versioned twins (notion-sdk-js: 81 keys for 79 operations)", () => {
  it("drops /v1/x when the same verb on /x is read, and keeps a /v1 path with no twin", () => {
    const fact = (verb: string, pathTemplate: string) => ({ verb, pathTemplate }) as unknown as RequestFact;
    const model = { requests: [fact("GET", "/ai/plugins/{id}"), fact("GET", "/v1/ai/plugins/{plugin_id}"), fact("POST", "/v1/blocks/query"), fact("POST", "/v2/search"), fact("GET", "/v2/search")] } as unknown as SdkModel;
    expect(withoutVersionedTwins(model).requests.map((item) => `${item.verb} ${item.pathTemplate}`)).toEqual(["GET /ai/plugins/{id}", "POST /v1/blocks/query", "POST /v2/search", "GET /v2/search"]);
  });
});
