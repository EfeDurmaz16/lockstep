/**
 * The MCP surface of one generation, decided once (design-pr7 5.7): which rows are tools, which surface a default
 * client gets (tools or search) and at what schema budget, each tool's description and contract status. The list is
 * measured with the kit runtime's own planToolList, the function the server runs, on the same rows, types and
 * contracts; the result is embedded in the entry so the server starts without measuring again, and printed by
 * `generate` so the kit owner sees what a default client gets.
 *
 * Reads the kit table, the generation's contract evidence and lockstep.yaml `mcp:` only.
 */
import type { GenerationInputs } from "../../kit/inputs.js";
import type { ContractEvidenceFile, KitTable, OperationRow, OutputContract } from "../../kit-runtime/core/row.js";
import { typeLookup, type TypeLookup } from "../../kit-runtime/core/shapes.js";
import type { McpKitDefaults } from "../../kit-runtime/mcp/config.js";
import { DEFAULT_MAX_LIST_TOKENS, metaToolNames, planToolList, type ListPlan, type SurfaceMode } from "../../kit-runtime/mcp/search.js";
import { whoamiTool } from "../../kit-runtime/mcp/whoami.js";
import { listedRows, serverInstructions, toolDescription } from "./describe.js";

/** The contract of an operation with no evidence. */
export const UNVERIFIED: OutputContract = Object.freeze({ status: "unverified", evidence: [] }) as OutputContract;

export interface McpPlan {
  /** The tools under the default settings, in table order. */
  readonly rows: readonly OperationRow[];
  readonly list: ListPlan;
  /** The generation's settings the list was planned with. */
  readonly mode: SurfaceMode | "auto";
  readonly maxListTokens: number;
  readonly types: TypeLookup;
  readonly contracts?: ContractEvidenceFile;
  contractOf(row: OperationRow): OutputContract;
  describe(row: OperationRow): string;
  /** What the entry embeds: lockstep.yaml `mcp:` and the measured list. */
  readonly defaults: McpKitDefaults;
}

/** lockstep.yaml `mcp:`, as the generation read it. */
export type McpProjectConfig = GenerationInputs["options"]["mcpServer"];

const cache = new WeakMap<KitTable, Map<string, McpPlan>>();

/**
 * The plan of one kit. `config` is lockstep.yaml `mcp:`; its `searchThreshold` (an operation count) is not read: the
 * surface is chosen by the measured list against `maxListTokens`.
 */
export function mcpPlan(table: KitTable, contracts: ContractEvidenceFile | undefined, config: McpProjectConfig): McpPlan {
  const key = JSON.stringify([config ?? null, contracts ?? null]);
  let byKey = cache.get(table);
  if (!byKey) {
    byKey = new Map();
    cache.set(table, byKey);
  }
  const known = byKey.get(key);
  if (known) return known;
  const { rows } = listedRows(table);
  const types = typeLookup(table.types);
  const contractOf = (row: OperationRow): OutputContract => contracts?.operations[row.key] ?? UNVERIFIED;
  const describe = (row: OperationRow): string => toolDescription(row, table);
  const mode: SurfaceMode | "auto" = config?.mode ?? "auto";
  const maxListTokens = DEFAULT_MAX_LIST_TOKENS;
  const alwaysListed = [whoamiTool(metaToolNames(table.identity).whoami, table.identity)];
  const list = planToolList({ rows, typesFor: () => types, describe, contractOf, outputSchemas: "verified", alwaysListed }, { mode, maxListTokens });
  const allow = config?.allowDestructive?.filter((selector) => selector.trim() !== "") ?? [];
  const defaults: McpKitDefaults = {
    ...(mode !== "auto" ? { mode } : {}),
    ...(config?.maxResultTokens !== undefined ? { maxResultTokens: config.maxResultTokens } : {}),
    ...(allow.length ? { allowUnapproved: allow } : {}),
    instructions: serverInstructions(table, config?.instructions, list.mode),
    listMode: list.mode,
    listTokens: list.tokens,
    toolChars: list.toolChars,
    ...(config?.serverName ? { serverName: config.serverName } : {}),
    ...(config?.title ? { title: config.title } : {}),
    // The issuers whose bearer tokens the HTTP transport accepts (design-pr7 5.15); flags may override them at start.
    ...(config?.authorization ? { authorization: config.authorization } : {}),
  };
  const plan: McpPlan = { rows, list, mode, maxListTokens, types, ...(contracts ? { contracts } : {}), contractOf, describe, defaults };
  byKey.set(key, plan);
  return plan;
}

/** The line `generate` prints about the MCP server: which surface a default client gets, and why. */
export function mcpNotice(plan: McpPlan): string {
  const { list } = plan;
  if (list.mode === "search") {
    return list.tokens > 0
      ? `MCP server: search mode. The ${list.tools} tools would take about ${list.tokens} tokens in tools/list, over the ${plan.maxListTokens} token budget, so a default client gets 4 search tools; --mode tools lists them all.`
      : `MCP server: search mode (lockstep.yaml mcp.mode), over ${list.tools} tools.`;
  }
  return `MCP server: tools mode. ${list.tools} tools take about ${list.tokens} tokens in tools/list (budget ${plan.maxListTokens}), each argument schema shown within ${list.toolChars} characters and enforced in full by the server.`;
}
