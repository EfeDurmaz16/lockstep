import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { strictTypeErrors } from "../src/check.js";
import { generateSurfaces } from "../src/generate.js";
import { parseOpenApi } from "../src/parse.js";
import { writeGenerated } from "../src/write.js";

// Body properties and header params whose wire names differ only by a character
// an identifier sanitizer (jsIdent) would fold to the same identifier: `user.name`
// vs `user-name` both sanitize to `user_name`, and `X-Trace.Id` vs `X-Trace-Id`
// both sanitize to `X_Trace_Id`. Keyed by the wire name and quoted when the key
// is not a plain identifier, each survives as its own property, so the request
// body interface and the headers bag can never collapse into a duplicate-property
// type that fails to compile.
const SPEC = JSON.stringify({
  openapi: "3.0.3",
  info: { title: "Collide", version: "1" },
  servers: [{ url: "https://collide.example" }],
  paths: {
    "/things": {
      post: {
        operationId: "makeThing",
        parameters: [
          { name: "X-Trace.Id", in: "header", schema: { type: "string" } },
          { name: "X-Trace-Id", in: "header", schema: { type: "string" } },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["user.name", "DateCreated<"],
                properties: {
                  "user.name": { type: "string" },
                  "user-name": { type: "string" },
                  "DateCreated<": { type: "string" },
                },
              },
            },
          },
        },
        responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } },
      },
    },
  },
});

const SURFACES = ["sdk.ts", "cli.ts", "mcp.ts"];

function written(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-s3-dupid-"));
  writeGenerated(dir, files);
  return dir;
}

describe("body and header wire names never collapse into a duplicate-property type", () => {
  const files = generateSurfaces(parseOpenApi("collide.json", SPEC)).files;
  const sdk = files["sdk.ts"] ?? "";

  it("keeps both merge-prone body properties as distinct quoted keys", () => {
    expect(sdk).toContain('"user.name":');
    expect(sdk).toContain('"user-name"?:');
    expect(sdk).toContain('"DateCreated<":');
  });

  it("keeps both merge-prone header params as distinct quoted keys", () => {
    expect(sdk).toContain('"X-Trace.Id"?:');
    expect(sdk).toContain('"X-Trace-Id"?:');
  });

  it("strict-compiles with 0 errors: no duplicate-identifier collision", () => {
    const errors = strictTypeErrors(written(files), SURFACES);
    expect(errors, "node types must be installed for this suite").toBeDefined();
    expect(errors).toEqual([]);
  });
});
