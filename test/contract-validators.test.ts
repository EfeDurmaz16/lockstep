import { describe, expect, it } from "vitest";
import { openContract } from "../src/contract/doc.js";
import type { SchemaIssue } from "../src/contract/types.js";
import { ASSERTED_FORMATS, createValidatorPool, dialectNode } from "../src/contract/validators.js";
import type { Dialect, SourceDocument } from "../src/source/document.js";
import { pointerGet, type JsonPointer } from "../src/source/pointers.js";

/** A document that is only its root: enough for the pool, which reads nodes by pointer. */
function docOf(root: Record<string, unknown>, dialect: Dialect = "openapi3.0"): SourceDocument {
  return { input: "test", dialect, root, text: "", files: [], inputBytes: 0, digest: "sha256:test", get: (pointer) => pointerGet(root, pointer), origin: () => undefined };
}

const S = "#/components/schemas";
const at = (name: string): JsonPointer => `${S}/${name}` as JsonPointer;
const brief = (issues: readonly SchemaIssue[]): string[] => issues.map((issue) => `${issue.keyword} ${issue.instancePath || "/"} ${issue.schemaPointer}`).sort();

const SCHEMAS_30 = {
  Order: {
    type: "object",
    additionalProperties: false,
    required: ["id", "total", "currency", "secret"],
    properties: {
      id: { type: "string", readOnly: true },
      total: { type: "integer" },
      currency: { type: "string", enum: ["usd", "eur"] },
      note: { type: "string", maxLength: 5, nullable: true },
      email: { type: "string", format: "email" },
      secret: { type: "string", writeOnly: true },
      discount: { nullable: true, allOf: [{ $ref: `${S}/Money` }] },
      state: { type: "string", enum: ["open", "paid"], nullable: true },
      owner: { $ref: `${S}/Owner` },
      lines: { type: "array", items: { $ref: `${S}/Line` } },
      parent: { $ref: `${S}/Order` },
    },
  },
  Money: { type: "object", required: ["amount"], properties: { amount: { type: "integer" } } },
  Owner: { type: "object", required: ["name"], properties: { name: { type: "string" } }, example: { name: 5 }, "x-internal": true, xml: { name: "owner" } },
  Line: { type: "object", required: ["sku"], properties: { sku: { type: "string" }, qty: { type: "integer", minimum: 0, exclusiveMinimum: true } } },
  Loose: { type: "object", properties: { kind: { type: "string", format: "made-up-format" }, code: { type: "string", pattern: "^[\\-a-z]+$" }, when: { type: "string", format: "date-time" } } },
  Composed: { allOf: [{ $ref: `${S}/Stamped` }, { type: "object", required: ["id", "title"], properties: { title: { type: "string" } } }] },
  Stamped: { type: "object", properties: { id: { type: "string", readOnly: true } } },
  Open: { type: "object", unevaluatedProperties: false, properties: { a: { type: "string" }, b: { $ref: `${S}/Dangling` }, c: { $ref: "other.yaml#/X" } } },
};

function pool30() {
  return createValidatorPool(docOf({ components: { schemas: SCHEMAS_30 } }));
}

