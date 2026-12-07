// The matrix maps each request of an SDK to a reference operation with referenceKeyOf. The claim set already matched
// every judged request against the same reference, so claimSetFor hands those answers to referenceKeyOf instead of the
// matrix matching each request again (reader.ts sentKeysOf, reference.ts rememberReferenceKeys). A kept answer must be
// the one the template match gives: the operation for an exact or hole-for-literal match, none for anything else.
// coverageOf counts from the same answers, which is why a chosen reference counts its coverage only when it is read.
import { describe, expect, it } from "vitest";
import { routeShape, type HttpVerb } from "../src/match/route.js";
import { matchTemplate } from "../src/match/template.js";
import { coverageOf, referenceKeyOf, safeKey } from "../src/org/judged/reference.js";
import { claimSetFor } from "../src/org/judged/sources/reader.js";
import { assemble, regionOf } from "../src/read/assemble.js";
import { indexWitness } from "../src/read/claims/witness.js";
import type { ReadResult } from "../src/read/index.js";
import { judgedRequests, requestId, type RequestFact } from "../src/read/model.js";
import { referenceBasePaths, referenceTable, type RefOperation, type ReferenceModel } from "../src/read/reference.js";

function fact(verb: HttpVerb, path: string, line: number): RequestFact {
  const site = { file: "orders.py", line };
  const impl = `Orders.m${line}`;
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
  };
}

function readOf(requests: RequestFact[]): ReadResult {
  const witness = indexWitness({ hits: [], pathLike: [] });
  const model = assemble({ source: "hand", label: "orders-sdk", kind: "sdk", languages: ["python"] }, [{ producer: "legacy-extractor", requests, unread: [] }], {
    files: [],
    skipped: [],
    witness,
    answerKeys: [],
    otherLanguages: {},
    ms: 0,
  });
  return { model, witness };
}

function operation(method: HttpVerb, path: string): RefOperation {
  return { key: `${method} ${path}` as RefOperation["key"], method, path, deprecated: false, source: { file: "other:orders.py", line: 1 } };
}

/** What referenceKeyOf answers when it matches the key itself. */
function matched(reference: ReferenceModel, verb: string, path: string): string | undefined {
  const best = matchTemplate(referenceTable(reference), verb, path, { basePaths: referenceBasePaths(reference) })[0];
  return best && (best.kind === "exact" || best.kind === "hole-literal") ? best.value.key : undefined;
}

describe("referenceKeyOf after claimSetFor", () => {
  it("answers each judged request as the template match does: exact and hole-for-literal give the operation, other matches none", () => {
    const reference: ReferenceModel = {
      kind: "sdk-consensus",
      operations: [operation("GET", "/v1/orders/{id}"), operation("POST", "/v1/orders"), operation("GET", "/v2/{kind}/list")],
      quorum: 2,
      members: ["a", "b"],
    };
    const read = readOf([
      fact("GET", "/v1/orders/{order_id}", 10), // exact, another hole name
      fact("POST", "/v1/orders", 20), // exact
      fact("GET", "/v2/invoices/list", 30), // a reference hole for this literal
      fact("PUT", "/v1/orders/{id}", 40), // another verb on a reference path
      fact("GET", "/v1/order/{id}", 50), // one segment differs
      fact("GET", "/v9/elsewhere", 60), // not in the reference
    ]);
    const set = claimSetFor(read, reference);
    expect(set.judged).toBe(true);
    const facts = judgedRequests(read.model);
    expect(facts).toHaveLength(6);
    for (const request of facts) {
      const key = safeKey(request.verb, request.pathTemplate)!;
      expect(referenceKeyOf(reference, key), key).toBe(matched(reference, request.verb, request.pathTemplate));
    }
    expect(referenceKeyOf(reference, "GET /v1/orders/{order_id}")).toBe("GET /v1/orders/{id}");
    expect(referenceKeyOf(reference, "GET /v2/invoices/list")).toBe("GET /v2/{kind}/list");
    expect(referenceKeyOf(reference, "PUT /v1/orders/{id}")).toBeUndefined();
    expect(referenceKeyOf(reference, "GET /v1/order/{id}")).toBeUndefined();
    expect(referenceKeyOf(reference, "GET /v9/elsewhere")).toBeUndefined();
    // Coverage, counted from those answers: the three requests the reference holds, of six shapes.
    expect(coverageOf(reference, [read.model])).toBe(0.5);
  });
});
