import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { writeGenerated } from "../src/write.js";
import { startReferenceServer } from "../src/serve.js";
import { runLocalCheck } from "../src/check.js";
import { fatIr } from "../src/mcp-budget.js";
import { loadProjectFile } from "../src/project.js";

const ir = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));

interface Tool {
  name: string;
  description: string;
  inputSchema: { type: string; properties: Record<string, unknown>; required?: string[] };
}

interface ToolResult {
  content: { type: string; text: string }[];
  isError?: boolean;
}

interface McpModule {
  tools: Tool[];
  listTools: () => Tool[];
  callTool: (name: string, args: Record<string, unknown>) => Promise<ToolResult>;
  execute?: (code: string) => Promise<unknown>;
}

function writeClassicKit(): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-mcpc-"));
  writeGenerated(dir, generateSurfaces(ir, { mcpMode: "classic" }).files);
  for (const name of ["sdk.ts", "mcp.ts"] as const) {
    const js = ts.transpileModule(readFileSync(join(dir, name), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      fileName: name,
    }).outputText;
    writeFileSync(join(dir, name.replace(".ts", ".js")), js);
  }
  return dir;
}

describe("classic MCP mode", () => {
  it("stays opt in: the default kit is code mode", () => {
    const mcp = generateSurfaces(ir).files["mcp.ts"] ?? "";
    expect(mcp).toContain("export async function execute");
    expect(mcp).toContain('"name": "search"');
  });

  it("emits one tool per operation with input schemas from the IR", () => {
    const files = generateSurfaces(ir, { mcpMode: "classic" }).files;
    const mcp = files["mcp.ts"] ?? "";
    expect(mcp).not.toContain("runInNewContext");
    const listed = mcp.match(/export const tools = (\[[\s\S]*?\]) as const;/)?.[1] ?? "";
    const tools = JSON.parse(listed) as Tool[];
    expect(tools).toHaveLength(ir.source.operationCount);
    const get = tools.find((tool) => tool.name === "customers_get");
    expect(get?.inputSchema).toEqual({
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    });
    const list = tools.find((tool) => tool.name === "orders_list");
    expect(list?.inputSchema.properties).toMatchObject({ limit: { type: "integer" }, cursor: { type: "string" } });
    expect(list?.inputSchema.required ?? []).toEqual([]);
    const create = tools.find((tool) => tool.name === "customers_create");
    expect(create?.inputSchema.required).toEqual(["body"]);
    expect(create?.inputSchema.properties.body).toMatchObject({
      type: "object",
      required: ["email", "name"],
      properties: {
        email: { type: "string", format: "email" },
        name: { type: "string" },
        phone: { type: ["string", "null"] },
      },
    });
    expect(files["AGENTS.md"]).toContain("one tool definition and dispatch branch per modeled operation");
    expect(files["AGENTS.md"]).toContain("through shared `callTool`");
    expect(files["AGENTS.md"]).not.toContain("`search` then `execute`");
  });

  it("agrees with the SDK on live HTTP (claim 3)", async () => {
    const dir = writeClassicKit();
    const server = await startReferenceServer(ir);
    const previousUrl = process.env.HARBOR_BASE_URL;
    const previousToken = process.env.HARBOR_API_KEY;
    process.env.HARBOR_BASE_URL = server.url;
    process.env.HARBOR_API_KEY = server.token;
    try {
      const sdkMod = await import(pathToFileURL(join(dir, "sdk.js")).href);
      const mcpMod = (await import(pathToFileURL(join(dir, "mcp.js")).href)) as McpModule;
      const Client = sdkMod[clientClassName(ir)] as new (opts: { baseUrl: string; apiKey?: string }) => {
        customers: { get: (id: string) => Promise<unknown> };
        orders: { list: (params?: { limit?: number }) => Promise<{ items: unknown[]; body: unknown }> };
      };
      const client = new Client({ baseUrl: server.url, apiKey: server.token });

      const got = await client.customers.get("customer_1");
      const tool = await mcpMod.callTool("customers_get", { id: "customer_1" });
      expect(tool.isError).toBeUndefined();
      expect(tool.content[0]?.text).toBe(JSON.stringify(got));

      // A native list resolves to a Page (design-pr6 4.12); the tool answers with the page the API sent, its body.
      const listed = await client.orders.list({ limit: 1 });
      const toolList = await mcpMod.callTool("orders_list", { limit: 1 });
      expect(listed.items).toHaveLength(1);
      expect(toolList.content[0]?.text).toBe(JSON.stringify(listed.body));

      expect(mcpMod.listTools()).toHaveLength(ir.source.operationCount);

      const missing = await mcpMod.callTool("customers_get", { id: "missing" });
      expect(missing.isError).toBe(true);
      expect(JSON.parse(missing.content[0]?.text ?? "{}")).toMatchObject({ status: 404 });
      await expect(mcpMod.callTool("not_a_tool", {})).rejects.toThrow(/unknown tool/);
      await expect(mcpMod.callTool("customers_get", {})).rejects.toThrow(/id is required/);
    } finally {
      if (previousUrl === undefined) delete process.env.HARBOR_BASE_URL;
      else process.env.HARBOR_BASE_URL = previousUrl;
      if (previousToken === undefined) delete process.env.HARBOR_API_KEY;
      else process.env.HARBOR_API_KEY = previousToken;
      await server.close();
    }
  }, 30_000);

  it("keeps claim 3 pointed at the surface the kit ships", async () => {
    const stub = parseOpenApi("customer", readFileSync(resolve("examples/customer/openapi.yaml"), "utf8"));
    const files = generateSurfaces(stub, { sanitizeIds: true, mcpMode: "classic" }).files;
    const report = await runLocalCheck(stub, { limit: 4, files });
    const claim = report.claims.find((row) => row.id === "3");
    expect(claim?.title).toBe("selected direct mcp.ts tool calls match the SDK");
    expect(claim?.ok, claim?.detail).toBe(true);
    expect(claim?.detail).toContain("tool call");
  }, 30_000);

  it("refuses classic mode above the 15 tool cap", () => {
    expect(() => generateSurfaces(fatIr(40), { mcpMode: "classic" })).toThrow(
      /classic MCP mode refuses 40 operations.*cap is 15/i,
    );
    expect(() => generateSurfaces(fatIr(40))).not.toThrow();
  });

  it("keeps code mode flat, caps its search results, and caps classic tool definitions", () => {
    const code = generateSurfaces(fatIr(40)).files["mcp.ts"] ?? "";
    const codeCatalog = JSON.parse(code.match(/export const catalog = (\[[\s\S]*?\]) as const;/)?.[1] ?? "[]") as unknown[];
    const codeTools = JSON.parse(code.match(/export const tools = (\[[\s\S]*?\]) as const;/)?.[1] ?? "[]") as unknown[];
    expect(codeCatalog).toHaveLength(40);
    expect(codeTools).toHaveLength(2);
    expect(code).toContain("value.slice(0, 15)");

    const classic = generateSurfaces(fatIr(15), { mcpMode: "classic" }).files["mcp.ts"] ?? "";
    const classicTools = JSON.parse(classic.match(/export const tools = (\[[\s\S]*?\]) as const;/)?.[1] ?? "[]") as unknown[];
    expect(classicTools).toHaveLength(15);
    expect(classic.match(/export async function callTool/g)).toHaveLength(1);
    expect(() => generateSurfaces(fatIr(16), { mcpMode: "classic" })).toThrow(/cap is 15/i);
  });

  it("reads the mode from the project file", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-mcpp-"));
    const path = join(dir, "lockstep.yaml");
    writeFileSync(path, "name: demo\napi:\n  spec: ./openapi.yaml\ngenerate:\n  out: .\n  mcp: classic\n");
    expect(loadProjectFile(path).mcpMode).toBe("classic");

    writeFileSync(path, "name: demo\ngenerate:\n  out: .\n");
    expect(loadProjectFile(path).mcpMode).toBe("code");

    writeFileSync(path, "name: demo\ngenerate:\n  out: .\n  mcp: tools\n");
    expect(() => loadProjectFile(path)).toThrow(/generate.mcp/);
  });

  it("records the mode in the kit project file so regenerate stays put", () => {
    const files = generateSurfaces(ir, { mcpMode: "classic", specText: "openapi: 3.0.0\n" }).files;
    expect(files["lockstep.yaml"]).toContain("mcp: classic");
    expect(generateSurfaces(ir, { specText: "openapi: 3.0.0\n" }).files["lockstep.yaml"]).not.toContain("mcp:");
  });
});
