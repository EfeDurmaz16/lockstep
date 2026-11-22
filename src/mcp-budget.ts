import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ApiIR, Operation } from "./ir.js";
import { mcpToolsListJson } from "./legacy-emit/mcp-code.js";

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function fatOperation(index: number): Operation {
  return {
    id: `getItem${index}`,
    name: "items.get",
    kind: "get",
    method: "get",
    path: `/items/${index}/{id}`,
    pathParams: [{ name: "id", schema: { kind: "string", nullable: false }, required: true }],
    queryParams: [],
    headerParams: [],
    cookieParams: [],
    bodyRequired: false,
    success: {
      kind: "object",
      properties: { id: { kind: "string", nullable: false } },
      required: ["id"],
      additional: false,
      nullable: false,
    },
    successStatus: 200,
    destructive: false,
    idempotent: true,
    errorStatuses: [404],
  };
}

export function fatIr(ops: number): ApiIR {
  return {
    name: "Fat",
    version: "1",
    baseUrl: "https://example.test",
    auth: "none",
    resources: [
      {
        name: "items",
        singular: "item",
        operations: Array.from({ length: ops }, (_, index) => fatOperation(index)),
      },
    ],
    schemas: {},
    source: { openapi: "3.0.3", pathCount: ops, operationCount: ops },
  };
}

export interface McpBudgetRow {
  id: string;
  ops: number;
  tools: number;
  chars: number;
  tokens: number;
}

export function measureMcpBudget(id: string, ir: ApiIR): McpBudgetRow {
  const json = mcpToolsListJson(ir);
  const tools = (JSON.parse(json) as { name: string }[]).length;
  return {
    id,
    ops: ir.source.operationCount,
    tools,
    chars: json.length,
    tokens: estimateTokens(json),
  };
}

export function formatMcpTokenReport(rows: McpBudgetRow[]): string {
  return [
    "# MCP token budget",
    "",
    "Always-loaded code-mode `tools/list` is `search` plus `execute`; search returns at most 15 catalog rows per call. Classic mode refuses more than 15 modeled operations. Tokens are chars/4.",
    "",
    "| Spec | ops | tools | chars | tokens |",
    "| --- | ---: | ---: | ---: | ---: |",
    ...rows.map((row) => `| ${row.id} | ${row.ops} | ${row.tools} | ${row.chars} | ${row.tokens} |`),
    "",
    "The catalog stays in process. tools/list must not grow with operation count.",
    "",
  ].join("\n");
}

export function writeMcpTokenReport(repo: string, rows: McpBudgetRow[]): string {
  const dir = join(repo, "experiments/mcp");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "TOKEN.md"), formatMcpTokenReport(rows));
  writeFileSync(join(dir, "token.json"), `${JSON.stringify({ rows }, null, 2)}\n`);
  return join(dir, "TOKEN.md");
}