describe("validators: one keyword at a time, with the pointer of the keyword in the document", () => {
  const order = pool30().handle(at("Order"));
  const good = { total: 5, currency: "usd", secret: "s" };

  it("passes a value the schema allows", () => {
    expect(order.validate(good, "request")).toEqual([]);
    expect(order.validate({ id: "o1", total: 5, currency: "eur", note: null, discount: null, state: null }, "response")).toEqual([]);
  });

  it("required", () => {
    expect(order.validate({ currency: "usd", secret: "s" }, "request")).toEqual([
      { instancePath: "", schemaPointer: `${S}/Order/required`, keyword: "required", message: "must have required property 'total'", params: { missingProperty: "total" } },
    ]);
  });

  it("type", () => {
    expect(order.validate({ ...good, total: "5" }, "request")).toEqual([
      { instancePath: "/total", schemaPointer: `${S}/Order/properties/total/type`, keyword: "type", message: "must be integer", params: { type: "integer" } },
    ]);
  });

  it("enum", () => {
    expect(order.validate({ ...good, currency: "gbp" }, "request")).toEqual([
      { instancePath: "/currency", schemaPointer: `${S}/Order/properties/currency/enum`, keyword: "enum", message: "must be equal to one of the allowed values", params: { allowedValues: ["usd", "eur"] } },
    ]);
  });

  it("additionalProperties: false", () => {
    expect(order.validate({ ...good, colour: "red" }, "request")).toEqual([
      { instancePath: "", schemaPointer: `${S}/Order/additionalProperties`, keyword: "additionalProperties", message: "must NOT have additional properties", params: { additionalProperty: "colour" } },
    ]);
  });

  it("maxLength", () => {
    expect(brief(order.validate({ ...good, note: "too long" }, "request"))).toEqual([`maxLength /note ${S}/Order/properties/note/maxLength`]);
  });

  it("format", () => {
    expect(order.validate({ ...good, email: "not an address" }, "request")).toEqual([
      { instancePath: "/email", schemaPointer: `${S}/Order/properties/email/format`, keyword: "format", message: 'must match format "email"', params: { format: "email" } },
    ]);
    expect(order.validate({ ...good, email: "a@b.test" }, "request")).toEqual([]);
  });

  it("nullable (3.0): null passes, another wrong type is reported once, at the type", () => {
    expect(order.validate({ ...good, note: null }, "request")).toEqual([]);
    expect(brief(order.validate({ ...good, note: 5 }, "request"))).toEqual([`type /note ${S}/Order/properties/note/type`]);
  });

  it("nullable on a node with no type (allOf beside it), the form ajv itself refuses", () => {
    expect(order.validate({ ...good, discount: null }, "request")).toEqual([]);
    expect(order.validate({ ...good, discount: { amount: 3 } }, "request")).toEqual([]);
    expect(brief(order.validate({ ...good, discount: { amount: "3" } }, "request"))).toEqual([`type /discount/amount ${S}/Money/properties/amount/type`]);
    expect(brief(order.validate({ ...good, discount: {} }, "request"))).toEqual([`required /discount ${S}/Money/required`]);
  });

  it("a nullable enum accepts null though the list does not name it", () => {
    expect(order.validate({ ...good, state: null }, "request")).toEqual([]);
    expect(brief(order.validate({ ...good, state: "lost" }, "request"))).toEqual([`enum /state ${S}/Order/properties/state/enum`]);
  });

  it("readOnly in a request: not required, and reported when sent", () => {
    expect(order.validate(good, "request")).toEqual([]);
    expect(order.validate({ ...good, id: "o1" }, "request")).toEqual([
      { instancePath: "/id", schemaPointer: `${S}/Order/properties/id/readOnly`, keyword: "readOnly", message: 'must not be sent: "id" is readOnly', params: { property: "id" } },
    ]);
  });

  it("writeOnly in a response: not required, and reported when returned", () => {
    expect(order.validate({ id: "o1", total: 5, currency: "usd" }, "response")).toEqual([]);
    expect(order.validate({ id: "o1", total: 5, currency: "usd", secret: "s" }, "response")).toEqual([
      { instancePath: "/secret", schemaPointer: `${S}/Order/properties/secret/writeOnly`, keyword: "writeOnly", message: 'must not be sent: "secret" is writeOnly', params: { property: "secret" } },
    ]);
  });

  it("the other direction still requires them", () => {
    expect(brief(order.validate({ total: 5, currency: "usd" }, "request"))).toEqual([`required / ${S}/Order/required`]);
    expect(brief(order.validate({ total: 5, currency: "usd" }, "response"))).toEqual([`required / ${S}/Order/required`]);
  });

  it("N2: a response that leaves out a declared required field", () => {
    const issues = order.validate({ id: "o1", currency: "usd" }, "response");
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ keyword: "required", instancePath: "", schemaPointer: `${S}/Order/required`, params: { missingProperty: "total" } });
  });

  it("N2b: a response that retypes a declared field", () => {
    const issues = order.validate({ id: "o1", total: "12.00", currency: "usd" }, "response");
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ keyword: "type", instancePath: "/total", schemaPointer: `${S}/Order/properties/total/type` });
  });

  it("follows a $ref, a $ref in items, and a schema that references itself; the pointer is the target's", () => {
    expect(brief(order.validate({ ...good, owner: {} }, "request"))).toEqual([`required /owner ${S}/Owner/required`]);
    expect(brief(order.validate({ ...good, lines: [{ sku: "a" }, { sku: 1 }] }, "request"))).toEqual([`type /lines/1/sku ${S}/Line/properties/sku/type`]);
    expect(brief(order.validate({ ...good, parent: { ...good, parent: { ...good, total: 1.5 } } }, "request"))).toEqual([`type /parent/parent/total ${S}/Order/properties/total/type`]);
  });

  it("reports every issue of a value, not the first one", () => {
    expect(brief(order.validate({ total: "5", currency: "gbp", secret: "s", extra: 1 }, "request"))).toEqual([
      `additionalProperties / ${S}/Order/additionalProperties`,
      `enum /currency ${S}/Order/properties/currency/enum`,
      `type /total ${S}/Order/properties/total/type`,
    ]);
  });

  it("draft 4 boolean exclusiveMinimum is read as an exclusive bound", () => {
    const line = pool30().handle(at("Line"));
    expect(line.validate({ sku: "a", qty: 1 }, "request")).toEqual([]);
    expect(brief(line.validate({ sku: "a", qty: 0 }, "request"))).toEqual([`exclusiveMinimum /qty ${S}/Line/properties/qty/exclusiveMinimum`]);
  });

  it("annotations and vendor keys in a schema (example, xml, x-) never reach the validator", () => {
    const owner = pool30().handle(at("Owner"));
    expect(owner.validate({ name: "a" }, "response")).toEqual([]);
    expect(owner.notJudged()).toEqual([]);
  });

  it("an unknown format passes, a pattern no unicode regex accepts still compiles, a known format is asserted", () => {
    const loose = pool30().handle(at("Loose"));
    expect(loose.validate({ kind: "anything", code: "a-b", when: "2026-11-25T10:00:00Z" }, "response")).toEqual([]);
    expect(brief(loose.validate({ code: "A", when: "yesterday" }, "response"))).toEqual([
      `format /when ${S}/Loose/properties/when/format`,
      `pattern /code ${S}/Loose/properties/code/pattern`,
    ]);
    expect(loose.notJudged()).toEqual([]);
  });

  it('formats "annotate" checks no format', () => {
    const annotate = createValidatorPool(docOf({ components: { schemas: SCHEMAS_30 } }), { formats: "annotate" });
    expect(annotate.handle(at("Loose")).validate({ when: "yesterday" }, "response")).toEqual([]);
  });

  it("a required property that an allOf sibling declares readOnly is not required in a request", () => {
    const composed = pool30().handle(at("Composed"));
    expect(composed.validate({ title: "t" }, "request")).toEqual([]);
    expect(brief(composed.validate({ title: "t" }, "response"))).toEqual([`required / ${S}/Composed/allOf/1/required`]);
    expect(brief(composed.validate({ id: "x", title: "t" }, "request"))).toEqual([`readOnly /id ${S}/Stamped/properties/id/readOnly`]);
  });

  it("records what it does not assert and never turns it into an issue", () => {
    const open = pool30().handle(at("Open"));
    expect(open.validate({ a: "x", b: { anything: 1 }, c: 5, extra: true }, "response")).toEqual([]);
    expect(open.notJudged().map((note) => `${note.keyword} ${note.pointer}`).sort()).toEqual([
      `$ref ${S}/Open/properties/b/$ref`,
      `$ref ${S}/Open/properties/c/$ref`,
      `unevaluatedProperties ${S}/Open/unevaluatedProperties`,
    ]);
    expect(brief(open.validate({ a: 1 }, "response"))).toEqual([`type /a ${S}/Open/properties/a/type`]);
  });

  it("a pattern that is not a regular expression at all matches everything instead of failing the compile", () => {
    const pool = createValidatorPool(docOf({ components: { schemas: { Bad: { type: "object", properties: { a: { type: "string", maxLength: 2, pattern: "(" } } } } } }));
    const bad = pool.handle(at("Bad"));
    expect(bad.validate({ a: "x" }, "response")).toEqual([]);
    expect(brief(bad.validate({ a: "xxx" }, "response"))).toEqual([`maxLength /a ${S}/Bad/properties/a/maxLength`]);
  });

  it("a schema the validator refuses yields no issue, says so, and leaves its neighbours judged", () => {
    // ajv refuses an empty enum at compile time.
    const pool = createValidatorPool(docOf({ components: { schemas: { Worse: { type: "string", enum: [] }, Fine: { type: "string" } } } }));
    const worse = pool.handle(at("Worse"));
    expect(worse.validate(5, "response")).toEqual([]);
    expect(worse.notJudged("response").map((note) => `${note.keyword} ${note.pointer}`)).toEqual([`compile ${S}/Worse`]);
    expect(brief(pool.handle(at("Fine")).validate(5, "response"))).toEqual([`type / ${S}/Fine/type`]);
  });

  it("compiles once per (pointer, direction) and hands out one handle per pointer", () => {
    const pool = pool30();
    const handle = pool.handle(at("Order"));
    expect(pool.handle(at("Order"))).toBe(handle);
    expect(pool.compiled()).toBe(0);
    handle.validate(good, "request");
    handle.validate(good, "request");
    expect(pool.compiled()).toBe(1);
    handle.validate(good, "response");
    expect(pool.compiled()).toBe(2);
    pool.handle(at("Money")).validate({}, "request");
    expect(pool.compiled()).toBe(3);
    expect(pool.compileMs()).toBeGreaterThan(0);
  });

  it("node() follows a top-level $ref and deref() follows a nested one", () => {
    const pool = createValidatorPool(docOf({ components: { schemas: { ...SCHEMAS_30, Alias: { $ref: `${S}/Money` } } } }));
    const alias = pool.handle(at("Alias"));
    expect(alias.node()).toEqual(SCHEMAS_30.Money);
    const order = pool.handle(at("Order"));
    expect(order.deref((order.node().properties as Record<string, unknown>).owner)).toBe(SCHEMAS_30.Owner);
    expect(order.deref("nope")).toEqual({});
  });
});

