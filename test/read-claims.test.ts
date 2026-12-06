// Claims with provenance and absence that needs a proof (design 2.8, 4.3, 4.4). The resend-go,
// openai npm and stripe-python cases of understand-readers.md R6 as small synthetic fixtures, plus
// hand-built models for the rules no fixture shape isolates.
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
// The fleet adapter the bench reads (the old src/findings/legacy/fleet.ts, moved there in PR 10): on a row with no
// kernels it makes the code and kind the routes/fleet.ts view gave, which claimToFinding must keep.
import { fromFleetJson } from "../bench/truth/tools/fleet-json.js";
import { routeShape, type HttpVerb } from "../src/match/route.js";
import { precisionOf } from "../src/read/calibrate.js";
import { assemble, regionOf } from "../src/read/assemble.js";
import { proveAbsence } from "../src/read/claims/absence.js";
import { claimsFor, referenceCovers, type ClaimSet, type RequestClaim } from "../src/read/claims/claim.js";
import { claimToFinding, notJudgedFinding, sourceLines } from "../src/read/claims/findings.js";
import { indexWitness, type LiteralHit } from "../src/read/claims/witness.js";
import { readSdk, type ReadResult } from "../src/read/index.js";
import type { AnswerKey } from "../src/read/inputs.js";
import { requestId, type RequestFact, type SdkModel, type UnreadSite } from "../src/read/model.js";
import { referenceFromDocs, referenceFromSpec, referenceOperations, type ReferenceModel } from "../src/read/reference.js";
import { loadSpecView } from "../src/read/spec-view.js";

const DIR = resolve("test/fixtures/read/claims");
const spec = (file: string): ReferenceModel => referenceFromSpec(loadSpecView([resolve(DIR, file)]));
const kinds = (set: ClaimSet, kind: RequestClaim["kind"]): string[] =>
  set.claims.filter((claim) => claim.kind === kind).map((claim) => ("operationKey" in claim ? claim.operationKey : claim.fact.shape)).sort();
type Claimed = Exclude<RequestClaim, { kind: "sends" }>;
const only = <K extends Claimed["kind"]>(set: ClaimSet, kind: K): Extract<Claimed, { kind: K }> => {
  const found = set.claims.filter((claim): claim is Extract<Claimed, { kind: K }> => claim.kind === kind);
  expect(found, kind).toHaveLength(1);
  return found[0]!;
};

// ---- hand-built models: facts of one producer, assembled the way readSdk assembles them ----
let line = 0;
function fact(verb: HttpVerb, path: string, extra: Partial<RequestFact> = {}): RequestFact {
  line += 1;
  const site = extra.site ?? { file: "charges.py", line };
  const impl = extra.impl ?? `Charges.m${line}`;
  const shape = routeShape(verb, path);
  return {
    id: requestId({ site, verb, shape, impl }),
    verb,
    pathTemplate: path,
    shape,
    segments: [],
    prefixUnknown: false,
    query: [],
    body: [],
    paramsOpen: false,
    impl,
    site,
    via: [{ at: site, rule: "test" }],
    provenance: { verb: "literal", path: "literal" },
    alternatives: 1,
    language: "python",
    region: regionOf(path, site),
    ...extra,
  };
}
function readOf(requests: RequestFact[], options: { unread?: UnreadSite[]; hits?: LiteralHit[]; model?: Partial<SdkModel> } = {}): ReadResult {
  const witness = indexWitness({ hits: options.hits ?? [], pathLike: [] });
  const model = assemble(
    { source: "hand", label: "charges-sdk", kind: "sdk", languages: ["python"] },
    [{ producer: "legacy-extractor", requests, unread: options.unread ?? [] }],
    { files: [], skipped: [], witness, answerKeys: [], otherLanguages: {}, ms: 0 },
  );
  return { model: { ...model, stats: { ...model.stats, files: 12 }, ...options.model }, witness };
}
const charges = (): RequestFact[] => [fact("GET", "/v1/charges"), fact("POST", "/v1/charges"), fact("GET", "/v1/charges/{id}"), fact("POST", "/v1/charges/{id}")];

