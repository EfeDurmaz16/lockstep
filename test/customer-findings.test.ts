import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { generateSurfaces } from "../src/generate.js";
import { writeGenerated } from "../src/write.js";
import { strictTypeErrors } from "../src/check.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Cloudflare class: a paginated success that is a UNION whose error-envelope
// member lacks the items key. The pager's rows read must still compile.
const UNION_PAGE = JSON.stringify({
  openapi: "3.0.3", info: { title: "U", version: "1" }, servers: [{ url: "https://u.example" }],
  paths: { "/logs": { get: {
    operationId: "listLogs",
    parameters: [
      { name: "page", in: "query", schema: { type: "integer" } },
      { name: "per_page", in: "query", schema: { type: "integer" } },
    ],
    responses: { "200": { description: "ok", content: { "application/json": { schema: { oneOf: [
      { type: "object", properties: { errors: { type: "array", items: { type: "object" } } }, required: ["errors"] },
      { type: "object", properties: { result: { type: "array", items: { type: "object", properties: { id: { type: "string" } } } } } },
    ] } } } } },
  } } },
});

// ElevenLabs class: no securityScheme anywhere; the key is a header parameter
// on every operation. The constructor token must flow into that header.
const HEADER_KEY = JSON.stringify({
  openapi: "3.1.0", info: { title: "E", version: "1" }, servers: [{ url: "https://e.example" }],
  paths: {
    "/a": { get: { operationId: "getA", parameters: [{ name: "xi-api-key", in: "header", schema: { type: "string" } }], responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } } } },
    "/b": { get: { operationId: "getB", parameters: [{ name: "xi-api-key", in: "header", schema: { type: "string" } }], responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } } } },
  },
});

describe("customer-run findings stay fixed", () => {
  it("compiles a pager over a union page whose error member lacks the items key", () => {
    const files = generateSurfaces(parseOpenApi("u", UNION_PAGE), { sanitizeIds: true }).files;
    const dir = mkdtempSync(join(tmpdir(), "cf-"));
    writeGenerated(dir, { "sdk.ts": files["sdk.ts"] ?? "" });
    expect(strictTypeErrors(dir, ["sdk.ts"])).toEqual([]);
  });

  it("infers a key-shaped header parameter as the auth when no scheme is declared", () => {
    const ir = parseOpenApi("e", HEADER_KEY);
    expect(ir.authScheme).toEqual({ kind: "apiKey", in: "header", name: "xi-api-key" });
    const sdk = generateSurfaces(ir, { sanitizeIds: true }).files["sdk.ts"] ?? "";
    expect(sdk).toContain('headers["xi-api-key"] = this.options.token');
  });
});
