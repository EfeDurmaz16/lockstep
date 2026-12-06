// The intentional-omission prior (design PR 10 section 4.3): one case per reason, the lag exception, and the markers.
import { beforeAll, describe, expect, it } from "vitest";
import type { OrgFact } from "../src/org/facts.js";
import type { AnnotationFile } from "../src/org/judged/annotations.js";
import { omissionRulingFor, specMarkers } from "../src/org/judged/omission.js";
import { PROBES } from "../src/org/judged/probes.js";
import type { FamilyReference } from "../src/org/judged/reference.js";
import { adapter } from "../src/org/judged/sources/reader.js";
import type { SurfaceRead } from "../src/org/judged/sources/reader.js";
import type { Candidate } from "../src/org/judged/types.js";
import { harborContext } from "./fixtures/org-judged/core/harbor.js";

let candidates: Candidate[];
let reads: Map<string, SurfaceRead>;
let reference: FamilyReference;

beforeAll(async () => {
  const built = await harborContext();
  reads = built.reads;
  reference = built.reference;
  candidates = (await adapter(built.context, PROBES[0]!)).candidates;
}, 60_000);

function missing(surface: string, key: string): Candidate {
  const found = candidates.find((candidate) => candidate.surface === surface && candidate.operationKey === key && candidate.finding.kind === "missing-in-sdk");
  if (!found) throw new Error(`no missing-in-sdk candidate for ${surface} ${key}`);
  return found;
}

const ruling = (candidate: Candidate, extra: { annotations?: AnnotationFile; facts?: OrgFact[]; siblings?: ReadonlyMap<string, SurfaceRead>; familySdks?: string[] } = {}) =>
  omissionRulingFor(candidate, { reference, siblings: extra.siblings ?? reads, facts: extra.facts ?? [], ...(extra.annotations ? { annotations: extra.annotations } : {}), ...(extra.familySdks ? { familySdks: extra.familySdks } : {}) });

/** The two judged Harbor SDKs, without the opaque one the reader cannot judge. */
const judgedPair = (): Map<string, SurfaceRead> => new Map([...reads].filter(([surface]) => surface !== "local/opaque"));

/** The node read with an answer key that lists every operation it sends, at recall 1, and a proof that the key omits the operation. */
function keyed(candidate: Candidate): { candidate: Candidate; siblings: Map<string, SurfaceRead> } {
  const node = reads.get("local/node")!;
  const read: SurfaceRead = { ...node, model: { ...node.model, answerKey: { kind: "endpoint-table", source: "endpoints.json", operations: 7, matched: 7, extra: 0, recall: 1 }, answerKeyRecall: 1 } };
  const proof = candidate.detail?.kind === "absence" ? candidate.detail.proof : undefined;
  return { candidate: { ...candidate, detail: { kind: "absence", proof: { ...proof!, manifest: "omits-it" } } }, siblings: new Map([["local/node", read]]) };
}

