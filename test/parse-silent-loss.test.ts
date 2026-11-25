import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { operationsOf, type ApiIR, type Omission } from "../src/ir.js";
import { parseOpenApi } from "./helpers/compat.js";

/**
 * The constructs the adversarial review found that changed the generated type
 * or the wire and produced no row. Each one is now either read, or named.
 */

const rowsOf = (ir: ApiIR, construct: string): Omission[] => (ir.degraded ?? []).filter((row) => row.construct === construct);

const oas3 = (extra: Record<string, unknown>): string => JSON.stringify({
  openapi: "3.1.0",
  info: { title: "Loss", version: "1" },
  ...extra,
});

const reviewSpec = oas3({
  paths: {
    "/a": {
      post: {
        operationId: "createA",
        parameters: [
          { name: "Accept", in: "header", required: true, schema: { type: "string", enum: ["application/vnd.a+json"] } },
          { name: "Content-Type", in: "header", schema: { type: "string" } },
          { name: "path", in: "query", allowReserved: true, schema: { type: "string" } },
          { name: "flag", in: "query", allowEmptyValue: true, schema: { type: "boolean" } },
        ],
        requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/AnyOfReq" } } } },
        responses: { "200": { description: "ok", content: { "application/json": { schema: { $ref: "#/components/schemas/NE" } } } } },
      },
    },
  },
  components: {
    schemas: {
      AnyOfReq: {
        type: "object",
        properties: { a: { type: "string" }, b: { type: "string" } },
        anyOf: [{ required: ["a"] }, { required: ["b"] }],
      },
      NE: { type: "string", enum: [null, "a"] },
      Mixed: { enum: [1, "a", true] },
      Fixed: { const: 3 },
      Flags: { enum: [true] },
      Encoded: { type: "string", contentMediaType: "application/json", contentSchema: { type: "object" } },
      Odd: { type: "object", properties: { id: { type: "string" } }, "x-vendor": 1, sealed: true },
      Pet: {
        type: "object",
        properties: { kind: { type: "string" } },
        oneOf: [{ $ref: "#/components/schemas/Cat" }, { $ref: "#/components/schemas/Dog" }],
      },
      Cat: { type: "object", properties: { meow: { type: "boolean" } } },
      Dog: { type: "object", properties: { bark: { type: "boolean" } } },
    },
  },
});

describe("constructs that changed the type or the wire in silence", () => {
  const ir = parseOpenApi("review.json", reviewSpec);
  const op = operationsOf(ir).find((candidate) => candidate.id === "createA")!;

  it("reads an object whose anyOf arms only add required, instead of union[any, any]", () => {
    expect(op.body).toMatchObject({ kind: "object", properties: { a: { kind: "string" }, b: { kind: "string" } } });
    expect(ir.schemas.AnyOfReq?.kind).toBe("object");
    expect(rowsOf(ir, "schema.constraintUnion")).toMatchObject([{ pointer: "#/components/schemas/AnyOfReq/anyOf", severity: "degraded" }]);
  });

  it("names properties beside a oneOf of real arms, which the arms do not carry", () => {
    expect(rowsOf(ir, "schema.unionSiblings")).toMatchObject([{ pointer: "#/components/schemas/Pet", reason: expect.stringContaining("(oneOf)") }]);
  });

  it("reads null in an enum as nullable", () => {
    expect(ir.schemas.NE).toMatchObject({ kind: "string", enum: ["a"], nullable: true });
    expect(op.success).toMatchObject({ kind: "string", nullable: true });
  });

  it("names enum members dropped by type, and non-string const and enum values", () => {
    expect(rowsOf(ir, "schema.mixedEnum")).toMatchObject([{ pointer: "#/components/schemas/Mixed/enum", reason: expect.stringContaining("boolean, number members") }]);
    const pinned = rowsOf(ir, "schema.constValue");
    expect(pinned).toHaveLength(1);
    expect(pinned[0]).toMatchObject({ count: 2, reason: expect.stringContaining("const, enum") });
  });

  it("names contentSchema", () => {
    expect(rowsOf(ir, "schema.contentSchema")).toMatchObject([{ count: 1, pointer: "#/components/schemas/Encoded/contentSchema" }]);
  });

  it("names a required transport header as degraded and an optional one as info", () => {
    const rows = rowsOf(ir, "parameter.transportHeader");
    expect(rows.map((row) => [row.reason.match(/\((.+)\)$/)?.[1], row.severity])).toEqual([["Accept", "degraded"], ["Content-Type", "info"]]);
    expect(op.headerParams.map((param) => param.name)).toEqual([]);
  });

  it("names allowReserved and allowEmptyValue", () => {
    expect(rowsOf(ir, "parameter.allowReserved")).toMatchObject([{ pointer: "#/paths/~1a/post/parameters/2/allowReserved", path: "/a", method: "post" }]);
    expect(rowsOf(ir, "parameter.allowEmptyValue")).toMatchObject([{ count: 1, severity: "info" }]);
  });

  it("names a keyword outside the allow list, and not an x- extension", () => {
    const rows = rowsOf(ir, "keyword.unknown");
    expect(rows).toMatchObject([{ severity: "info", count: 1, pointer: "#/components/schemas/Odd/sealed", reason: expect.stringContaining("schema sealed") }]);
  });
});

