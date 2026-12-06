/**
 * The search surface (design-pr7 4.7, 5.7): when the whole tool list would cost a client more than `maxListTokens`
 * (default 12,000), the server lists four meta tools instead of one tool per operation: `<slug>_search` finds
 * operations, `<slug>_describe` shows one tool in full, `<slug>_read` runs a read, `<slug>_write` runs anything else.
 * The same chooseMode runs at generate time on the same numbers, so the kit owner sees which surface a default client
 * gets.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import type { IdentityRow, OperationRow, OutputContract, SafetyClass, TableSource } from "../core/row.js";
import type { TypeLookup } from "../core/shapes.js";
import { eraFeatures, MODERN_REVISION } from "./era.js";
import type { OutputSchemas } from "./results.js";
import { argLayout, estimateTokens, toolDefinition, type ToolAnnotations, type ToolDefinition } from "./tools.js";

export type SurfaceMode = "tools" | "search";
export const DEFAULT_MAX_LIST_TOKENS = 12_000;
export const DEFAULT_SEARCH_LIMIT = 10;
export const MAX_SEARCH_LIMIT = 50;

/** tools when the list fits, else search; an explicit mode wins. */
export function chooseMode(advertisedListTokens: number, config: { mode?: SurfaceMode | "auto"; maxListTokens: number }): SurfaceMode {
  if (config.mode === "tools" || config.mode === "search") return config.mode;
  return advertisedListTokens <= config.maxListTokens ? "tools" : "search";
}

/**
 * The prefix of the meta tools: the kit's slug in the snake case the operation tools use ("adyen-checkout" gives
 * adyen_checkout_search), so one server never lists two case styles.
 */
export function toolPrefix(identity: Pick<IdentityRow, "slug">): string {
  const slug = identity.slug.replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  return (slug || "api").slice(0, 100);
}

export interface MetaToolNames { search: string; describe: string; read: string; write: string; whoami: string }

export function metaToolNames(identity: Pick<IdentityRow, "slug">): MetaToolNames {
  const prefix = toolPrefix(identity);
  return { search: `${prefix}_search`, describe: `${prefix}_describe`, read: `${prefix}_read`, write: `${prefix}_write`, whoami: `${prefix}_whoami` };
}

export interface MetaToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** The shape of a successful result, when it is one fixed shape (the run tools return each operation's own). */
  outputSchema?: Record<string, unknown>;
  annotations: ToolAnnotations;
}

const RUN_INPUT = {
  type: "object",
  properties: {
    tool: { type: "string", minLength: 1, description: "The tool name the search result gave." },
    arguments: { type: "object", description: "The tool's arguments, as its description shows." },
  },
  required: ["tool"],
  additionalProperties: false,
};

/** What the search tool returns: SearchHit per result. */
const SEARCH_OUTPUT = {
  type: "object",
  properties: {
    results: {
      type: "array",
      items: {
        type: "object",
        properties: {
          operation: { type: "string" },
          tool: { type: "string" },
          summary: { type: "string" },
          access: { type: "string" },
          required: { type: "array", items: { type: "string" } },
        },
        required: ["operation", "tool", "access", "required"],
      },
    },
  },
  required: ["results"],
};

/** What the describe tool returns: the tool's definition, its access class and the run tool that calls it. */
const DESCRIBE_OUTPUT = {
  type: "object",
  properties: {
    name: { type: "string" },
    title: { type: "string" },
    description: { type: "string" },
    inputSchema: { type: "object" },
    outputSchema: { type: "object" },
    annotations: { type: "object" },
    access: { type: "string" },
    run: { type: "string" },
  },
  required: ["name", "description", "inputSchema", "access", "run"],
};

