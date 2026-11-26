import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { strictTypeErrors } from "../src/typecheck.js";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { writeGenerated } from "../src/write.js";

const SURFACES = ["sdk.ts", "cli.ts", "mcp.ts"];

// Two shapes that used to emit broken pagers, mirroring airbyte.local_config:
//   (a) a POST list op with a REQUIRED body plus a cursor query param. A pager only
//       accepts a query, so it called the list method with the body missing (TS2554)
//       or the query where the body belongs (TS2353).
//   (b) a paginated GET list op (listConnections) whose deprecated pager id is
//       `listAllConnections`, which collides with a sibling op literally named
//       listAllConnections -> two definitions with one identifier (TS2393).
const SPEC = JSON.stringify({
  openapi: "3.1.0",
  info: { title: "Pager Required Args", version: "1" },
  servers: [{ url: "https://pager.example" }],
  paths: {
    "/v1/connections/list": {
      post: {
        operationId: "listConnectionsForWorkspace",
        parameters: [
          { name: "cursor", in: "query", schema: { type: "string" } },
          { name: "limit", in: "query", schema: { type: "integer" } },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { type: "object", required: ["workspaceId"], properties: { workspaceId: { type: "string" } } },
            },
          },
        },
        responses: {
          "200": {
            description: "ok",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["connections"],
                  properties: {
                    next_cursor: { type: "string", nullable: true },
                    connections: { type: "array", items: { type: "object", required: ["id"], properties: { id: { type: "string" } } } },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/v1/connections": {
      get: {
        operationId: "listConnections",
        parameters: [
          { name: "workspace", in: "query", required: true, schema: { type: "string" } },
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
                  required: ["connections"],
                  properties: {
                    next_cursor: { type: "string", nullable: true },
                    connections: { type: "array", items: { type: "object", required: ["id"], properties: { id: { type: "string" } } } },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/v1/things/list": {
      post: {
        tags: ["Things"],
        operationId: "listThings",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["filter"],
                properties: {
                  filter: { type: "string" },
                  page: { type: "integer" },
                  limit: { type: "integer" },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "ok",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["things"],
                  properties: {
                    things: { type: "array", items: { type: "object", required: ["id"], properties: { id: { type: "string" } } } },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/v1/connections/all": {
      get: {
        operationId: "listAllConnections",
        responses: {
          "200": {
            description: "ok",
            content: {
              "application/json": {
                schema: { type: "array", items: { type: "object", required: ["id"], properties: { id: { type: "string" } } } },
              },
            },
          },
        },
      },
    },
  },
});

function written(): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-pager-req-"));
  writeGenerated(dir, generateSurfaces(parseOpenApi("pager.json", SPEC), { sanitizeIds: true }).files);
  return dir;
}

describe("pagers never break on required args", () => {
  const dir = written();

  it("(a) a required-body list op with a cursor query param strict-compiles", () => {
    const errors = strictTypeErrors(dir, SURFACES);
    expect(errors, "node types must be installed for this suite").toBeDefined();
    expect(errors, (errors ?? []).map((row) => `${row.file}:${row.line} ${row.message}`).join("\n")).toEqual([]);
  });

  it("(b) no pager identifier collides with a base method identifier", () => {
    const sdk = readFileSync(join(dir, "sdk.ts"), "utf8");
    const methods = new Set<string>();
    const pagers = new Set<string>();
    for (const m of sdk.matchAll(/^\s*async (\*?)([A-Za-z0-9_$]+)\s*\(/gm)) {
      (m[1] ? pagers : methods).add(m[2]!);
    }
    const clash = [...pagers].filter((name) => methods.has(name));
    expect(clash, `pager ids also declared as base methods: ${clash.join(", ")}`).toEqual([]);
  });

  it("(c) pager examples supply required body and query inputs and strict-compile", () => {
    const sdk = readFileSync(join(dir, "sdk.ts"), "utf8");
    const examples = [...sdk.matchAll(/@example\n\s*\* (.+(?:paginate|listAll).+)$/gm)].map((match) => match[1] ?? "");
    expect(examples.some((example) => example.includes("things.paginate({ filter: \"Example filter\" })"))).toBe(true);
    expect(examples.some((example) => example.includes("connections.paginate({ workspace: \"Example workspace\" })"))).toBe(true);
    expect(examples.some((example) => example.includes("\"...\""))).toBe(false);
    const name = clientClassName(parseOpenApi("pager.json", SPEC));
    writeFileSync(join(dir, "pager-examples.ts"), `import { ${name} } from "./sdk.js";\nconst client = new ${name}();\nasync function examples(): Promise<void> {\n${examples.map((example) => `  { ${example} }`).join("\n")}\n}\nvoid examples;\n`);
    expect(strictTypeErrors(dir, ["sdk.ts", "pager-examples.ts"])).toEqual([]);
  });
});