describe("validators: OpenAPI 3.1 and Swagger 2", () => {
  it("3.1: type arrays, const, keywords beside a $ref, prefixItems, and nullable when a 3.1 document still writes it", () => {
    const pool = createValidatorPool(docOf({
      components: {
        schemas: {
          Pet: {
            type: "object",
            required: ["name"],
            properties: {
              name: { type: ["string", "null"] },
              kind: { const: "pet" },
              tag: { $ref: `${S}/Tag`, maxLength: 3 },
              pair: { type: "array", prefixItems: [{ type: "string" }, { type: "integer" }], items: false },
              old: { type: "string", nullable: true },
            },
          },
          Tag: { type: "string" },
        },
      },
    }, "openapi3.1"));
    const pet = pool.handle(at("Pet"));
    expect(pet.validate({ name: null, kind: "pet", tag: "abc", pair: ["a", 1], old: null }, "response")).toEqual([]);
    expect(brief(pet.validate({ name: 5, kind: "cat", tag: "abcd", pair: ["a", "b"] }, "response"))).toEqual([
      `const /kind ${S}/Pet/properties/kind/const`,
      `maxLength /tag ${S}/Pet/properties/tag/maxLength`,
      `type /name ${S}/Pet/properties/name/type`,
      `type /pair/1 ${S}/Pet/properties/pair/prefixItems/1/type`,
    ]);
    expect(pet.notJudged()).toEqual([]);
  });

  it("3.0: keywords beside a $ref are not applied", () => {
    const pool = createValidatorPool(docOf({ components: { schemas: { Box: { type: "object", properties: { tag: { $ref: `${S}/Tag`, maxLength: 3 } } }, Tag: { type: "string" } } } }));
    expect(pool.handle(at("Box")).validate({ tag: "abcdef" }, "response")).toEqual([]);
  });

  it("Swagger 2: a parameter object is its own schema, and x-nullable is nullable", () => {
    const contract = openContract("test/fixtures/contract/notes-swagger2.yaml");
    const list = contract.operation("GET /notes")!;
    const limit = list.params.find((item) => item.decl.wire === "limit")!;
    expect(limit.schema.validate(10, "request")).toEqual([]);
    expect(brief(limit.schema.validate(51, "request"))).toEqual(["maximum / #/paths/~1notes/get/parameters/0/maximum"]);
    expect(brief(limit.schema.validate("ten", "request"))).toEqual(["type / #/paths/~1notes/get/parameters/0/type"]);
    const create = contract.operation("POST /notes")!;
    const body = create.body!.media[0]!.schema!;
    expect(body.validate({ text: "hello", pinned: null }, "request")).toEqual([]);
    expect(brief(body.validate({ text: "hello hello hello" }, "request"))).toEqual(["maxLength /text #/definitions/Note/properties/text/maxLength"]);
    const made = create.responses[0]!.media[0]!.schema!;
    expect(brief(made.validate({ text: "hi" }, "response"))).toEqual(["required / #/definitions/Note/required"]);
    expect(limit.schema.notJudged()).toEqual([]);
  });
});

