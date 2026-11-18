import { describe, expect, it } from "vitest";
import type { HttpMethod } from "../src/ir.js";
import type { JsonPointer } from "../src/source/pointers.js";
import { retryFacts } from "../src/graph/semantics/retry.js";
import type { ParamDecl, ResponseDecl, ResponseId, ScalarUse } from "../src/graph/types.js";

const text: ScalarUse = { scalar: { kind: "string" }, nullable: false, origin: "#/s" };
const param = (location: ParamDecl["in"], wire: string): ParamDecl => ({
  in: location,
  wire,
  type: text,
  required: false,
  style: { style: "simple", explode: false },
  pointer: `#/paths/~1x/post/parameters/${wire}` as JsonPointer,
});
const response = (status: string, headers: string[]): ResponseDecl => ({
  id: `i:POST /x#${status}` as ResponseId,
  headers: headers.map((wire) => ({ wire, type: text, required: false, pointer: `#/paths/~1x/post/responses/${status}/headers/${wire}` as JsonPointer })),
  content: [],
  pointer: `#/paths/~1x/post/responses/${status}` as JsonPointer,
});
const route = (method: HttpMethod) => ({ method, path: "/x" });

describe("retryFacts", () => {
  it("reads safe and idempotent from the method", () => {
    const facts = Object.fromEntries((["get", "query", "put", "delete", "post", "patch"] as const).map((method) => [method, retryFacts(route(method), [], [])]));
    expect(facts).toEqual({
      get: { safe: true, idempotent: true },
      query: { safe: true, idempotent: true },
      put: { safe: false, idempotent: true },
      delete: { safe: false, idempotent: true },
      post: { safe: false, idempotent: false },
      patch: { safe: false, idempotent: false },
    });
  });

  it("reads a declared idempotency header parameter under any casing, with its pointer", () => {
    const facts = retryFacts(route("post"), [param("query", "idempotency-key"), param("header", "Idempotency-Key")], []);
    expect(facts.idempotencyHeader).toEqual({ value: "Idempotency-Key", source: "declared", confidence: "high", pointer: "#/paths/~1x/post/parameters/Idempotency-Key" });
    expect(retryFacts(route("post"), [param("header", "X-Idempotency-Token")], []).idempotencyHeader).toBeUndefined();
  });

  it("reads the first declared Retry-After response header", () => {
    const facts = retryFacts(route("get"), [], [response("200", ["X-Rate"]), response("429", ["retry-after"]), response("503", ["Retry-After"])]);
    expect(facts.retryAfter).toEqual({ value: "header", source: "declared", confidence: "high", pointer: "#/paths/~1x/post/responses/429/headers/retry-after" });
    expect(retryFacts(route("get"), [], [response("200", [])]).retryAfter).toBeUndefined();
  });
});
