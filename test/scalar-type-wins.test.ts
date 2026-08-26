import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { generateSurfaces } from "../src/generate.js";
import { operationsOf } from "../src/ir.js";

// Some specs attach documentation-only `properties` to a scalar param schema.
// The declared type must win: a string param with stray properties stays a
// string, so the page pager can inject its counter (byautomata.io).
const SPEC = JSON.stringify({
  openapi: "3.0.3", info: { title: "S", version: "1" }, servers: [{ url: "https://s.example" }],
  paths: { "/search": { get: {
    operationId: "search",
    parameters: [
      { name: "page", in: "query", required: true, schema: { type: "string", default: "0", properties: { link: { type: "string" } } } },
      { name: "per_page", in: "query", schema: { type: "integer" } },
    ],
    responses: { "200": { description: "ok", content: { "application/json": { schema: {
      type: "object", properties: { items: { type: "array", items: { type: "object", properties: { id: { type: "string" } } } } },
    } } } } },
  } } },
});

describe("a declared scalar type wins over stray sibling properties", () => {
  it("keeps the param a string and emits no phantom object interface", () => {
    const ir = parseOpenApi("s", SPEC);
    const op = operationsOf(ir).find((o) => o.id === "search");
    expect(op?.queryParams.find((p) => p.name === "page")?.schema.kind).toBe("string");
    const sdk = generateSurfaces(ir, { sanitizeIds: true }).files["sdk.ts"] ?? "";
    expect(sdk).not.toContain("ParamsPage {");
  });
});
