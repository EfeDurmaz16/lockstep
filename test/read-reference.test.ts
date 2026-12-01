import { describe, expect, it } from "vitest";
import { matchTemplate } from "../src/match/template.js";
import { requestId, type AbstainReason, type Provenance, type RequestFact, type SdkModel } from "../src/read/model.js";
import { referenceBasePaths, referenceFromConsensus, referenceOperations, referenceTable } from "../src/read/reference.js";

function fact(verb: RequestFact["verb"], path: string, provenance: { verb: Provenance; path: Provenance } = { verb: "literal", path: "literal" }, operationId?: string): RequestFact {
  const site = { file: "src/client.ts", line: path.length };
  const shape = `${verb} ${path.replace(/\{[^}]*\}/g, "{}")}`;
  return {
    id: requestId({ site, verb, shape, impl: path }),
    verb,
    pathTemplate: path,
    shape,
    segments: [],
    prefixUnknown: false,
    ...(operationId ? { operationId } : {}),
    query: [],
    body: [],
    paramsOpen: true,
    impl: path,
    site,
    via: [{ at: site, rule: "test" }],
    provenance,
    alternatives: 1,
    language: "ts",
    region: "x",
  };
}

function source(label: string, requests: RequestFact[], abstain?: AbstainReason): SdkModel {
  return {
    schema: "lockstep.sdk-model/v1",
    source: label,
    label,
    kind: "sdk",
    languages: ["ts"],
    requests,
    methods: [],
    unread: [],
    skipped: [],
    regions: [],
    graphShare: abstain ? 0.2 : 1,
    sites: { graph: requests.length, package: requests.length, witnessedUnread: 0 },
    ...(abstain ? { abstain } : {}),
    producers: ["legacy-extractor"],
    stats: { files: 1, bytes: 1, ms: 1 },
    notes: [],
  };
}

const keys = (reference: ReturnType<typeof referenceFromConsensus>): string[] => referenceOperations(reference).map((operation) => operation.key);

describe("referenceFromConsensus", () => {
  it("keeps an operation two judged sources send, by verb and hole shape, and drops one only a single source sends", () => {
    const node = source("node", [fact("GET", "/v1/customers/{id}"), fact("POST", "/v1/customers"), fact("DELETE", "/v1/customers/{id}"), fact("GET", "/v1/customers/{id}")]);
    const python = source("python", [fact("GET", "/v1/customers/{customer_id}"), fact("POST", "/v1/Customers")]);
    const reference = referenceFromConsensus([node, python]);
    expect(reference).toMatchObject({ kind: "sdk-consensus", quorum: 2, members: ["node", "python"] });
    expect(keys(reference)).toEqual(["GET /v1/customers/{id}", "POST /v1/customers"]);
    const first = referenceOperations(reference)[0]!;
    expect(first).toMatchObject({ method: "GET", path: "/v1/customers/{id}", deprecated: false, source: { file: "node:src/client.ts" } });
    expect(first.queryParams).toBeUndefined();
    expect(referenceBasePaths(reference)).toEqual([]);
    const match = matchTemplate(referenceTable(reference), "POST", "/v1/customers")[0];
    expect(match?.kind).toBe("exact");
    // One source sending an operation twice is still one vote.
    expect(keys(referenceFromConsensus([node, source("go", [])]))).toEqual([]);
  });

  it("counts no vote from a source that is not judged", () => {
    const abstain: AbstainReason = { code: "call-style-unread", detail: "2 of 10 sites read", evidence: [] };
    const node = source("node", [fact("GET", "/v1/charges"), fact("POST", "/v1/refunds")]);
    const ruby = source("ruby", [fact("GET", "/v1/charges"), fact("POST", "/v1/refunds")], abstain);
    const reference = referenceFromConsensus([node, ruby]);
    expect(keys(reference)).toEqual([]);
    expect(reference).toMatchObject({ members: ["node"] });
    expect(keys(referenceFromConsensus([node, ruby, source("go", [fact("GET", "/v1/charges")])]))).toEqual(["GET /v1/charges"]);
  });

  it("never counts a fact with a name-guess field as a vote", () => {
    const node = source("node", [fact("GET", "/v1/charges"), fact("GET", "/v1/payouts", { verb: "name-guess", path: "literal" })]);
    const python = source("python", [fact("GET", "/v1/charges"), fact("GET", "/v1/payouts", { verb: "literal", path: "name-guess" })]);
    expect(keys(referenceFromConsensus([node, python]))).toEqual(["GET /v1/charges"]);
  });

  it("takes the rows of one judged source's answer key without a second vote", () => {
    const generated = source("node", [fact("GET", "/v1/charges"), fact("POST", "/v1/terminal/readers", { verb: "manifest", path: "manifest" }, "createReader")]);
    const other = source("python", [fact("GET", "/v1/charges")]);
    const reference = referenceFromConsensus([generated, other]);
    expect(keys(reference)).toEqual(["GET /v1/charges", "POST /v1/terminal/readers"]);
    expect(referenceOperations(reference)[1]).toMatchObject({ operationId: "createReader" });
    const abstain: AbstainReason = { code: "timeout", detail: "60 s", evidence: [] };
    expect(keys(referenceFromConsensus([source("node", generated.requests, abstain), other]))).toEqual([]);
  });

  it("takes a quorum from the caller, never below one", () => {
    const node = source("node", [fact("GET", "/v1/charges"), fact("GET", "/v1/payouts")]);
    const python = source("python", [fact("GET", "/v1/charges")]);
    const go = source("go", [fact("GET", "/v1/charges"), fact("GET", "/v1/payouts")]);
    expect(keys(referenceFromConsensus([node, python, go], 3))).toEqual(["GET /v1/charges"]);
    expect(referenceFromConsensus([node, python, go], 3)).toMatchObject({ quorum: 3 });
    expect(referenceFromConsensus([node], 0)).toMatchObject({ quorum: 1 });
    expect(keys(referenceFromConsensus([node], 0))).toEqual(["GET /v1/charges", "GET /v1/payouts"]);
    expect(referenceFromConsensus([])).toEqual({ kind: "sdk-consensus", operations: [], quorum: 2, members: [] });
  });
});