describe("resend-go: a helper the reader does not follow, and two true absences", async () => {
  const read = await readSdk(resolve(DIR, "resend-go"));
  const set = claimsFor(read, spec("resend-go.yaml"));

  it("is judged and sends the eight operations it reads", () => {
    expect(set.judged).toBe(true);
    expect(read.model.graphShare).toBeGreaterThanOrEqual(0.8);
    expect(kinds(set, "sends")).toHaveLength(8);
  });

  it("proves the two absences no literal names, in a region nothing is left unread in", () => {
    expect(kinds(set, "absent")).toEqual(["GET /audiences", "POST /audiences"]);
    const absent = set.claims.find((claim) => claim.kind === "absent")!;
    expect(absent.kind === "absent" && absent.proof).toMatchObject({ region: "audiences", regionClosed: true, witness: [], manifest: "none", proven: true });
  });

  it("does not confirm the absence of a route a string literal names, though no request for it was read", () => {
    expect(set.unproven.map((row) => `${row.operationKey} ${row.proof.failed}`)).toEqual(["GET /emails/{email_id}/attachments witness"]);
    expect(set.unproven[0]!.proof.witness.map((hit) => hit.text)).toEqual(["emails/%s/attachments"]);
    expect(kinds(set, "verbDiffers")).toEqual([]);
  });

  it("skips a deprecated operation unless asked, and then proves its absence like any other", () => {
    expect(set.skipped).toEqual([{ operationKey: "GET /emails/{email_id}/legacy", reason: "deprecated in the reference" }]);
    expect(kinds(claimsFor(read, spec("resend-go.yaml"), { includeDeprecated: true }), "absent")).toContain("GET /emails/{email_id}/legacy");
  });

  it("gives a high missing-in-sdk finding on a spec, with the fleet adapter's code and kind", () => {
    const reference = spec("resend-go.yaml");
    const absent = set.claims.find((claim): claim is Extract<RequestClaim, { kind: "absent" }> => claim.kind === "absent" && claim.operationKey === "GET /audiences")!;
    const finding = claimToFinding(absent, { tool: "fleet", subject: "sdk:resendlike", reference, model: read.model });
    expect(finding).toMatchObject({ kind: "missing-in-sdk", blame: "sdk", evidenceClass: "absence-proof", severity: "high", confidence: "high", operationKey: "GET /audiences" });
    expect(finding.claim).toBe("example.test/resendlike sends no request for GET /audiences: nothing in the audiences region was read or left unread, and no string in 3 files names these segments.");
    expect(finding.evidence[0]!.excerpt).toMatch(/no literal in 3 files names audiences/);
    const legacy = fromFleetJson({ schema: "lockstep.fleet/v1", findings: [{ kind: "missing-in-sdk", title: "x", surfaces: ["sdk:resendlike"] }] })[0]!;
    expect(finding.code).toBe(legacy.code);
    expect(finding.kind).toBe(legacy.kind);
    expect(precisionOf(finding)).toBeUndefined();
  });
});

describe("openai npm: list methods the reader cannot follow", async () => {
  const read = await readSdk(resolve(DIR, "openai-js"));
  const set = claimsFor(read, spec("openai.yaml"));

  it("never makes a claim from a call it could not follow, and never calls its operation absent", () => {
    // getAPIList is not defined by the client class: each list call is an unread site with its path, never a fact.
    expect(read.model.requests.filter((fact) => fact.provenance.verb === "name-guess" || fact.provenance.path === "name-guess")).toEqual([]);
    expect(read.model.unread.filter((site) => site.callee.endsWith("getAPIList")).map((site) => `${site.reason} ${site.pathPrefix}`).sort()).toEqual(["unresolved-callee /batches", "unresolved-callee /files", "unresolved-callee /models"]);
    expect(set.unproven.map((row) => `${row.operationKey} ${row.proof.failed}`).sort()).toEqual(["GET /batches region-open", "GET /files region-open", "GET /models region-open"]);
    expect(kinds(set, "verbDiffers")).toEqual([]);
    expect(kinds(set, "undocumented")).toEqual([]);
    expect(kinds(set, "sends")).toHaveLength(13);
  });

  it("still proves an absence in a region nothing touches", () => {
    expect(kinds(set, "absent")).toEqual(["GET /fine_tuning/jobs"]);
  });

  it("drops a name-guessed fact before matching, even one that would differ by verb or be undocumented", () => {
    const guessed = fact("DELETE", "/v1/charges", { provenance: { verb: "name-guess", path: "literal" } });
    const stray = fact("GET", "/v1/disputes", { provenance: { verb: "literal", path: "name-guess" } });
    const hand = claimsFor(readOf([...charges(), guessed, stray]), spec("charges.yaml"));
    expect(hand.claims.some((claim) => ("fact" in claim && (claim.fact === guessed || claim.fact === stray)) || ("facts" in claim && claim.facts.includes(guessed)))).toBe(false);
  });
});

