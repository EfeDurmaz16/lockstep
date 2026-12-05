import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { writeGenerated } from "../src/write.js";
import { strictTypeErrors } from "../src/typecheck.js";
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

// A required, string-typed page size, walked over a next link that drops it. The
// pager re-reads the limit from that link, so the value it carries is undefined and
// the emitted key must disappear with it: `String(undefined)` would put the literal
// "undefined" on the wire, and the Python pager omits the key here.
const REQUIRED_LIMIT_SPEC = JSON.stringify({
  openapi: "3.0.3", info: { title: "P", version: "1" }, servers: [{ url: "https://p.example" }],
  paths: { "/things": { get: {
    operationId: "listThings",
    parameters: [
      { name: "page", in: "query", schema: { type: "integer" } },
      { name: "per_page", in: "query", required: true, schema: { type: "string" } },
    ],
    responses: { "200": { description: "ok", content: { "application/json": { schema: {
      type: "object",
      properties: {
        items: { type: "array", items: { type: "object", required: ["id"], properties: { id: { type: "string" } } } },
        next: { type: "string", nullable: true },
      },
    } } } } },
    "x-pagination": { style: "page", param: "page", limitParam: "per_page" },
  } } },
});

describe("pagination coerces the injected value to the query param type", () => {
  it("strict-compiles a page-style pager over a string page param", () => {
    const ir = parseOpenApi("p", SPEC);
    // sdk.ts re-exports the module tree; the whole kit is written so the compiler follows it.
    const dir = mkdtempSync(join(tmpdir(), "pag-"));
    writeGenerated(dir, generateSurfaces(ir, { sanitizeIds: true }).files);
    expect(strictTypeErrors(dir, ["sdk.ts"])).toEqual([]);
  });

  // The walk itself (first page without a page number, then page=2, page=3, the page size kept) is wire behavior
  // the shared vectors pin: pagination/page-number-three-pages and pagination/page-size-kept.
  it("strict-compiles a page pager over a required string page size", () => {
    const dir = mkdtempSync(join(tmpdir(), "pag-required-limit-"));
    writeGenerated(dir, generateSurfaces(parseOpenApi("required-limit", REQUIRED_LIMIT_SPEC), { sanitizeIds: true }).files);
    expect(strictTypeErrors(dir, ["sdk.ts"])).toEqual([]);
  });
});