describe("dialectNode: one node, not recursive", () => {
  it("wraps a nullable node and keeps the rest", () => {
    expect(dialectNode({ type: "string", nullable: true, maxLength: 3, example: "x" }, "openapi3.0", "request")).toEqual({ anyOf: [{ type: "null" }, { type: "string", maxLength: 3 }] });
    expect(dialectNode({ type: "string", "x-nullable": true }, "swagger2", "response")).toEqual({ anyOf: [{ type: "null" }, { type: "string" }] });
  });

  it("rewrites boolean exclusive bounds and drops a boolean required", () => {
    expect(dialectNode({ type: "integer", minimum: 0, exclusiveMinimum: true, maximum: 9, exclusiveMaximum: false }, "openapi3.0", "request")).toEqual({ type: "integer", exclusiveMinimum: 0, maximum: 9 });
    expect(dialectNode({ name: "limit", in: "query", type: "integer", required: true, collectionFormat: "csv" }, "swagger2", "request")).toEqual({ type: "integer" });
  });

  it("cuts the required list by direction", () => {
    const node = { type: "object", required: ["id", "name", "secret"], properties: { id: { type: "string", readOnly: true }, name: { type: "string" }, secret: { type: "string", writeOnly: true } } };
    expect(dialectNode(node, "openapi3.0", "request").required).toEqual(["name", "secret"]);
    expect(dialectNode(node, "openapi3.0", "response").required).toEqual(["id", "name"]);
    expect(dialectNode({ type: "object", required: ["id"], properties: { id: { readOnly: true } } }, "openapi3.0", "request").required).toBeUndefined();
  });

  it("leaves subschemas and $ref as written, and drops what sits beside a $ref before 3.1", () => {
    const items = { type: "string", nullable: true };
    expect(dialectNode({ type: "array", items }, "openapi3.0", "request").items).toBe(items);
    expect(dialectNode({ $ref: "#/x", maxLength: 3 }, "openapi3.0", "request")).toEqual({ $ref: "#/x" });
    expect(dialectNode({ $ref: "#/x", maxLength: 3 }, "openapi3.1", "request")).toEqual({ $ref: "#/x", maxLength: 3 });
  });

  it("drops a type that is not a JSON type (Swagger 2 file)", () => {
    expect(dialectNode({ type: "file" }, "swagger2", "request")).toEqual({});
  });
});