describe("stripe-python: a package read at a small share", () => {
  const notJudged = readOf(charges(), {
    unread: Array.from({ length: 6 }, (_, index) => ({ site: { file: "api.py", line: index + 1 }, callee: "_request", impl: "Api.call", reason: "dynamic-path" as const, snippet: "self._request(method, url)", language: "python" as const, region: "file:api.py" })),
    model: { abstain: { code: "call-style-unread", detail: "4 of 10 sites read, under the 0.8 bar", evidence: [{ file: "api.py", line: 1 }] } },
  });

  it("makes no claim at all about a source that is not judged", () => {
    expect(claimsFor(notJudged, spec("charges.yaml"))).toEqual({ surface: "charges-sdk", judged: false, abstain: notJudged.model.abstain, claims: [], unproven: [], skipped: [] });
    const finding = notJudgedFinding(notJudged.model, { tool: "adapt", subject: "sdk:charges-sdk" });
    expect(finding).toMatchObject({ code: "LS-ADAPT-NOT-JUDGED", kind: "not-judged", blame: "input", evidenceClass: "inferred", severity: "info", confidence: "certain" });
    expect(finding.claim).toBe("charges-sdk is not judged: 4 of 10 sites read, under the 0.8 bar (call-style-unread).");
  });

  it("gives no absent claim under 0.8 graph share without an answer key read at 0.9, whatever else holds", () => {
    // A model that skipped the judgment: graph share 0.5, every region closed, no literal anywhere.
    const low = readOf(charges(), { model: { graphShare: 0.5 } });
    const set = claimsFor(low, spec("charges.yaml"));
    expect(kinds(set, "absent")).toEqual([]);
    expect(set.unproven.map((row) => row.proof.failed)).toEqual(["graph-share", "graph-share"]);
    const keyed = readOf(charges(), { model: { graphShare: 0.5, answerKeyRecall: 0.85, answerKey: { kind: "endpoint-table", source: "routes.json", operations: 20, matched: 17, extra: 0, recall: 0.85 } } });
    expect(proveAbsence(keyed, { method: "GET", path: "/v1/refunds" }, { basePaths: ["/v1"], answerKeys: [] }).failed).toBe("graph-share");
  });

  it("lets an answer key read at 0.9 stand for the graph share only when the key omits the operation", () => {
    const answerKey = { kind: "endpoint-table" as const, source: "routes.json", operations: 5, matched: 5, extra: 0, recall: 1 };
    const keyed = readOf(charges(), { model: { graphShare: 0.5, answerKeyRecall: 1, answerKey } });
    const rows: AnswerKey = { kind: "endpoint-table", source: "routes.json", operations: [{ verb: "GET", path: "/v1/charges" }, { verb: "GET", path: "/v1/refunds" }] };
    expect(proveAbsence(keyed, { method: "GET", path: "/v1/payouts" }, { basePaths: ["/v1"], answerKeys: [rows] })).toMatchObject({ proven: true, manifest: "omits-it" });
    expect(proveAbsence(keyed, { method: "GET", path: "/v1/refunds" }, { basePaths: ["/v1"], answerKeys: [rows] })).toMatchObject({ proven: false, failed: "manifest-lists-it", manifest: "lists-it" });
    // The model found a key but its rows were not given: nothing can be proven against it.
    expect(proveAbsence(keyed, { method: "GET", path: "/v1/payouts" }, { basePaths: ["/v1"] })).toMatchObject({ proven: false, failed: "manifest-lists-it" });
  });

  it("never lets a count-only key (a stats file) stand for the graph share, and never reads it as omitting an operation", () => {
    // together-py: 195 distinct routes filled a .stats.yml count of 179 at graph share 0.68, and every spec
    // operation it lacked became a proven absence. A count says how many, never which.
    const answerKey = { kind: "stats-file" as const, source: ".stats.yml", operations: 4, matched: 4, extra: 0, recall: 1, countOnly: true as const };
    const stats: AnswerKey = { kind: "stats-file", source: ".stats.yml", operations: [], count: 4 };
    const low = readOf(charges(), { model: { graphShare: 0.5, answerKeyRecall: 1, answerKey } });
    expect(proveAbsence(low, { method: "GET", path: "/v1/payouts" }, { basePaths: ["/v1"], answerKeys: [stats] })).toMatchObject({ proven: false, failed: "graph-share" });
    const read = readOf(charges(), { model: { graphShare: 0.9, answerKeyRecall: 1, answerKey } });
    expect(proveAbsence(read, { method: "GET", path: "/v1/payouts" }, { basePaths: ["/v1"], answerKeys: [stats] })).toMatchObject({ proven: true, manifest: "none" });
    expect(proveAbsence(read, { method: "GET", path: "/v1/payouts" }, { basePaths: ["/v1"] })).toMatchObject({ proven: true, manifest: "none" });
  });
});

