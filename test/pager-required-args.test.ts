import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { strictTypeErrors } from "../src/typecheck.js";
import { viewKit, specView } from "./helpers/kit-gen.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { writeGenerated } from "../src/write.js";
import { planClient } from "../src/client/plan.js";
import { emitContextOf } from "../src/emit/registry.js";
import { tsPack } from "../src/emit/ts/index.js";
import { indexGraph } from "../src/graph/index.js";
import { graphOfView, legacyApi } from "../src/graph/legacy.js";
import { inputsOf } from "../src/kit/inputs.js";

// The kit CLI and MCP server modules (agent/), which import the SDK, compile beside it.
const SURFACES = ["sdk.ts", "agent/cli.ts", "agent/mcp-server.ts"];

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
  writeGenerated(dir, viewKit(specView("pager.json", SPEC), { sanitizeIds: true }).files);
  return dir;
}

describe("pagers never break on required args", () => {
  const dir = written();

  it("(a) a required-body list op with a cursor query param strict-compiles", () => {
    const errors = strictTypeErrors(dir, SURFACES);
    expect(errors, "node types must be installed for this suite").toBeDefined();
    expect(errors, (errors ?? []).map((row) => `${row.file}:${row.line} ${row.message}`).join("\n")).toEqual([]);
  });

  // (b) went with the legacy emitter: the native kit's list method is its pager, every name is declared through
  // one Scope, and a clash throws CodegenCollision at generation (test/emit-ts.test.ts).

  it("(c) pager examples supply required body and query inputs and strict-compile", () => {
    // The examples are the pack's own (LanguagePack.example), the call the docs show.
    const text = SPEC;
    const inputs = inputsOf({}, { cwd: process.cwd(), project: null, specOverride: "pager.json", specText: text });
    const graph = graphOfView(legacyApi("pager.json", { text }));
    const model = planClient(graph, inputs.client, inputs.lock);
    const ctx = emitContextOf(model, graph, indexGraph(graph), inputs, "ts");
    const examples = [...model.operations.values()].filter((op) => op.page).map((op) => tsPack.example(ctx, op.key));
    expect(examples.some((example) => /things\.\w+\(\{ filter: "[^"]+" \}\)/.test(example))).toBe(true);
    expect(examples.some((example) => /connections\.\w+\(\{[^}]*workspace: "[^"]+"/.test(example))).toBe(true);
    expect(examples.some((example) => example.includes('"..."'))).toBe(false);
    const name = clientClassName(specView("pager.json", SPEC));
    writeFileSync(join(dir, "pager-examples.ts"), `import { ${name} } from "./sdk.ts";\nconst client = new ${name}();\nasync function examples(): Promise<void> {\n${examples.map((example) => `  { ${example} }`).join("\n")}\n}\nvoid examples;\n`);
    expect(strictTypeErrors(dir, ["pager-examples.ts"])).toEqual([]);
  });
});