describe("ASSERTED_FORMATS", () => {
  const pool = createValidatorPool(docOf({ components: { schemas: Object.fromEntries(ASSERTED_FORMATS.map((format) => [format, { format }])) } }));
  const passes = (format: string, value: unknown): boolean => pool.handle(at(format)).validate(value, "response").length === 0;

  it("is the list of DESIGN 3.2", () => {
    expect([...ASSERTED_FORMATS].sort()).toEqual(["byte", "date", "date-time", "email", "int32", "int64", "ipv4", "ipv6", "uri", "uuid"]);
  });

  it.each([
    ["date", "2026-02-28", "2026-02-30"],
    ["date", "2024-02-29", "2026-2-3"],
    ["date-time", "2026-11-25T10:00:00.123+03:00", "2026-11-25"],
    ["date-time", "2026-11-25t10:00:00z", "2026-11-25T25:00:00Z"],
    ["uuid", "123E4567-e89b-12d3-a456-426614174000", "123e4567e89b12d3a456426614174000"],
    ["email", "a.b+c@example.co", "a b@example.co"],
    ["uri", "https://example.test/a?b=c", "/relative/path"],
    ["ipv4", "192.168.0.1", "256.1.1.1"],
    ["ipv6", "2001:db8::ff00:42:8329", "2001:db8:::1"],
    ["ipv6", "::ffff:192.0.2.1", "12345::1"],
    ["int32", 2147483647, 2147483648],
    ["int64", 9007199254740991, 1.5],
    ["byte", "aGVsbG8=", "not base64!"],
  ] as const)("%s accepts %s and refuses %s", (format, good, bad) => {
    expect(passes(format, good)).toBe(true);
    expect(passes(format, bad)).toBe(false);
  });

  it("a string format says nothing about a number, and a number format nothing about a string", () => {
    expect(passes("date", 5)).toBe(true);
    expect(passes("int32", "five")).toBe(true);
  });
});