describe("absence proof: region and witness", () => {
  const reference = spec("charges.yaml");

  it("keeps every region open while any file was skipped", () => {
    const read = readOf(charges(), { model: { graphShare: 1, skipped: [{ file: "vendor/huge.py", bytes: 9_000_000, reason: "too-large" as const }] } });
    expect(proveAbsence(read, { method: "GET", path: "/v1/payouts" }, { basePaths: ["/v1"], others: referenceOperations(reference) })).toMatchObject({ regionClosed: false, failed: "region-open" });
  });

  it("proves nothing on a source that is not judged, even with every other part of the proof in place", () => {
    const read = readOf(charges(), { model: { graphShare: 1, abstain: { code: "timeout", detail: "the read did not finish within 60 s", evidence: [] } } });
    expect(proveAbsence(read, { method: "GET", path: "/v1/payouts" }, { basePaths: ["/v1"], others: referenceOperations(reference) })).toMatchObject({ regionClosed: true, proven: false, failed: "not-judged" });
  });

  it("keeps a region open while an unread site with no known path sits in a file that holds its facts", () => {
    const blind: UnreadSite = { site: { file: "charges.py", line: 900 }, callee: "_request", impl: "Charges.x", reason: "dynamic-path", snippet: "self._request(verb, url)", language: "python", region: "file:charges.py" };
    const read = readOf([...charges(), fact("GET", "/v1/refunds/{id}", { site: { file: "charges.py", line: 901 } })], { unread: [blind], model: { graphShare: 0.9 } });
    expect(proveAbsence(read, { method: "GET", path: "/v1/refunds" }, { basePaths: ["/v1"], others: referenceOperations(reference) })).toMatchObject({ region: "refunds", regionClosed: false, failed: "region-open" });
  });

  it("does not count the path literal of a fact that sends another operation as a witness", () => {
    const others = referenceOperations(reference);
    // Line 500 sends GET /v1/charges/{id}, a reference operation: its literal is its own path, not DELETE's.
    // Line 510 sends a route the reference lacks and that is nothing like DELETE /v1/charges/{id}: also its own path.
    // other.py:3 is on no fact's line: it witnesses GET /v1/payouts.
    const sendsCharges = fact("GET", "/v1/charges/{id}", { site: { file: "charges.py", line: 500 } });
    const captures = fact("POST", "/v1/charges/{id}/capture", { site: { file: "charges.py", line: 510 } });
    const hits = [
      { at: { file: "charges.py", line: 500 }, text: "/v1/charges/{}" },
      { at: { file: "charges.py", line: 510 }, text: "/v1/charges/{}/capture" },
      { at: { file: "other.py", line: 3 }, text: "payouts/{}" },
    ];
    const read = readOf([...charges(), sendsCharges, captures], { hits });
    expect(proveAbsence(read, { method: "DELETE", path: "/v1/charges/{id}" }, { basePaths: ["/v1"], others })).toMatchObject({ proven: true, witness: [] });
    expect(proveAbsence(read, { method: "GET", path: "/v1/payouts" }, { basePaths: ["/v1"], others })).toMatchObject({ proven: false, failed: "witness" });
  });

  it("keeps the literal of a fact that sends the operation's path with another verb and no reference operation", () => {
    // PATCH /v1/refunds is not in the reference; it is GET /v1/refunds with another verb. That is a verb to look
    // at, never an absence.
    const patch = fact("PATCH", "/v1/refunds", { site: { file: "refunds.py", line: 7 } });
    const read = readOf([...charges(), patch], { hits: [{ at: { file: "refunds.py", line: 7 }, text: "/v1/refunds" }] });
    expect(proveAbsence(read, { method: "GET", path: "/v1/refunds" }, { basePaths: ["/v1"], others: referenceOperations(reference) })).toMatchObject({ proven: false, failed: "witness" });
  });
});

