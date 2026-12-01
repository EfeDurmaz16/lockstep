import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { writeGenerated } from "../src/write.js";
import { strictTypeErrors } from "../src/typecheck.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A GET with a boolean query param builds a params object cast to a wire record;
// the cast must admit boolean or it fails to compile (TS2352).
const SPEC = JSON.stringify({
  openapi: "3.0.3", info: { title: "B", version: "1" }, servers: [{ url: "https://b.example" }],
  paths: { "/things/{id}": { get: {
    operationId: "getThing",
    parameters: [
      { name: "id", in: "path", required: true, schema: { type: "string" } },
      { name: "active", in: "query", schema: { type: "boolean" } },
      { name: "page", in: "query", schema: { type: "integer" } },
    ],
    responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } },
  } } },
});

describe("boolean query params compile", () => {
  it("strict-compiles a GET whose query has a boolean param", () => {
    // sdk.ts re-exports the module tree; the whole kit is written so the compiler follows it.
    const dir = mkdtempSync(join(tmpdir(), "bq-"));
    writeGenerated(dir, generateSurfaces(parseOpenApi("b", SPEC), { sanitizeIds: true }).files);
    expect(strictTypeErrors(dir, ["sdk.ts"])).toEqual([]);
  });
});
