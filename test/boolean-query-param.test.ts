import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { generateSurfaces } from "../src/generate.js";
import { writeGenerated } from "../src/write.js";
import { strictTypeErrors } from "../src/check.js";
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
    const sdk = generateSurfaces(parseOpenApi("b", SPEC), { sanitizeIds: true }).files["sdk.ts"] ?? "";
    const dir = mkdtempSync(join(tmpdir(), "bq-"));
    writeGenerated(dir, { "sdk.ts": sdk });
    expect(strictTypeErrors(dir, ["sdk.ts"])).toEqual([]);
  });
});