describe("omissionRulingFor", () => {
  it("1. owner-annotation: an intentional annotation on the surface and operation", () => {
    const annotations: AnnotationFile = { version: 1, annotations: [{ reason: "intentional", surface: "local/node", operation: "POST /v1/shipments", note: "shipping is python only" }], from: ".lockstep/annotations.yml" };
    expect(ruling(missing("local/node", "POST /v1/shipments"), { annotations })).toMatchObject({ reason: "owner-annotation" });
  });

  it("2. deprecated-in-reference: the spec marks the receipt deprecated", () => {
    const result = ruling(missing("local/node", "GET /v1/orders/{id}/receipt"));
    expect(result).toMatchObject({ reason: "deprecated-in-reference" });
    expect(result!.evidence[0]).toMatchObject({ source: "spec" });
    expect(result!.evidence[0]!.line).toBeGreaterThan(0);
  });

  it("3. marked-internal: x-internal on the metrics operation", () => {
    expect(ruling(missing("local/python", "GET /v1/metrics"))).toMatchObject({ reason: "marked-internal" });
  });

  it("4. marked-beta-or-preview: x-stability beta on the webhooks operation", () => {
    expect(ruling(missing("local/python", "POST /v1/webhooks"))).toMatchObject({ reason: "marked-beta-or-preview" });
  });

  it("5. absent-from-answer-key: the SDK's own key omits it and no lag is known", () => {
    const { candidate, siblings } = keyed(missing("local/node", "POST /v1/shipments"));
    expect(ruling(candidate, { siblings })).toMatchObject({ reason: "absent-from-answer-key" });
  });

  it("5. no ruling when a judged sibling SDK sends it: the key is older than the reference, and lag is a defect", () => {
    const { candidate, siblings } = keyed(missing("local/node", "POST /v1/shipments"));
    siblings.set("local/python", reads.get("local/python")!);
    expect(ruling(candidate, { siblings })).toBeUndefined();
  });

  it("lag exception: the key omits it but the surface is built from an older input, so it is no omission", () => {
    const { candidate, siblings } = keyed(missing("local/node", "POST /v1/shipments"));
    const lag = { kind: "generator-input-lag", detail: { kind: "generator-input-lag", family: "", generator: "stainless", field: "specHash", values: [{ surface: "local/node", value: "aa", link: "https://example.test/a" }, { surface: "local/python", value: "bb", link: "https://example.test/b" }] } } as unknown as OrgFact;
    expect(ruling(candidate, { siblings, facts: [lag] })).toBeUndefined();
  });

  it("6. absent-in-all-siblings: every SDK of the family is judged and none sends the order items", () => {
    const result = ruling(missing("local/node", "GET /v1/orders/{id}/items"), { siblings: judgedPair(), familySdks: ["local/node", "local/python"] });
    expect(result).toMatchObject({ reason: "absent-in-all-siblings", detail: "none of the 2 SDKs of the family sends GET /v1/orders/{id}/items, and all 2 were read" });
  });

  it("6. no ruling while an SDK of the family was read and not judged: it may send the operation", () => {
    expect(reads.get("local/opaque")).toBeDefined();
    expect(ruling(missing("local/node", "GET /v1/orders/{id}/items"))).toBeUndefined();
  });

  it("6. no ruling with one SDK: a single SDK that lacks an operation is that SDK's gap", () => {
    const single = new Map([["local/node", reads.get("local/node")!]]);
    expect(ruling(missing("local/node", "GET /v1/orders/{id}/items"), { siblings: single, familySdks: ["local/node"] })).toBeUndefined();
  });

  it("6. no ruling while an SDK of the family was not read at all", () => {
    expect(ruling(missing("local/node", "GET /v1/orders/{id}/items"), { siblings: judgedPair(), familySdks: ["local/node", "local/python", "local/gone"] })).toBeUndefined();
  });

  it("no ruling when a sibling sends the operation", () => {
    expect(ruling(missing("local/node", "POST /v1/shipments"))).toBeUndefined();
  });
});

describe("specMarkers", () => {
  it("reads flags on the operation and the path item, tags and path segments", () => {
    expect(specMarkers({ "x-visibility": "partner" }, undefined, "/v1/a", [])).toMatchObject({ internal: true, because: ["x-visibility=partner"] });
    expect(specMarkers({}, { "x-hidden": true }, "/v1/a", [])).toMatchObject({ internal: true, because: ["x-hidden (path item)"] });
    expect(specMarkers({}, undefined, "/v1beta2/things", [])).toMatchObject({ internal: false, stability: "beta" });
    expect(specMarkers({}, undefined, "/v1/things", ["Preview"])).toMatchObject({ stability: "preview", because: ["tag:Preview"] });
    expect(specMarkers({ deprecated: true, "x-lifecycle": "alpha" }, undefined, "/v1/things", [])).toMatchObject({ deprecated: true, stability: "alpha" });
    expect(specMarkers({ "x-visibility": "public" }, undefined, "/v1/things", ["orders"])).toEqual({ internal: false, deprecated: false, because: [] });
  });
});
