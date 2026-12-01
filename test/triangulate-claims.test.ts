import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DocBlock, DocsModel, ExampleGroup, Lowered, PageKind } from "../src/docs/types.js";
import { openApi } from "../src/graph/lower.js";
import type { OperationKey } from "../src/match/key.js";
import type { ClaimSet } from "../src/read/claims/claim.js";
import type { ReadResult } from "../src/read/index.js";
import type { RequestFact, SdkModel } from "../src/read/model.js";
import { specView } from "../src/read/spec-view.js";
import {
  chooseReference,
  claimsFromDocs,
  claimsFromSpec,
  claimsFromSurface,
  claimsFromWire,
  referenceFromDocsModel,
  type ClaimKey,
  type LineageFacts,
} from "../src/triangulate/index.js";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/server.js";

const resend = openApi("test/fixtures/triangulate/resend-emails.yaml").graph;
const view = specView(resend);
const FACTS: LineageFacts = { built: {}, spec: { digest: resend.source.digest } };
const GET_EMAIL: OperationKey = "GET /emails/{email_id}";
const SEND: OperationKey = "POST /emails";

function values(keys: ClaimKey[]): Array<[string, string | undefined, unknown]> {
  return claimsFromSpec(view, [resend], keys, FACTS).map((row) => [row.aspect, row.name, row.value]);
}

