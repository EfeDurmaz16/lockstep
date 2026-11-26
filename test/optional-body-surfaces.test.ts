import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { buildSurfacePlan } from "./helpers/compat.js";
import { spawnPython } from "../src/python-floor.js";
import { strictTypeErrors } from "../src/typecheck.js";
import { writeGenerated } from "../src/write.js";
import { cliProcessEnv } from "../src/cli-kit/model.js";

const SPEC = JSON.stringify({
  openapi: "3.0.3",
  info: { title: "Optional Body", version: "1" },
  paths: {
    "/widgets/list": {
      post: {
        operationId: "listWidgets",
        parameters: [
          { name: "cursor", in: "query", schema: { type: "string" } },
        ],
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                additionalProperties: false,
                required: ["filter"],
                properties: { filter: { type: "string" } },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "page",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["data", "next_cursor"],
                  properties: {
                    data: { type: "array", items: { type: "object", required: ["id"], properties: { id: { type: "string" } } } },
                    next_cursor: { type: "string", nullable: true },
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

interface ChildResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function collect(child: ChildProcess): Promise<ChildResult> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr?.on("data", (chunk) => { stderr += String(chunk); });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

describe("optional request bodies across generated surfaces", () => {
  it("omits the body in TS, Python, CLI, and classic MCP and refuses an unsafe pager", async () => {
    const ir = parseOpenApi("optional-body.json", SPEC);
    const operation = ir.resources.flatMap((resource) => resource.operations).find((op) => op.id === "listWidgets")!;
    const plan = buildSurfacePlan(ir).operations.find((row) => row.operationId === "listWidgets")!;
    const queryName = plan.semantic.py.inputs.query.find((field) => field.wire === "cursor")?.name;
    expect(operation.bodyRequired).toBe(false);
    expect(queryName).toBeTruthy();

    const files = generateSurfaces(ir, { sanitizeIds: true, mcpMode: "classic" }).files;
    const dir = mkdtempSync(join(tmpdir(), "lockstep-optional-body-"));
    writeGenerated(dir, files);
    expect(strictTypeErrors(dir, ["sdk.ts", "cli.ts", "mcp.ts"])).toEqual([]);
    expect(files["sdk.ts"]).not.toContain("readonly paginate =");
    expect(files["sdk.ts"]).not.toContain("readonly listAll =");
    expect(files["sdk.py"]).not.toContain("def paginate(");
    expect(files["sdk.py"]).not.toContain("def list_all(");
    expect(files["AGENTS.md"]).toContain(`${plan.semantic.ts.method}(body?, query?)`);

    for (const name of ["sdk.ts", "cli.ts", "mcp.ts"] as const) {
      const js = ts.transpileModule(readFileSync(join(dir, name), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        fileName: name,
      }).outputText;
      writeFileSync(join(dir, name.replace(".ts", ".js")), js);
    }

    const seen: Array<{ url: string; body: string }> = [];
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      request.on("end", () => {
        seen.push({ url: request.url ?? "", body: Buffer.concat(chunks).toString("utf8") });
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [], next_cursor: null }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server did not bind");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const previousUrl = process.env.OPTIONAL_BODY_BASE_URL;
    process.env.OPTIONAL_BODY_BASE_URL = baseUrl;
    try {
      const sdk = await import(`${pathToFileURL(join(dir, "sdk.js")).href}?optional-body=${Date.now()}`);
      const Client = sdk[clientClassName(ir)] as new (options: { baseUrl: string }) => Record<string, unknown>;
      const client = new Client({ baseUrl });
      const resource = client[plan.semantic.ts.resource] as Record<string, (...args: unknown[]) => Promise<unknown>>;
      await resource[plan.semantic.ts.method]!(undefined, { cursor: "ts" });

      const cli = await collect(spawn(process.execPath, [
        join(dir, "cli.js"),
        plan.cli.resource,
        plan.cli.command,
        "--cursor",
        "cli",
        "--json",
      ], { env: { ...process.env, ...cliProcessEnv(files, baseUrl) } }));
      expect(cli.status, cli.stderr).toBe(0);

      const mcp = await import(`${pathToFileURL(join(dir, "mcp.js")).href}?optional-body=${Date.now()}`) as {
        tools: Array<{ name: string; inputSchema: { required?: readonly string[] } }>;
        callTool: (name: string, args: Record<string, unknown>) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>;
      };
      const tool = mcp.tools.find((candidate) => candidate.name === `${plan.mcp.resource}_${plan.mcp.verb}`)!;
      expect(tool.inputSchema.required ?? []).not.toContain("body");
      const result = await mcp.callTool(tool.name, { cursor: "mcp" });
      expect(result.isError, result.content[0]?.text).toBeUndefined();

      const probe = [
        "import importlib.util, sys",
        "spec = importlib.util.spec_from_file_location('sdk', sys.argv[1])",
        "sdk = importlib.util.module_from_spec(spec)",
        "sys.modules['sdk'] = sdk",
        "spec.loader.exec_module(sdk)",
        `client = sdk.${clientClassName(ir)}(sys.argv[2])`,
        `resource = getattr(client, ${JSON.stringify(plan.semantic.py.resource)})`,
        "assert not hasattr(resource, 'paginate') and not hasattr(resource, 'list_all')",
        `value = getattr(resource, ${JSON.stringify(plan.semantic.py.method)})(**{${JSON.stringify(queryName)}: 'py'})`,
        "assert value == {'data': [], 'next_cursor': None}",
      ].join("\n");
      const python = await collect(spawnPython(["-c", probe, join(dir, "sdk.py"), baseUrl], {
        env: { ...process.env, UV_CACHE_DIR: "/tmp/lockstep-uv-cache" },
      }));
      expect(python.status, python.stderr || python.stdout).toBe(0);

      expect(seen).toEqual([
        { url: "/widgets/list?cursor=ts", body: "" },
        { url: "/widgets/list?cursor=cli", body: "" },
        { url: "/widgets/list?cursor=mcp", body: "" },
        { url: "/widgets/list?cursor=py", body: "" },
      ]);
    } finally {
      if (previousUrl === undefined) delete process.env.OPTIONAL_BODY_BASE_URL;
      else process.env.OPTIONAL_BODY_BASE_URL = previousUrl;
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  }, 30_000);
});
