import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { seededIds } from "./helpers/reference.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { writeGenerated } from "../src/write.js";
import { scoreDirectory } from "../bench/lab/dx-score.js";
import { startReferenceServer } from "../src/serve.js";
import { fatIr, measureMcpBudget, writeMcpTokenReport } from "../src/mcp-budget.js";
import { packageRoot } from "../src/project.js";

const spec = readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8");
const ir = parseOpenApi("harbor", spec);

interface ToolResult {
  content: { type: string; text: string }[];
  isError?: boolean;
}

function writeHarborMcp(): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-mcpb-"));
  writeGenerated(dir, generateSurfaces(ir).files);
  for (const name of ["sdk.ts", "mcp.ts"] as const) {
    const js = ts.transpileModule(readFileSync(join(dir, name), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      fileName: name,
    }).outputText;
    writeFileSync(join(dir, name.replace(".ts", ".js")), js);
  }
  return dir;
}

describe("generated MCP behavior", () => {
  it("writes AGENTS.md with check and generate (MCP-06)", () => {
    const files = generateSurfaces(ir).files;
    expect(files["AGENTS.md"]).toContain("lockstep check");
    expect(files["AGENTS.md"]).toContain("lockstep generate");
    const dir = mkdtempSync(join(tmpdir(), "lockstep-agents-"));
    writeGenerated(dir, files);
    const report = scoreDirectory(dir);
    expect(report.results.find((row) => row.id === "MCP-06")?.status).toBe("pass");
  });

  it("makes execute JSON equal the SDK on Harbor (claim 3)", async () => {
    const dir = writeHarborMcp();
    const server = await startReferenceServer(ir);
    const previousUrl = process.env.HARBOR_BASE_URL;
    const previousToken = process.env.HARBOR_API_KEY;
    process.env.HARBOR_BASE_URL = server.url;
    process.env.HARBOR_API_KEY = server.token;
    try {
      const sdkMod = await import(pathToFileURL(join(dir, "sdk.js")).href);
      const mcpMod = (await import(pathToFileURL(join(dir, "mcp.js")).href)) as {
        execute: (code: string) => Promise<unknown>;
        search: (code: string) => Promise<unknown>;
      };
      const Client = sdkMod[clientClassName(ir)] as new (opts: { baseUrl: string; apiKey?: string }) => {
        customers: { get: (id: string) => Promise<unknown>; list: () => Promise<unknown> };
      };
      const client = new Client({ baseUrl: server.url, apiKey: server.token });
      const [id] = await seededIds(server, "/v1/customers");
      const got = await client.customers.get(id!);
      const listed = await client.customers.list();
      const execGet = await mcpMod.execute(`async () => client.customers.get(${JSON.stringify(id)})`);
      const execList = await mcpMod.execute(`async () => client.customers.list()`);
      expect(JSON.stringify(execGet)).toBe(JSON.stringify(got));
      expect(JSON.stringify(execList)).toBe(JSON.stringify(listed));
      const miss = await mcpMod.search(`async () => spec.filter((op) => op.operationId === "not_a_real_operation")`);
      expect(miss).toEqual([]);
      const capped = await mcpMod.search(`async () => Array.from({ length: 40 }, (_, index) => index)`);
      expect(capped).toEqual(Array.from({ length: 15 }, (_, index) => index));
    } finally {
      if (previousUrl === undefined) delete process.env.HARBOR_BASE_URL;
      else process.env.HARBOR_BASE_URL = previousUrl;
      if (previousToken === undefined) delete process.env.HARBOR_API_KEY;
      else process.env.HARBOR_API_KEY = previousToken;
      await server.close();
    }
  });

  it("returns isError on an API 4xx and throws on protocol mistakes (MCP-08)", async () => {
    const dir = writeHarborMcp();
    const server = await startReferenceServer(ir);
    const previousUrl = process.env.HARBOR_BASE_URL;
    const previousToken = process.env.HARBOR_API_KEY;
    process.env.HARBOR_BASE_URL = server.url;
    process.env.HARBOR_API_KEY = server.token;
    try {
      const mcpMod = (await import(pathToFileURL(join(dir, "mcp.js")).href)) as {
        callTool: (name: string, args: { code?: string }) => Promise<ToolResult>;
      };
      const failed = await mcpMod.callTool("execute", { code: `async () => client.customers.get("missing")` });
      expect(failed.isError).toBe(true);
      expect(JSON.parse(failed.content[0]?.text ?? "{}")).toMatchObject({ status: 404 });
      await expect(mcpMod.callTool("docs", { code: `async () => 1` })).rejects.toThrow(/unknown tool/);
      await expect(mcpMod.callTool("execute", {})).rejects.toThrow(/code is required/);
    } finally {
      if (previousUrl === undefined) delete process.env.HARBOR_BASE_URL;
      else process.env.HARBOR_BASE_URL = previousUrl;
      if (previousToken === undefined) delete process.env.HARBOR_API_KEY;
      else process.env.HARBOR_API_KEY = previousToken;
      await server.close();
    }
  });

  it("keeps tools/list flat on a 2000-operation spec", () => {
    const harbor = measureMcpBudget("harbor", ir);
    const fat = measureMcpBudget("fat-2000", fatIr(2000));
    expect(harbor.tools).toBe(2);
    expect(fat.tools).toBe(2);
    expect(fat.ops).toBe(2000);
    expect(fat.tokens).toBeLessThan(3000);
    expect(Math.abs(fat.tokens - harbor.tokens)).toBeLessThan(80);
    const path = writeMcpTokenReport(packageRoot(), [harbor, fat]);
    expect(readFileSync(path, "utf8")).toContain("fat-2000");
    const dir = mkdtempSync(join(tmpdir(), "lockstep-mcp08-"));
    writeGenerated(dir, generateSurfaces(ir).files);
    const report = scoreDirectory(dir);
    expect(report.results.find((row) => row.id === "MCP-08")?.status).toBe("pass");
    expect(report.results.find((row) => row.id === "MCP-02")?.status).toBe("pass");
  }, 60_000);
});