/** The four meta tools of the search surface. */
export function metaTools(identity: Pick<IdentityRow, "slug" | "product">): MetaToolDefinition[] {
  const names = metaToolNames(identity);
  const product = identity.product;
  return [
    {
      name: names.search,
      title: `Search the ${product} operations`.slice(0, 80),
      description: `Finds ${product} operations by words in their name, route or summary. Returns tool names with their access class and required arguments; describe a tool before calling it.`,
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", minLength: 1, description: "Words to look for, such as a resource name or an action." },
          limit: { type: "integer", minimum: 1, maximum: MAX_SEARCH_LIMIT, description: `How many results, ${DEFAULT_SEARCH_LIMIT} by default.` },
        },
        required: ["query"],
        additionalProperties: false,
      },
      outputSchema: SEARCH_OUTPUT,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
      name: names.describe,
      title: `Describe one ${product} operation`.slice(0, 80),
      description: `Shows one tool in full: its description, argument schema and access class.`,
      inputSchema: { type: "object", properties: { tool: RUN_INPUT.properties.tool }, required: ["tool"], additionalProperties: false },
      outputSchema: DESCRIBE_OUTPUT,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
      name: names.read,
      title: `Run a ${product} read`.slice(0, 80),
      description: `Runs one operation whose access class is read. Refuses any other.`,
      inputSchema: RUN_INPUT,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    {
      name: names.write,
      title: `Run a ${product} change`.slice(0, 80),
      description: `Runs one operation that changes data. Calls that move money or delete need human approval for each call.`,
      inputSchema: RUN_INPUT,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
  ];
}

export interface SearchHit { operation: string; tool: string; summary?: string; access: SafetyClass; required: string[] }

function words(text: string): string[] {
  return text.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 1);
}

function score(row: OperationRow, query: readonly string[]): number {
  if (!query.length) return 0;
  const name = new Set(words(`${row.mcp.tool} ${row.cli.path.join(" ")} ${row.operationId ?? ""}`));
  const route = new Set(words(`${row.method} ${row.path}`));
  const summary = new Set(words(`${row.mcp.title} ${row.prose.summary ?? ""}`));
  let total = 0;
  for (const word of query) {
    if (name.has(word)) total += 3;
    else if ([...name].some((item) => item.startsWith(word))) total += 2;
    if (route.has(word)) total += 2;
    if (summary.has(word)) total += 1;
  }
  return total;
}

/** The operations best matching `query`, best first, ties in table order. Only rows `include` accepts. */
export async function searchOperations(table: TableSource, query: string, limit: number, include: (row: OperationRow) => boolean = () => true): Promise<SearchHit[]> {
  const terms = words(query);
  const hits: Array<{ hit: SearchHit; score: number; order: number }> = [];
  let order = 0;
  for await (const row of table.all()) {
    order += 1;
    if (!include(row)) continue;
    const points = score(row, terms);
    if (points <= 0) continue;
    const required = argLayout(row).args.filter((arg) => arg.required).map((arg) => arg.name);
    hits.push({ hit: { operation: row.key, tool: row.mcp.tool, ...(row.prose.summary ? { summary: row.mcp.title } : {}), access: row.safety.class, required }, score: points, order });
  }
  hits.sort((a, b) => b.score - a.score || a.order - b.order);
  return hits.slice(0, Math.max(1, Math.min(MAX_SEARCH_LIMIT, limit))).map((entry) => entry.hit);
}

/* ------------------------------------------------------------------------
 * The list plan: which surface a client gets, and how much schema each tool may show
 * --------------------------------------------------------------------- */

/** The richest client: titles and output schemas. The list is measured as this client would receive it. */
const RICHEST = eraFeatures(MODERN_REVISION, {});
/** The schema budget of one tool when the whole list fits easily. */
export const GENEROUS_TOOL_CHARS = 8_000;
/** Below this many characters of argument schema per tool, the search surface serves a client better. */
export const MIN_TOOL_CHARS = 600;

export interface ListPlan {
  mode: SurfaceMode;
  /** Estimated tokens of tools/list in tools mode, at `toolChars`. */
  tokens: number;
  /** The advertised argument-schema budget of each tool, in characters. */
  toolChars: number;
  tools: number;
}

