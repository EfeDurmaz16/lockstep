import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { strictTypeErrors } from "../src/typecheck.js";
import { viewKit, specView } from "./helpers/kit-gen.js";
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

// The kit CLI and MCP server modules (agent/), which import the SDK, compile beside it.
const SURFACES = ["sdk.ts", "agent/cli.ts", "agent/mcp-server.ts"];

function written(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-s3-dupid-"));
  writeGenerated(dir, files);
  return dir;
}

/** Strict tsc over a probe that calls the kit through its sdk.ts re-export. */
function probeErrors(dir: string, source: string): string[] {
  writeFileSync(join(dir, "probe.ts"), source);
  return (strictTypeErrors(dir, ["probe.ts"]) ?? [{ file: "", line: 0, message: "no @types/node" }]).map((row) => `${row.file}:${row.line} ${row.message}`);
}

describe("body and header wire names never collapse into a duplicate-property type", () => {
  const files = viewKit(specView("collide.json", SPEC)).files;

  // Body fields and header params share the one params object (design-pr6 6.6), keyed by wire name where the
  // wire name is the SDK name: each of the five merge-prone names is its own property, the required ones required.
  it("keeps every merge-prone body property and header param as its own key, through the compiler", () => {
    const dir = written(files);
    const manifest = JSON.parse(files["surface-manifest.v2.json"] ?? "{}") as { operations: { key: string; ts: { path: string[] } }[] };
    const make = manifest.operations.find((row) => row.key === "POST /things")!.ts.path.join(".");
    expect(probeErrors(dir, `import { CollideClient } from "./sdk.ts";
const client = new CollideClient({ apiKey: "k" });
export const all = client.${make}({ "user.name": "a", "user-name": "b", "DateCreated<": "c", "X-Trace.Id": "d", "X-Trace-Id": "e" });
export const required = client.${make}({ "user.name": "a", "DateCreated<": "c" });
// @ts-expect-error user.name is required and is not user-name
export const folded = client.${make}({ "user-name": "b", "DateCreated<": "c" });
`)).toEqual([]);
  });

  it("strict-compiles with 0 errors: no duplicate-identifier collision", () => {
    const errors = strictTypeErrors(written(files), SURFACES);
    expect(errors, "node types must be installed for this suite").toBeDefined();
    expect(errors).toEqual([]);
  });
});
