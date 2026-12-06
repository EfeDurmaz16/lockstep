// The route lookups the evidence check makes for every finding (reader.ts): each one is kept per model, so a large org
// with many findings and many SDKs does not scan every request of every member again. The kept answer must be the one
// the scan gives: the first fact of a shape, and the nearest operation of the reference that was asked.
import { describe, expect, it } from "vitest";
import { routeShape, type HttpVerb } from "../src/match/route.js";
import type { FamilyReference } from "../src/org/judged/reference.js";
import { firstFactOfShape, nearestOperation } from "../src/org/judged/sources/reader.js";
import { assemble, regionOf } from "../src/read/assemble.js";
import { indexWitness } from "../src/read/claims/witness.js";
import { requestId, type RequestFact, type SdkModel } from "../src/read/model.js";
import type { RefOperation, ReferenceModel } from "../src/read/reference.js";

function fact(verb: HttpVerb, path: string, line: number, extra: Partial<RequestFact> = {}): RequestFact {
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
    ...extra,
  };
}

function modelOf(requests: RequestFact[]): SdkModel {
  const witness = indexWitness({ hits: [], pathLike: [] });
  return assemble({ source: "hand", label: "orders-sdk", kind: "sdk", languages: ["python"] }, [{ producer: "legacy-extractor", requests, unread: [] }], {
    files: [],
    skipped: [],
    witness,
    answerKeys: [],
    otherLanguages: {},
    ms: 0,
  });
}

function operation(method: HttpVerb, path: string): RefOperation {
  return { key: `${method} ${path}` as RefOperation["key"], method, path, deprecated: false, source: { file: "other:orders.py", line: 1 } };
}

function consensus(operations: RefOperation[]): FamilyReference {
  const model: ReferenceModel = { kind: "sdk-consensus", operations, quorum: 2, members: ["a", "b"] };
  return { family: "orders", model, from: { kind: "consensus", link: "" }, operations: operations.length, coverage: 1, deprecated: new Set() };
}

describe("firstFactOfShape", () => {
  it("gives the first judged fact of a shape, as the scan does: not a later one, not a name guess, any path case", () => {
    const guessed = fact("GET", "/v1/orders/{id}", 3, { provenance: { verb: "literal", path: "name-guess" } });
    const first = fact("GET", "/v1/Orders/{order_id}", 7);
    const later = fact("GET", "/v1/orders/{id}", 9);
    const model = modelOf([guessed, first, later]);
    expect(firstFactOfShape(model, "GET /v1/orders/{}")?.site.line).toBe(7);
    expect(firstFactOfShape(model, "POST /v1/orders/{}")).toBeUndefined();
    // A second model with the same shape answers from its own requests.
    expect(firstFactOfShape(modelOf([fact("GET", "/v1/orders/{id}", 12)]), "GET /v1/orders/{}")?.site.line).toBe(12);
  });
});

describe("nearestOperation", () => {
  it("answers each reference from its own operations when two references are asked the same key", () => {
    const left = consensus([operation("GET", "/v1/orders"), operation("GET", "/v1/orders/{id}")]);
    const right = consensus([operation("GET", "/v1/refunds"), operation("PUT", "/v1/orders/{id}/note")]);
    expect(nearestOperation(left, "PATCH /v1/orders/{id}")?.key).toBe("GET /v1/orders/{id}");
    expect(nearestOperation(right, "PATCH /v1/orders/{id}")?.key).toBe("PUT /v1/orders/{id}/note");
    expect(nearestOperation(left, "PATCH /v1/orders/{id}")?.key).toBe("GET /v1/orders/{id}");
    expect(nearestOperation(left, "GET /v2/carts")).toBeUndefined();
  });
});
