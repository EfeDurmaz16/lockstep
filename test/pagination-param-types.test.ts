import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { generateSurfaces } from "../src/generate.js";
import { writeGenerated } from "../src/write.js";
import { strictTypeErrors } from "../src/check.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A page-style paginator over a param the spec types as a string: the injected
// counter must be coerced to string, or the generated call fails to type-check.
const SPEC = JSON.stringify({
  openapi: "3.0.3", info: { title: "P", version: "1" }, servers: [{ url: "https://p.example" }],
  paths: { "/things": { get: {
    operationId: "listThings",
    parameters: [{ name: "page", in: "query", schema: { type: "string" } }, { name: "per_page", in: "query", schema: { type: "integer" } }],
    responses: { "200": { description: "ok", content: { "application/json": { schema: {
      type: "object", properties: { items: { type: "array", items: { type: "object", properties: { id: { type: "string" } } } } },
    } } } } },
    "x-pagination": { style: "page", param: "page" },
  } } },
});

describe("pagination coerces the injected value to the query param type", () => {
  it("strict-compiles a page-style pager over a string page param", () => {
    const ir = parseOpenApi("p", SPEC);
    const sdk = generateSurfaces(ir, { sanitizeIds: true }).files["sdk.ts"] ?? "";
    const dir = mkdtempSync(join(tmpdir(), "pag-"));
    writeGenerated(dir, { "sdk.ts": sdk });
    expect(strictTypeErrors(dir, ["sdk.ts"])).toEqual([]);
  });
});