/** What a list is measured from. Synchronous, so the generator measures on the same function the server runs. */
export interface ListInputs {
  rows: readonly OperationRow[];
  typesFor(row: OperationRow): TypeLookup;
  describe(row: OperationRow): string;
  contractOf(row: OperationRow): OutputContract;
  outputSchemas: OutputSchemas;
  /** Tools listed beside the operation tools in tools mode (whoami): they count against the budget too. */
  alwaysListed?: readonly object[];
}

/** The definitions of `rows` at a per-tool schema budget, and their estimated tokens as one tools/list result. */
export function measureList(inputs: ListInputs, toolChars: number): { definitions: ToolDefinition[]; tokens: number } {
  const definitions: ToolDefinition[] = [];
  for (const row of inputs.rows) {
    definitions.push(toolDefinition(row, inputs.typesFor(row), inputs.contractOf(row), RICHEST, { maxAdvertisedChars: toolChars, description: inputs.describe(row), outputSchemas: inputs.outputSchemas }));
  }
  return { definitions, tokens: estimateTokens(JSON.stringify({ tools: [...definitions, ...(inputs.alwaysListed ?? [])] })) };
}

/** Steps of the search for the largest per-tool cap that fits; the cap found is within 1/2^8 of the best. */
const CAP_SEARCH_STEPS = 8;

/** The largest per-tool schema cap in [fits, GENEROUS_TOOL_CHARS) whose list is still within `maxListTokens`. */
function largestFittingCap(inputs: ListInputs, fits: number, fitsTokens: number, maxListTokens: number): { toolChars: number; tokens: number } {
  let best = { toolChars: fits, tokens: fitsTokens };
  let low = fits;
  let high = GENEROUS_TOOL_CHARS;
  for (let step = 0; step < CAP_SEARCH_STEPS && high - low > 1; step += 1) {
    const middle = Math.floor((low + high) / 2);
    const tokens = measureList(inputs, middle).tokens;
    if (tokens <= maxListTokens) {
      best = { toolChars: middle, tokens };
      low = middle;
    } else high = middle;
  }
  return best;
}

/**
 * The plan for one list: tools mode at a generous schema budget when it fits; else tools mode with each tool's schema
 * cut to the largest cap that keeps the list within the budget, when an even share is still useful; else search. An explicit mode is kept, with the
 * budget that serves it best.
 */
export function planToolList(inputs: ListInputs, config: { mode: SurfaceMode | "auto"; maxListTokens: number }): ListPlan {
  const tools = inputs.rows.length;
  if (config.mode === "search") return { mode: "search", tokens: 0, toolChars: GENEROUS_TOOL_CHARS, tools };
  const generous = measureList(inputs, GENEROUS_TOOL_CHARS);
  if (generous.tokens <= config.maxListTokens) return { mode: "tools", tokens: generous.tokens, toolChars: GENEROUS_TOOL_CHARS, tools };
  // The share of the budget left for argument schemas once every tool's fixed parts are counted.
  const fixed = estimateTokens(JSON.stringify({ tools: [...generous.definitions.map((definition) => ({ ...definition, inputSchema: {} })), ...(inputs.alwaysListed ?? [])] }));
  const share = Math.floor(((config.maxListTokens - fixed) * 4) / Math.max(1, tools));
  if (share >= MIN_TOOL_CHARS) {
    const fitted = measureList(inputs, share);
    if (fitted.tokens <= config.maxListTokens) {
      // An even share leaves unused the budget of every tool whose schema is smaller than its share: raise the cap
      // while the whole list still fits, so the largest schemas keep more of their fields.
      const raised = largestFittingCap(inputs, share, fitted.tokens, config.maxListTokens);
      return { mode: "tools", tokens: raised.tokens, toolChars: raised.toolChars, tools };
    }
    if (config.mode === "tools") return { mode: "tools", tokens: fitted.tokens, toolChars: share, tools };
  }
  if (config.mode === "tools") return { mode: "tools", tokens: generous.tokens, toolChars: GENEROUS_TOOL_CHARS, tools };
  return { mode: "search", tokens: generous.tokens, toolChars: GENEROUS_TOOL_CHARS, tools };
}