describe("claimsFromSpec", () => {
  it("answers only the asked keys, from the view and the graph", () => {
    expect(
      values([
        { operation: GET_EMAIL, aspect: "operation" },
        { operation: GET_EMAIL, aspect: "method" },
        { operation: GET_EMAIL, aspect: "path" },
        { operation: GET_EMAIL, aspect: "status" },
        { operation: GET_EMAIL, aspect: "response-field", name: "scheduled_at" },
        { operation: GET_EMAIL, aspect: "response-field", name: "subject" },
        { operation: GET_EMAIL, aspect: "deprecated" },
        { operation: GET_EMAIL, aspect: "auth" },
        { operation: SEND, aspect: "body-field", name: "scheduled_at" },
        { operation: SEND, aspect: "body-field", name: "reply_to" },
        { operation: SEND, aspect: "required", name: "from" },
        { operation: SEND, aspect: "required", name: "scheduled_at" },
        { operation: SEND, aspect: "type", name: "to" },
        { operation: SEND, aspect: "type", name: "subject" },
        { operation: SEND, aspect: "query-param", name: "limit" },
      ]),
    ).toEqual([
      ["operation", undefined, true],
      ["method", undefined, "GET"],
      ["path", undefined, "/emails/{}"],
      ["status", undefined, 200],
      ["response-field", "scheduled_at", false],
      ["response-field", "subject", true],
      ["deprecated", undefined, false],
      ["auth", undefined, "none"],
      ["body-field", "scheduled_at", true],
      ["body-field", "reply_to", false],
      ["required", "from", true],
      ["required", "scheduled_at", false],
      ["type", "to", "array"],
      ["type", "subject", "string"],
      ["query-param", "limit", false],
    ]);
  });

  it("an operation the fully loaded spec lacks is false; other aspects of it are silent", () => {
    expect(values([{ operation: "GET /emails/{email_id}/events", aspect: "operation" }, { operation: "GET /emails/{email_id}/events", aspect: "status" }])).toEqual([["operation", undefined, false]]);
  });

  it("a surface's own key with other hole names still finds the operation", () => {
    expect(values([{ operation: "GET /emails/{id}", aspect: "operation" }])).toEqual([["operation", undefined, true]]);
  });

  it("claims carry the spec lineage and static-resolved evidence pointing into the spec", () => {
    const [row] = claimsFromSpec(view, [resend], [{ operation: GET_EMAIL, aspect: "response-field", name: "id" }], FACTS);
    expect(row).toMatchObject({ artifact: "spec", lineage: "spec", evidenceClass: "static-resolved", evidence: { source: "spec", anchor: expect.stringMatching(/^#/) } });
  });
});

function fact(verb: RequestFact["verb"], pathTemplate: string, extra: Partial<RequestFact> = {}): RequestFact {
  return {
    id: `rq_${verb}${pathTemplate}`,
    verb,
    pathTemplate,
    shape: `${verb} ${pathTemplate.replace(/\{[^}]*\}/g, "{}")}`,
    segments: [],
    prefixUnknown: false,
    query: [],
    body: [],
    paramsOpen: false,
    impl: "Emails.get",
    site: { file: "src/emails/emails.ts", line: 42 },
    via: [{ at: { file: "src/emails/emails.ts", line: 42 }, rule: "literal" }],
    provenance: { verb: "literal", path: "literal", params: "literal" },
    alternatives: 1,
    language: "ts",
    region: "emails",
    ...extra,
  };
}

const JUDGED = { model: { label: "resend-node" } } as unknown as ReadResult;

describe("claimsFromSurface", () => {
  it("maps PR 4 claims: sends, undocumented, verb and path differs, and a proven absence", () => {
    const set: ClaimSet = {
      surface: "resend-node",
      judged: true,
      claims: [
        { kind: "sends", surface: "resend-node", operationKey: SEND, facts: [fact("POST", "/emails", { body: ["from", "scheduled_at"], query: [] })], match: "exact" },
        { kind: "undocumented", surface: "resend-node", fact: fact("GET", "/emails/{id}/events") },
        { kind: "verbDiffers", surface: "resend-node", operationKey: GET_EMAIL, fact: fact("PUT", "/emails/{id}"), referenceVerbs: ["GET"] },
        { kind: "pathDiffers", surface: "resend-node", operationKey: GET_EMAIL, fact: fact("GET", "/email/{id}"), differs: "one-segment" },
        { kind: "absent", surface: "resend-node", operationKey: "DELETE /emails/{email_id}", proof: { region: "emails", regionClosed: true, witness: [], manifest: "none", graphShare: 0.93, proven: true } },
      ],
      unproven: [],
      skipped: [],
    };
    const rows = claimsFromSurface("sdk:resend-node", JUDGED, set, FACTS).map((row) => [row.operation, row.aspect, row.name, row.value, row.evidenceClass]);
    expect(rows).toEqual([
      [SEND, "operation", undefined, true, "static-resolved"],
      [SEND, "body-field", "from", true, "static-resolved"],
      [SEND, "body-field", "scheduled_at", true, "static-resolved"],
      ["GET /emails/{id}/events", "operation", undefined, true, "static-resolved"],
      [GET_EMAIL, "method", undefined, "PUT", "static-resolved"],
      [GET_EMAIL, "path", undefined, "/email/{}", "static-resolved"],
      ["DELETE /emails/{email_id}", "operation", undefined, false, "absence-proof"],
    ]);
  });

  it("a name guess, open params and an unjudged source say nothing", () => {
    const set: ClaimSet = {
      surface: "x",
      judged: true,
      claims: [
        { kind: "sends", surface: "x", operationKey: SEND, facts: [fact("POST", "/emails", { provenance: { verb: "name-guess", path: "literal" } })], match: "exact" },
        { kind: "sends", surface: "x", operationKey: GET_EMAIL, facts: [fact("GET", "/emails/{id}", { paramsOpen: true, query: ["expand"] })], match: "exact" },
      ],
      unproven: [],
      skipped: [],
    };
    expect(claimsFromSurface("sdk:x", JUDGED, set, FACTS).map((row) => [row.operation, row.aspect])).toEqual([[GET_EMAIL, "operation"]]);
    expect(claimsFromSurface("sdk:x", JUDGED, { ...set, judged: false }, FACTS)).toEqual([]);
  });

  it("takes the lineage of what the surface was built from", () => {
    const set: ClaimSet = { surface: "x", judged: true, claims: [{ kind: "sends", surface: "x", operationKey: SEND, facts: [fact("POST", "/emails")], match: "exact" }], unproven: [], skipped: [] };
    const facts: LineageFacts = { built: { "sdk:x": { fromSpec: resend.source.digest } }, spec: { digest: resend.source.digest } };
    expect(claimsFromSurface("sdk:x", JUDGED, set, facts)[0]!.lineage).toBe("spec");
  });
});

let blockCount = 0;
function block(page: string, lowered: Lowered[], kind: DocBlock["kind"] = "api"): DocBlock {
  blockCount += 1;
  return {
    id: `db_${String(blockCount).padStart(16, "0")}`,
    legacyId: `${page}:${blockCount}`,
    anchor: { page, headingPath: ["Retrieve email"], ordinal: blockCount, line: blockCount * 10, rendition: "md-twin" },
    lang: "bash",
    syntax: "curl",
    code: "",
    kind,
    hostClass: "api",
    holes: [],
    lowered,
    contract: { check: "auto", unknownKeys: [], source: "default" },
  };
}

function docsModel(groups: ExampleGroup[], pages: Array<{ url: string; kind: PageKind }>, complete = true): DocsModel {
  const blocks = groups.flatMap((group) => [...group.requests, ...group.responses]);
  return {
    schema: "lockstep.docs-model/v1",
    site: {
      schema: "lockstep.site/v1",
      origin: "https://resend.com",
      scope: "/docs",
      platform: "mintlify",
      fingerprint: [],
      robots: { fetched: true, disallowed: 0 },
      llms: { nested: [] },
      sitemaps: [],
      specs: [],
      pages: pages.map((page) => ({ ...page, foundBy: ["llms"] as Array<"llms"> })),
      budget: { maxPages: 2000, maxBytes: 400 * 1024 * 1024, wallMs: 1_200_000, perHostConcurrency: 4, minIntervalMs: 0 },
      skipped: [],
      complete,
    },
    groups,
    blocks,
    params: [],
    endpoints: [],
    extraction: [],
    apiHosts: ["api.resend.com"],
    stats: { pages: pages.length, blocks: blocks.length, apiRelevant: blocks.length, lowered: blocks.length, outOfScopeLanguage: 0, ms: 1 },
  };
}

const HAND = "https://resend.com/docs/api-reference/emails/retrieve-email";
const GENERATED = "https://resend.com/docs/reference/emails/get";

function wire(method: string, path: string, query: string[] = [], fields: string[] = []): Lowered {
  return {
    kind: "wire",
    method,
    path,
    query: query.map((name) => [name, { t: "lit", v: "1" }]),
    headers: [],
    ...(fields.length ? { body: { encoding: "json" as const, value: { t: "obj" as const, fields: fields.map((name): [string, { t: "lit"; v: string }] => [name, { t: "lit", v: "x" }]) }, fields } } : {}),
    via: "curl",
    span: { start: 0, end: 1 },
  };
}

function sample(fields: string[], partial = false, status?: number): Lowered {
  return { kind: "response", ...(status !== undefined ? { status } : {}), partial, value: { t: "obj", fields: fields.map((name) => [name, name === "scheduled_at" ? { t: "hole", hole: 0 } : { t: "lit", v: "x" }]) }, span: { start: 0, end: 1 } };
}

describe("claimsFromDocs", () => {
  it("reads bound groups: method, existence, params, response fields and status", () => {
    const group: ExampleGroup = { id: "g1", operation: GET_EMAIL, binding: [{ by: "url", confidence: "high" }], requests: [block(HAND, [wire("get", "/emails/{email_id}", ["expand"])])], responses: [block(HAND, [sample(["id", "scheduled_at"], false, 200)], "response-sample")], canGate: true };
    const rows = claimsFromDocs(docsModel([group], [{ url: HAND, kind: "reference-hand" }]), FACTS).map((row) => [row.aspect, row.name, row.value, row.lineage]);
    expect(rows).toEqual([
      ["method", undefined, "GET", "docs"],
      ["operation", undefined, true, "docs"],
      ["query-param", "expand", true, "docs"],
      ["status", undefined, 200, "docs"],
      ["response-field", "id", true, "docs"],
      ["response-field", "scheduled_at", true, "docs"],
    ]);
  });

  it("a wire call with another verb says only its verb; a weak binding speaks at static-lexical", () => {
    const group: ExampleGroup = { id: "g2", operation: GET_EMAIL, binding: [{ by: "adjacency", confidence: "low" }], requests: [block(HAND, [wire("POST", "/emails/{email_id}")])], responses: [], canGate: false };
    const rows = claimsFromDocs(docsModel([group], [{ url: HAND, kind: "reference-hand" }]), FACTS);
    expect(rows.map((row) => [row.aspect, row.value, row.evidenceClass])).toEqual([["method", "POST", "static-lexical"]]);
  });

  it("false only with a proof: a complete sample on a generated reference page, or coverage of the asked operations", () => {
    const generated: ExampleGroup = { id: "g3", operation: GET_EMAIL, binding: [{ by: "x-codeSamples", confidence: "certain" }], requests: [], responses: [block(GENERATED, [sample(["id", "subject"])], "response-sample")], canGate: true };
    const keys: ClaimKey[] = [
      { operation: GET_EMAIL, aspect: "response-field", name: "scheduled_at" },
      { operation: "DELETE /emails/{email_id}", aspect: "operation" },
    ];
    const facts: LineageFacts = { built: { docs: { fromSpec: resend.source.digest } }, spec: { digest: resend.source.digest } };
    const model = docsModel([generated], [{ url: GENERATED, kind: "reference-generated" }]);
    // One of two asked operations is documented: 0.5 is under the 0.8 coverage rule, so no operation is false.
    const rows = claimsFromDocs(model, facts, { keys }).filter((row) => row.value === false).map((row) => [row.operation, row.aspect, row.name, row.lineage]);
    expect(rows).toEqual([[GET_EMAIL, "response-field", "scheduled_at", "spec"]]);
    const covered = claimsFromDocs(model, facts, { keys, referenceCoverageMin: 0.5 }).filter((row) => row.aspect === "operation" && row.value === false);
    expect(covered.map((row) => [row.operation, row.evidenceClass])).toEqual([["DELETE /emails/{email_id}", "absence-proof"]]);
    expect(claimsFromDocs(docsModel([generated], [{ url: GENERATED, kind: "reference-generated" }], false), facts, { keys, referenceCoverageMin: 0.5 }).some((row) => row.aspect === "operation" && row.value === false)).toBe(false);
    // A partial sample, or a hand page, proves nothing absent.
    const partial: ExampleGroup = { ...generated, responses: [block(GENERATED, [sample(["id"], true)], "response-sample")] };
    expect(claimsFromDocs(docsModel([partial], [{ url: GENERATED, kind: "reference-generated" }]), facts, { keys }).some((row) => row.value === false)).toBe(false);
    const hand: ExampleGroup = { ...generated, responses: [block(HAND, [sample(["id"])], "response-sample")] };
    expect(claimsFromDocs(docsModel([hand], [{ url: HAND, kind: "reference-hand" }]), facts, { keys }).some((row) => row.value === false)).toBe(false);
  });
});

describe("claimsFromWire (recording server, real socket)", () => {
  let server: RecordingServer;
  beforeAll(async () => {
    server = await startRecordingServer({
      responder: (request) => {
        if (request.method === "GET" && request.path.startsWith("/emails/")) return { status: 200, body: { json: { id: "e1", scheduled_at: null, tags: [{ name: "a" }] } } };
        if (request.method === "PUT") return { status: 405 };
        if (request.method === "DELETE") return { status: 404 };
        return undefined;
      },
    });
  });
  afterAll(async () => server.close());

  it("success says exists, status and body fields; 405 says absent; 404 is silent", async () => {
    for (const method of ["GET", "PUT", "DELETE", "GET"]) await fetch(`${server.url}/emails/e1`, { method });
    const operation = (exchange: { request: { method: string } }): OperationKey => `${exchange.request.method} /emails/{email_id}` as OperationKey;
    const rows = claimsFromWire(server.exchanges(), { operation }).map((row) => [row.operation, row.aspect, row.name, row.value, row.evidenceClass]);
    expect(rows).toEqual([
      [GET_EMAIL, "operation", undefined, true, "executed-wire"],
      [GET_EMAIL, "response-field", "id", true, "executed-wire"],
      [GET_EMAIL, "response-field", "scheduled_at", true, "executed-wire"],
      [GET_EMAIL, "response-field", "tags", true, "executed-wire"],
      [GET_EMAIL, "response-field", "tags.name", true, "executed-wire"],
      ["PUT /emails/{email_id}", "operation", undefined, false, "executed-wire"],
      [GET_EMAIL, "status", undefined, 200, "executed-wire"],
    ]);
    expect(claimsFromWire(server.exchanges(), { operation })[0]!.evidence.exchange).toBe(0);
  });
});

describe("consensus", () => {
  const model = (label: string, facts: RequestFact[]): SdkModel => ({ label, kind: "sdk", requests: facts, graphShare: 1, abstain: undefined }) as unknown as SdkModel;

  it("a given spec is the reference", () => {
    const choice = chooseReference({ spec: view, models: [] });
    expect(choice.reference?.kind).toBe("spec");
  });

  it("no spec, thin docs, one SDK: no reference, and the reason says so", () => {
    const group: ExampleGroup = { id: "g", operation: GET_EMAIL, binding: [{ by: "url", confidence: "high" }], requests: [block(HAND, [wire("GET", "/emails/{email_id}")])], responses: [], canGate: true };
    const choice = chooseReference({ docs: docsModel([group], [{ url: HAND, kind: "reference-hand" }]), models: [] });
    expect(choice.reference).toBeUndefined();
    expect(choice.why).toContain("fewer than 20");
  });

  it("referenceFromDocsModel goes through PR 4's referenceFromDocs: one row per verb and shape", () => {
    const groups: ExampleGroup[] = [
      { id: "a", operation: GET_EMAIL, binding: [{ by: "url", confidence: "high" }], requests: [block(HAND, [wire("GET", "/emails/{email_id}", ["expand"])])], responses: [], canGate: true },
      { id: "b", operation: SEND, binding: [{ by: "url", confidence: "high" }], requests: [block(HAND, [wire("POST", "https://api.resend.com/emails", [], ["from"])])], responses: [], canGate: true },
    ];
    const reference = referenceFromDocsModel(docsModel(groups, [{ url: HAND, kind: "reference-hand" }]));
    expect(reference.kind).toBe("docs-derived");
    if (reference.kind !== "docs-derived") return;
    expect(reference.operations.map((row) => row.key).sort()).toEqual([GET_EMAIL, SEND]);
  });

  it("two judged SDKs that agree give an sdk-consensus reference", () => {
    const facts = [fact("GET", "/emails/{id}")];
    const choice = chooseReference({ models: [model("a", facts), model("b", facts)] });
    expect(choice.reference?.kind).toBe("sdk-consensus");
  });
});
