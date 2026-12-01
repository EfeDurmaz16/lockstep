import { describe, expect, it } from "vitest";
import { formatInspect } from "../src/adapter.js";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { operationsOf } from "../src/ir.js";

const DROPPED_SPEC = `openapi: 3.1.0
info: { title: Dropped, version: "1" }
paths:
  /widgets:
    get:
      operationId: listWidgets
      responses: { "200": { description: ok } }
    head:
      operationId: headWidgets
      responses: { "200": { description: ok } }
    options:
      operationId: optionsWidgets
      responses: { "200": { description: ok } }
    trace:
      operationId: traceWidgets
      responses: { "200": { description: ok } }
`;

const QUERY_SPEC = `openapi: 3.2.0
info: { title: Widget Search, version: "1" }
servers:
  - url: http://127.0.0.1
paths:
  /widgets/search:
    query:
      operationId: searchWidgets
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [filter]
              properties:
                filter: { type: string }
      responses:
        "200":
          description: matches
          content:
            application/json:
              schema:
                type: object
                required: [filter, count]
                properties:
                  filter: { type: string }
                  count: { type: integer }
`;

describe("methods the compiler does not model", () => {
  it("records every path item operation it refuses", () => {
    const ir = parseOpenApi("dropped", DROPPED_SPEC);
    expect(operationsOf(ir).map((op) => op.id)).toEqual(["listWidgets"]);
    expect(ir.omitted).toMatchObject([
      { method: "head", path: "/widgets", reason: "method not supported" },
      { method: "options", path: "/widgets", reason: "method not supported" },
      { method: "trace", path: "/widgets", reason: "method not supported" },
    ]);
  });

  it("names the refused operations in inspect", () => {
    const report = formatInspect(parseOpenApi("dropped", DROPPED_SPEC));
    expect(report).toContain("3 spec operations omitted");
    expect(report).toContain("HEAD /widgets");
    expect(report).toContain("TRACE /widgets");
  });

  it("names the refused operations in the generated README", () => {
    const files = generateSurfaces(parseOpenApi("dropped", DROPPED_SPEC)).files;
    expect(files["README.md"]).toContain("The spec declares 3 operations this package does not cover yet:");
    expect(files["README.md"]).toContain("HEAD /widgets");
  });

  it("omits nothing for a spec the compiler models in full", () => {
    expect(parseOpenApi("query", QUERY_SPEC).omitted).toBeUndefined();
  });
});

describe("HTTP QUERY", () => {
  it("parses a QUERY operation as a safe, idempotent, body-carrying read", () => {
    const ir = parseOpenApi("query", QUERY_SPEC);
    const op = operationsOf(ir).find((item) => item.id === "searchWidgets");
    expect(op?.method).toBe("query");
    expect(op?.idempotent).toBe(true);
    expect(op?.destructive).toBe(false);
    expect(op?.body).toBeDefined();
  });

});