describe("claims that differ, and undocumented routes", () => {
  const reference = spec("charges.yaml");

  it("calls a wrong verb drift only when no method sends the reference verb there", () => {
    const read = readOf([fact("GET", "/v1/charges"), fact("POST", "/v1/charges"), fact("DELETE", "/v1/charges/{id}", { impl: "Charges.remove" })]);
    const claim = only(claimsFor(read, reference), "verbDiffers");
    expect(claim).toMatchObject({ operationKey: "GET /charges/{id}", referenceVerbs: ["GET", "POST"] });
    const finding = claimToFinding(claim, { tool: "routes", subject: "sdk:charges-sdk", reference, model: read.model });
    expect(finding).toMatchObject({ code: "LS-ROUTES-VERB-DRIFT", kind: "verb-drift", blame: "sdk", evidenceClass: "static-resolved", severity: "high", confidence: "high", anchors: ["verb:DELETE"] });
    expect(finding.claim).toBe("charges-sdk sends DELETE /v1/charges/{id} where the spec declares GET or POST (GET /charges/{id}).");
    // The same method sends POST on another branch: alternatives, not a disagreement.
    const branches = claimsFor(readOf([fact("PUT", "/v1/charges/{id}", { impl: "Charges.save" }), fact("POST", "/v1/charges/{id}", { impl: "Charges.save" })]), reference);
    expect(kinds(branches, "verbDiffers")).toEqual([]);
    // Another method sends the reference verb: the extra verb is an undocumented route, not drift.
    const extra = claimsFor(readOf([...charges(), fact("DELETE", "/v1/charges/{id}", { impl: "Charges.remove" })]), reference);
    expect(kinds(extra, "verbDiffers")).toEqual([]);
    expect(kinds(extra, "undocumented")).toEqual(["DELETE /v1/charges/{}"]);
  });

  it("pairs a verb drift only with an operation whose segments line up, hole with hole and literal with literal", () => {
    // DELETE /v1/{kind}/search reaches GET /charges/{id} only by a hole for "charges" and "search" for a hole:
    // that is another route, so it is undocumented, and GET /charges/{id} is not spoken for by it.
    // OLD: verbDiffers on GET /charges/{id}.
    const read = readOf([fact("GET", "/v1/charges"), fact("POST", "/v1/charges"), fact("DELETE", "/v1/{kind}/search", { impl: "Search.remove" })]);
    const set = claimsFor(read, reference);
    expect(kinds(set, "verbDiffers")).toEqual([]);
    expect(kinds(set, "undocumented")).toEqual(["DELETE /v1/{}/search"]);
    expect([...set.unproven.map((row): string => row.operationKey), ...kinds(set, "absent")]).toContain("GET /charges/{id}");
  });

  it("calls a nearby path drift only when the reference operation has no sending fact", () => {
    const set = claimsFor(readOf([fact("GET", "/v1/charges"), fact("POST", "/v1/charges"), fact("GET", "/v1/charges/{id}"), fact("GET", "/v1/api/refunds")]), reference);
    expect(only(set, "pathDiffers")).toMatchObject({ operationKey: "GET /refunds", differs: "prefix" });
    expect(claimToFinding(only(set, "pathDiffers"), { tool: "fleet", subject: "sdk:charges-sdk", reference })).toMatchObject({ code: "LS-FLEET-PREFIX-DRIFT", kind: "prefix-drift", severity: "medium" });
    expect(kinds(set, "absent")).not.toContain("GET /refunds");
    const sent = claimsFor(readOf([...charges(), fact("GET", "/v1/refunds"), fact("GET", "/v1/api/refunds")]), reference);
    expect(kinds(sent, "pathDiffers")).toEqual([]);
  });

  it("allows undocumented only when the reference covers what the sources send, and never for an unknown prefix", () => {
    const facts = [...charges(), fact("GET", "/v1/disputes"), fact("GET", "/{tenant}/x", { prefixUnknown: true })];
    const onSpec = claimsFor(readOf(facts), reference);
    expect(kinds(onSpec, "undocumented")).toEqual(["GET /v1/disputes"]);
    const finding = claimToFinding(only(onSpec, "undocumented"), { tool: "fleet", subject: "sdk:charges-sdk", reference });
    expect(finding).toMatchObject({ code: "LS-FLEET-SDK-ONLY", kind: "sdk-only", blame: "spec", severity: "low", operationKey: "GET /v1/disputes" });
    // One docs page naming one route does not cover six request shapes.
    const thin = referenceFromDocs({ source: "docs", filesRead: 1, hosts: [], notes: [], endpoints: [{ verb: "GET", path: "/v1/charges", shape: "GET /v1/charges", query: [], body: [], file: "index.md", line: 3 } as never] });
    expect(referenceCovers(thin, [readOf(facts).model])).toBe(false);
    expect(kinds(claimsFor(readOf(facts), thin), "undocumented")).toEqual([]);
    const docs = referenceFromDocs({
      source: "docs",
      filesRead: 3,
      hosts: [],
      notes: [],
      endpoints: (["GET /v1/charges", "POST /v1/charges", "GET /v1/charges/{id}", "POST /v1/charges/{id}", "GET /v1/refunds"] as const).map((key, index) => {
        const [verb, path] = key.split(" ") as [HttpVerb, string];
        return { verb, path, shape: routeShape(verb, path), query: [], body: [], file: "api.md", line: index + 1 } as never;
      }),
    });
    const covered = claimsFor(readOf(facts), docs);
    expect(kinds(covered, "undocumented")).toEqual(["GET /v1/disputes"]);
    expect(claimToFinding(only(covered, "undocumented"), { tool: "fleet", subject: "sdk:charges-sdk", reference: docs })).toMatchObject({ kind: "undocumented", blame: "docs", subject: "docs", anchors: ["seen-in:sdk:charges-sdk"] });
  });

  it("compares parameter names only when every fact's lists were read as written", () => {
    const listed = (provenance: RequestFact["provenance"]["params"], extra: Partial<RequestFact> = {}) =>
      readOf([fact("GET", "/v1/charges", { query: ["limit", "expand"], provenance: { verb: "literal", path: "literal", ...(provenance ? { params: provenance } : {}) }, ...extra }), fact("POST", "/v1/charges")]);
    const set = claimsFor(listed("literal"), reference);
    expect(only(set, "paramDiffers")).toMatchObject({ operationKey: "GET /charges", where: "query", extra: ["expand"], missing: ["starting_after"] });
    const finding = claimToFinding(only(set, "paramDiffers"), { tool: "fleet", subject: "sdk:charges-sdk", reference });
    expect(finding).toMatchObject({ code: "LS-FLEET-PARAM-DRIFT", kind: "param-drift", severity: "medium", anchors: ["query:expand", "query:starting_after"] });
    expect(kinds(claimsFor(listed("local"), reference), "paramDiffers")).toEqual([]);
    expect(kinds(claimsFor(listed(undefined), reference), "paramDiffers")).toEqual([]);
    expect(kinds(claimsFor(listed("literal", { paramsOpen: true }), reference), "paramDiffers")).toEqual([]);
    // Names the source never sends, alone, are not drift: most query parameters are optional.
    const subset = readOf([fact("GET", "/v1/charges", { query: ["limit"], provenance: { verb: "literal", path: "literal", params: "literal" } })]);
    expect(kinds(claimsFor(subset, reference), "paramDiffers")).toEqual([]);
  });
});

describe("finding evidence", () => {
  it("carries one row per fact site with the source line, and one per reference row", async () => {
    const reference = spec("resend-go.yaml");
    const root = resolve(DIR, "resend-go");
    const read = await readSdk(root);
    const get = read.model.requests.find((fact) => fact.shape === "GET /emails/{}")!;
    const claim: RequestClaim = { kind: "verbDiffers", surface: "resendlike", operationKey: "POST /emails/{email_id}/cancel", fact: get, referenceVerbs: ["POST"] };
    const finding = claimToFinding(claim, { tool: "routes", subject: "sdk:resendlike", reference, model: read.model, excerpt: sourceLines(root) });
    expect(finding.evidence).toHaveLength(2);
    expect(finding.evidence[0]).toMatchObject({ source: "sdk:resendlike", file: "emails.go", line: get.site.line, excerpt: '_, err := s.client.NewRequest(ctx, http.MethodGet, "emails/"+id, nil)' });
    expect(finding.evidence[1]).toMatchObject({ source: "spec", anchor: "cancelEmail", excerpt: "POST /emails/{email_id}/cancel (cancelEmail)" });
    expect(finding.fingerprint).toMatch(/^lsf_[0-9a-f]{16}$/);
  });
});
