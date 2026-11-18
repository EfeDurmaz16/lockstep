import { describe, expect, it } from "vitest";
import type { OperationKey } from "../src/match/key.js";
import type { JsonPointer } from "../src/source/pointers.js";
import { errorTypesOf } from "../src/graph/semantics/errors.js";
import type {
  Digest,
} from "../src/source/document.js";
import type {
  ErrorCase,
  Field,
  MediaBody,
  OperationNode,
  ResponseDecl,
  ResponseId,
  ScalarUse,
  Shape,
  TypeDecl,
  TypeId,
  TypeRef,
} from "../src/graph/types.js";

const P = "#/t" as JsonPointer;
const ref = (id: string): TypeRef => ({ id: id as TypeId, nullable: false, origin: P });
const text: ScalarUse = { scalar: { kind: "string" }, nullable: false, origin: P };
const fields = (record: Record<string, Field["type"]>, at: string): Field[] =>
  Object.entries(record).map(([wire, type]) => ({ wire, type, required: false, access: "readWrite", pointer: `${at}/properties/${wire}` as JsonPointer }));

const types = new Map<TypeId, TypeDecl>();
function decl(id: string, shape: Shape, structural: string, pointer = `#/components/schemas/${id.slice(2)}`): TypeRef {
  types.set(id as TypeId, { id: id as TypeId, origin: id.startsWith("c:") ? "component" : "inline", hint: { words: [] }, shape, nullable: false, pointer: pointer as JsonPointer, structural: structural as Digest });
  return ref(id);
}
const object = (id: string, record: Record<string, Field["type"]>, structural: string, pointer?: string) =>
  decl(id, { kind: "object", fields: fields(record, pointer ?? `#/components/schemas/${id.slice(2)}`), extra: "open" }, structural, pointer);

// Stripe-shaped: { error: { code, message, param, type } }, one component and an alias of it.
const inner = object("c:ErrorBody", { type: text, code: text, message: text, param: text }, "sha256:inner");
const stripe = object("c:Error", { error: inner }, "sha256:stripe");
const alias = decl("c:ApiError", { kind: "alias", target: stripe }, "sha256:alias");
// Two inline bodies that say the same thing, and one that differs.
const inlineA = object("i:GET /a/res.404", { detail: text }, "sha256:detail", "#/paths/~1a/get/responses/404/content/application~1json/schema");
const inlineB = object("i:GET /b/res.404", { detail: text }, "sha256:detail", "#/paths/~1b/get/responses/404/content/application~1json/schema");
const other = object("i:GET /b/res.409", { msg: text }, "sha256:msg", "#/paths/~1b/get/responses/409/content/application~1json/schema");

const responses = new Map<ResponseId, ResponseDecl>();
function response(id: string, content: MediaBody[]): ResponseId {
  responses.set(id as ResponseId, { id: id as ResponseId, headers: [], content, pointer: P });
  return id as ResponseId;
}
const json = (type: MediaBody["type"]): MediaBody => ({ mediaType: "application/json", kind: "json", ...(type ? { type } : {}), pointer: P });

const r400 = response("c:BadRequest", [json(stripe)]);
const r402 = response("i:GET /a#402", [json(alias)]);
const r404a = response("i:GET /a#404", [json(inlineA)]);
const r404b = response("i:GET /b#404", [json(inlineB)]);
const r409 = response("i:GET /b#409", [{ mediaType: "text/plain", kind: "text", type: text, pointer: P }, json(other)]);
const r500 = response("i:GET /b#500", [{ mediaType: "text/plain", kind: "text", type: text, pointer: P }]);
const r503 = response("i:GET /b#503", []);

const op = (key: string, errors: ErrorCase[]): OperationNode => ({
  key: key as OperationKey,
  route: { method: "get", path: key.slice(4) },
  kind: { value: "get", source: "inferred", confidence: "high", pointer: P },
  params: [],
  responses: [],
  errors,
  auth: { requirements: [], inherited: true },
  retry: { safe: true, idempotent: true },
  grouping: { tags: [] },
  pointer: P,
});
const cases = (...list: [number | "default", ResponseId][]): ErrorCase[] => list.map(([status, response]) => ({ status, response }));

describe("errorTypesOf", () => {
  const operations = [
    op("GET /a", cases([400, r400], [402, r402], [404, r404a])),
    op("GET /b", cases([400, r400], [404, r404b], [409, r409], [500, r500], [503, r503])),
  ];
  const { errorTypes, byResponse } = errorTypesOf(operations, { byId: responses }, types);

  it("groups bodies with one structural digest into one error type, whatever the order", () => {
    expect([...errorTypes.keys()]).toEqual(["err:c:Error", "err:i:GET /a/res.404", "err:i:GET /b/res.409", expect.stringMatching(/^err:sha256:[0-9a-f]{64}$/)]);
    expect(Object.fromEntries(byResponse)).toEqual({
      "c:BadRequest": "err:c:Error",
      "i:GET /a#402": "err:c:Error",
      "i:GET /a#404": "err:i:GET /a/res.404",
      "i:GET /b#404": "err:i:GET /a/res.404",
      "i:GET /b#409": "err:i:GET /b/res.409",
      "i:GET /b#500": [...errorTypes.keys()][3],
    });
    const reversed = errorTypesOf([...operations].reverse(), { byId: responses }, types);
    expect([...reversed.errorTypes.keys()]).toEqual([...errorTypes.keys()]);
    expect(Object.fromEntries(reversed.byResponse)).toEqual(Object.fromEntries(byResponse));
  });

  it("finds code, message and param inside an error envelope, and message by its other names", () => {
    expect(errorTypes.get("err:c:Error" as never)).toEqual({
      id: "err:c:Error",
      body: stripe,
      code: { value: ["error", "code"], source: "inferred", confidence: "medium", pointer: "#/components/schemas/ErrorBody/properties/code", why: "error body field error.code" },
      message: { value: ["error", "message"], source: "inferred", confidence: "medium", pointer: "#/components/schemas/ErrorBody/properties/message", why: "error body field error.message" },
      param: { value: ["error", "param"], source: "inferred", confidence: "medium", pointer: "#/components/schemas/ErrorBody/properties/param", why: "error body field error.param" },
    });
    expect(errorTypes.get("err:i:GET /a/res.404" as never)).toMatchObject({ body: inlineA, message: { value: ["detail"] } });
    expect(errorTypes.get("err:i:GET /a/res.404" as never)!.code).toBeUndefined();
    expect(errorTypes.get("err:i:GET /b/res.409" as never)).toEqual({ id: "err:i:GET /b/res.409", body: other });
  });

  it("types a scalar error body and skips a response with no body", () => {
    const scalarType = [...errorTypes.values()][3]!;
    expect(scalarType.body).toEqual(text);
    expect(byResponse.has(r503)).toBe(false);
  });
});
