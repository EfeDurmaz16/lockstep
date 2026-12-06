import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { strictTypeErrors } from "../src/typecheck.js";
import { viewKit, specView } from "./helpers/kit-gen.js";
import { writeGenerated } from "../src/write.js";

// The kit CLI and MCP server modules (agent/), which import the SDK, compile beside it.
const SURFACES = ["sdk.ts", "agent/cli.ts", "agent/mcp-server.ts"];

// (i) a cursor-paginated list op whose cursor param is numeric (offset), so the pager's
// `cursor` variable is inferred narrow while looseNext returns string | number, and
// (ii) a paginated list op with a required query param, so the pager's params argument
// must not carry a `= {}` default. Both shapes must strict-compile.
const SPEC = JSON.stringify({
  openapi: "3.1.0",
  info: { title: "Pager", version: "1" },
  servers: [{ url: "https://pager.example" }],
  paths: {
    "/items": {
      get: {
        operationId: "listItems",
        parameters: [
          { name: "offset", in: "query", schema: { type: "integer" } },
          { name: "limit", in: "query", schema: { type: "integer" } },
        ],
        responses: {
          "200": {
            description: "ok",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["results"],
                  properties: {
                    next: { type: "string", nullable: true },
                    results: {
                      type: "array",
                      items: { type: "object", required: ["id"], properties: { id: { type: "string" } } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/reports": {
      get: {
        operationId: "listReports",
        parameters: [
          { name: "projectId", in: "query", required: true, schema: { type: "string" } },
          { name: "cursor", in: "query", schema: { type: "string" } },
          { name: "limit", in: "query", schema: { type: "integer" } },
        ],
        responses: {
          "200": {
            description: "ok",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["data"],
                  properties: {
                    next_cursor: { type: "string", nullable: true },
                    data: {
                      type: "array",
                      items: { type: "object", required: ["id"], properties: { id: { type: "string" } } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
});

function written(): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-s1-pager-"));
  writeGenerated(dir, viewKit(specView("pager.json", SPEC), { sanitizeIds: true }).files);
  return dir;
}

describe("S1 pagination helpers strict-compile", () => {
  it("emits a cursor pager and a required-param pager with zero strict type errors", () => {
    const errors = strictTypeErrors(written(), SURFACES);
    expect(errors, "node types must be installed for this suite").toBeDefined();
    expect(errors, (errors ?? []).map((row) => `${row.file}:${row.line} ${row.message}`).join("\n")).toEqual([]);
  });
});
