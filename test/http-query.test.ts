import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { formatInspect } from "../src/adapter.js";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { asyncClientClassName, clientClassName } from "../src/legacy-emit/plan.js";
import { compare, runHttp, runPython, runTs, type Step } from "./helpers/legacy/harness.js";
import { operationsOf } from "../src/ir.js";
import { startReferenceServer } from "../src/serve.js";
import { writeGenerated } from "../src/write.js";
import { pythonEntryInDir } from "../src/py-sdk/entry.js";
import { cliProcessEnv, kebab } from "../src/cli-kit/model.js";

const DROPPED_SPEC = `openapi: 3.1.0
info: { title: Dropped, version: "1" }
paths:
  /widgets:
    get:
      operationId: listWidgets
      responses: { "200": { description: ok } }
    head:
      operationId: headWidgets
      responses: { "200": { description: ok } }
    options:
      operationId: optionsWidgets
      responses: { "200": { description: ok } }
    trace:
      operationId: traceWidgets
      responses: { "200": { description: ok } }
`;

const QUERY_SPEC = `openapi: 3.2.0
info: { title: Widget Search, version: "1" }
servers:
  - url: http://127.0.0.1
paths:
  /widgets/search:
    query:
      operationId: searchWidgets
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [filter]
              properties:
                filter: { type: string }
      responses:
        "200":
          description: matches
          content:
            application/json:
              schema:
                type: object
                required: [filter, count]
                properties:
                  filter: { type: string }
                  count: { type: integer }
`;

interface CatalogEntry {
  operationId: string;
  resource: string;
  verb: string;
  method: string;
}

describe("methods the compiler does not model", () => {
  it("records every path item operation it refuses", () => {
    const ir = parseOpenApi("dropped", DROPPED_SPEC);
    expect(operationsOf(ir).map((op) => op.id)).toEqual(["listWidgets"]);
    expect(ir.omitted).toMatchObject([
      { method: "head", path: "/widgets", reason: "method not supported" },
      { method: "options", path: "/widgets", reason: "method not supported" },
      { method: "trace", path: "/widgets", reason: "method not supported" },
    ]);
  });

  it("names the refused operations in inspect", () => {
    const report = formatInspect(parseOpenApi("dropped", DROPPED_SPEC));
    expect(report).toContain("3 spec operations omitted");
    expect(report).toContain("HEAD /widgets");
    expect(report).toContain("TRACE /widgets");
  });

  it("names the refused operations in the generated README", () => {
    const files = generateSurfaces(parseOpenApi("dropped", DROPPED_SPEC)).files;
    expect(files["README.md"]).toContain("The spec declares 3 operations this package does not cover yet:");
    expect(files["README.md"]).toContain("HEAD /widgets");
  });

  it("omits nothing for a spec the compiler models in full", () => {
    expect(parseOpenApi("query", QUERY_SPEC).omitted).toBeUndefined();
  });
});

describe("HTTP QUERY", () => {
  it("parses a QUERY operation as a safe, idempotent, body-carrying read", () => {
    const ir = parseOpenApi("query", QUERY_SPEC);
    const op = operationsOf(ir).find((item) => item.id === "searchWidgets");
    expect(op?.method).toBe("query");
    expect(op?.idempotent).toBe(true);
    expect(op?.destructive).toBe(false);
    expect(op?.body).toBeDefined();
  });

  it("agrees across HTTP, TypeScript, both Python clients, the CLI, and MCP execute", async () => {
    const ir = parseOpenApi("query", QUERY_SPEC);
    const dir = mkdtempSync(join(tmpdir(), "lockstep-query-"));
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    writeGenerated(dir, files);
    const server = await startReferenceServer(ir);
    const body = { filter: "blue" };
    const steps: Step[] = [{ name: "search widgets", operationId: "searchWidgets", args: {}, body }];
    const previousUrl = process.env.WIDGET_SEARCH_BASE_URL;
    process.env.WIDGET_SEARCH_BASE_URL = server.url;
    try {
      const http = await runHttp(ir, steps, server.url);
      expect(http[0]?.error).toBeUndefined();
      expect(http[0]?.request?.method).toBe("QUERY");
      // The reference server echoes the request body into the success shape, so a
      // dropped body would come back as the seeded value instead of "blue".
      expect((http[0]?.value as { filter?: string }).filter).toBe("blue");

      const ts = await runTs(join(dir, "sdk.ts"), clientClassName(ir), ir, steps, server.url);
      const py = await runPython(pythonEntryInDir(dir), clientClassName(ir), ir, steps, server.url);
      const pyAsync = await runPython(pythonEntryInDir(dir), asyncClientClassName(ir), ir, steps, server.url);
      expect(ts[0]?.error).toBeUndefined();
      expect(py[0]?.error).toBeUndefined();
      expect(pyAsync[0]?.error).toBeUndefined();
      expect(compare(http, [...ts, ...py, ...pyAsync], ir.schemas).mismatches).toEqual([]);
      expect(ts[0]?.request?.headers["idempotency-key"]).toBeUndefined();

      const mcp = (await import(pathToFileURL(join(dir, "mcp.ts")).href)) as {
        catalog: readonly CatalogEntry[];
        execute: (code: string) => Promise<unknown>;
      };
      const entry = mcp.catalog.find((item) => item.operationId === "searchWidgets");
      if (!entry) throw new Error("QUERY operation missing from the MCP catalog");
      expect(entry.method).toBe("QUERY");

      // execFile, not spawnSync: the reference server shares this process's event loop.
      const cli = await promisify(execFile)(
        process.execPath,
        [join(dir, "cli.ts"), kebab(entry.resource), kebab(entry.verb), "--data", JSON.stringify(body), "--json"],
        { env: { ...process.env, ...cliProcessEnv(files, server.url) } },
      );
      expect(cli.stderr).toBe("");
      expect(JSON.parse(cli.stdout)).toEqual(http[0]?.value);

      const executed = await mcp.execute(
        `async () => client.${entry.resource}.${entry.verb}(${JSON.stringify(body)})`,
      );
      expect(executed).toEqual(http[0]?.value);
    } finally {
      if (previousUrl === undefined) delete process.env.WIDGET_SEARCH_BASE_URL;
      else process.env.WIDGET_SEARCH_BASE_URL = previousUrl;
      await server.close();
    }
  });
});
