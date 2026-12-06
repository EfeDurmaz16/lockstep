/**
 * mcp/tools.snapshot.json (design-pr7 4.10, 5.14): every tool as the richest client (protocol 2026-07-28) gets it
 * under the default settings, from the same toolDefinition the server runs: name, title, description, the advertised
 * argument schema at the planned budget, the output schema, annotations, toolset and old names. A regeneration that
 * changes what a client sees shows as a diff of this file, which PR 8 classifies.
 *
 * One tool per line, so a diff names the tools that changed.
 */
import type { JsonSchema } from "../../kit-runtime/core/json-schema.js";
import type { ContractStatus, KitTable } from "../../kit-runtime/core/row.js";
import { MODERN_REVISION, PROTOCOL_VERSIONS, eraFeatures } from "../../kit-runtime/mcp/era.js";
import { metaToolNames, type SurfaceMode } from "../../kit-runtime/mcp/search.js";
import { toolDefinition, type ToolAnnotations } from "../../kit-runtime/mcp/tools.js";
import type { McpPlan } from "./plan.js";

export const SNAPSHOT_SCHEMA = "lockstep.mcp-tools/1" as const;

export interface ToolSnapshot {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  outputSchema?: JsonSchema;
  annotations: ToolAnnotations;
  toolset: string;
  aliases: string[];
  access: string;
  contract: ContractStatus;
}

export interface ToolsSnapshotFile {
  schema: typeof SNAPSHOT_SCHEMA;
  graph: string;
  /** The surface a default client gets, and the list it was measured as. */
  mode: SurfaceMode;
  listTokens: number;
  toolChars: number;
  maxListTokens: number;
  protocols: string[];
  /** The meta tools: the search surface's four, and whoami, which every surface lists. */
  metaTools: string[];
  tools: ToolSnapshot[];
}

const RICHEST = eraFeatures(MODERN_REVISION, {});

/** Every tool of the plan, as the richest client receives it. */
export function toolSnapshots(plan: McpPlan): ToolSnapshot[] {
  return plan.rows.map((row) => {
    const contract = plan.contractOf(row);
    const definition = toolDefinition(row, plan.types, contract, RICHEST, { maxAdvertisedChars: plan.list.toolChars, description: plan.describe(row), outputSchemas: "verified" });
    return {
      name: definition.name,
      title: definition.title,
      description: definition.description,
      inputSchema: definition.inputSchema,
      ...(definition.outputSchema ? { outputSchema: definition.outputSchema } : {}),
      annotations: definition.annotations,
      toolset: row.mcp.toolset,
      aliases: [...(row.mcp.aliases ?? [])],
      access: row.safety.class,
      contract: contract.status,
    };
  });
}

export function snapshotFile(table: KitTable, plan: McpPlan): ToolsSnapshotFile {
  const names = metaToolNames(table.identity);
  return {
    schema: SNAPSHOT_SCHEMA,
    graph: table.graph,
    mode: plan.list.mode,
    listTokens: plan.list.tokens,
    toolChars: plan.list.toolChars,
    maxListTokens: plan.maxListTokens,
    protocols: [...PROTOCOL_VERSIONS],
    metaTools: [names.search, names.describe, names.read, names.write, names.whoami],
    tools: toolSnapshots(plan),
  };
}

/** The file's text: the header members on their own lines, then one tool per line. */
export function snapshotText(file: ToolsSnapshotFile): string {
  const { tools, ...head } = file;
  const headLines = Object.entries(head).map(([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)},`);
  const toolLines = tools.map((tool, index) => `    ${JSON.stringify(tool)}${index < tools.length - 1 ? "," : ""}`);
  return ["{", ...headLines, `  "tools": [`, ...toolLines, "  ]", "}", ""].join("\n");
}