describe("Swagger 2 constructs that were read wrong in silence", () => {
  const spec = JSON.stringify({
    swagger: "2.0",
    info: { title: "S2", version: "1" },
    host: "api.test",
    paths: {
      "/notes": {
        post: {
          operationId: "createNote",
          consumes: ["application/xml"],
          parameters: [{ name: "body", in: "body", schema: { $ref: "#/definitions/Note" } }],
          responses: { "200": { description: "ok", schema: { $ref: "#/definitions/Note" } } },
        },
      },
      "/notes/{id}/file": {
        get: {
          operationId: "downloadNote",
          produces: ["application/octet-stream"],
          parameters: [{ name: "id", in: "path", required: true, type: "string" }],
          responses: { "200": { description: "ok", schema: { type: "file" } } },
        },
      },
    },
    definitions: {
      Note: { type: "object", discriminator: "kind", required: ["kind"], properties: { kind: { type: "string" } } },
    },
  });
  const ir = parseOpenApi("s2.json", spec);

  it("names a body sent as JSON to an operation that consumes no JSON", () => {
    expect(rowsOf(ir, "requestBody.unsendableContent")).toMatchObject([{ path: "/notes", method: "post", pointer: "#/paths/~1notes/post/consumes", severity: "degraded" }]);
  });

  it("names a string discriminator and a file response", () => {
    expect(rowsOf(ir, "schema.discriminatorName")).toMatchObject([{ pointer: "#/definitions/Note/discriminator" }]);
    expect(rowsOf(ir, "response.file")).toMatchObject([{ path: "/notes/{id}/file", method: "get" }]);
  });
});

describe("what the keyword-ablation oracle found", () => {
  it("sets server URL variables to their defaults instead of sending https://{region}.sentry.io", () => {
    const ir = parseOpenApi("sentry.json", readFileSync(new URL("./fixtures/parse-fidelity/sentry.json", import.meta.url), "utf8"));
    expect(ir.baseUrl).toBe("https://us.sentry.io");
    expect(rowsOf(ir, "servers.variables")[0]?.reason).toContain("(https://{region}.sentry.io is https://us.sentry.io)");
    const undefaulted = parseOpenApi("u.json", oas3({ servers: [{ url: "https://{tenant}.api.test" }], paths: {} }));
    expect(undefaulted.baseUrl).toBe("https://{tenant}.api.test");
  });

  it("names an event-stream schema that a JSON response beside it shadows", () => {
    const ir = parseOpenApi("s.json", oas3({
      paths: {
        "/responses": {
          post: {
            operationId: "createResponse",
            responses: {
              "200": {
                description: "ok",
                content: {
                  "application/json": { schema: { type: "object", properties: { id: { type: "string" } } } },
                  "text/event-stream": { schema: { type: "object", properties: { event: { type: "string" } } } },
                },
              },
            },
          },
        },
      },
    }));
    expect(operationsOf(ir)[0]?.stream).toBe(true);
    expect(rowsOf(ir, "response.streamSchema")).toMatchObject([{ pointer: "#/paths/~1responses/post/responses/200/content/text~1event-stream", method: "post" }]);
  });

  it("names a Swagger 2 operation that produces no JSON, and form fields sent to one that consumes no form", () => {
    const ir = parseOpenApi("s2.json", JSON.stringify({
      swagger: "2.0",
      info: { title: "S2", version: "1" },
      host: "api.test",
      paths: {
        "/feed": { get: { operationId: "feed", produces: ["application/xml"], responses: { "200": { description: "ok", schema: { type: "object" } } } } },
        "/login": {
          post: {
            operationId: "login",
            consumes: ["application/xml"],
            parameters: [{ name: "user", in: "formData", type: "string" }],
            responses: { "200": { description: "ok" } },
          },
        },
      },
    }));
    expect(rowsOf(ir, "response.unreadableContent")).toMatchObject([{ path: "/feed", pointer: "#/paths/~1feed/get/produces" }]);
    expect(rowsOf(ir, "requestBody.unsendableContent")).toMatchObject([{ path: "/login", reason: expect.stringContaining("formData is sent as a form; consumes application/xml") }]);
  });
});
