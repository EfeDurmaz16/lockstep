import { formatInspect } from "../adapter.js";
import { graphDigest } from "../graph/hash.js";
import { graphOfView } from "../graph/legacy.js";
import { graphLines } from "../graph/serialize.js";
import { GRAPH_FORMAT, type ApiGraph } from "../graph/types.js";
import type { CommandContext } from "./registry.js";
import { loadProjectApi, warnIfStub } from "./shared.js";

/** The `model` block of `inspect --json` (design-pr3 3.15): what the graph holds and what it costs. The bench reads the size gate here. */
export interface InspectModel {
  readonly format: typeof GRAPH_FORMAT;
  readonly digest: string;
  readonly inputBytes: number;
  /** Bytes of graph.ndjson for this graph, counted line by line; the file is not written. */
  readonly graphBytes: number;
  readonly types: number;
  readonly operations: number;
  readonly declaredOperations: number;
  /** Diagnostic rows by severity (an aggregated row is one row). */
  readonly diagnostics: { readonly operation: number; readonly degraded: number; readonly info: number };
  readonly hints: {
    /** Operations whose owner declared a group, a method or an x-lockstep-name. */
    readonly operationsWithOwnerName: number;
    /** Operations paged by the strategy their owner declared. */
    readonly paginationDeclared: number;
  };
}

/**
 * Which reader each loss list of `inspect --json` comes from. Two readers report loss until PR 9 and PR 10: the graph's
 * own rows (model.diagnostics, what graph.ndjson holds) and the legacy loss scan (src/graph/legacy-loss.ts),
 * v1's rows for what the legacy emitters still drop. They count different things, so the JSON names them.
 * DECISIONS.md, 2026-11-23.
 */
export const INSPECT_LIST_SOURCES = {
  omitted: "operations the graph refused, in v1's order and wording (the legacy view)",
  degraded: "the legacy loss scan, src/graph/legacy-loss.ts: v1's rows for what the legacy emitters drop; the text output, the README fidelity section and generate print these",
  "model.diagnostics": "the graph's own lowering rows by severity, as graph.ndjson holds them",
} as const;

export function inspectModel(graph: ApiGraph): InspectModel {
  let graphBytes = 0;
  for (const line of graphLines(graph)) graphBytes += Buffer.byteLength(line) + 1;
  const diagnostics = { operation: 0, degraded: 0, info: 0 };
  for (const row of graph.diagnostics) diagnostics[row.severity] += 1;
  const operations = [...graph.operations.values()];
  return {
    format: GRAPH_FORMAT,
    digest: graphDigest(graph),
    inputBytes: graph.source.inputBytes,
    graphBytes,
    types: graph.types.size,
    operations: graph.operations.size,
    declaredOperations: graph.source.declaredOperations,
    diagnostics,
    hints: {
      operationsWithOwnerName: operations.filter(({ grouping: { hints } }) => Boolean(hints?.group || hints?.method || hints?.lockstepName)).length,
      paginationDeclared: operations.filter((node) => node.pagination?.source === "owner-hint").length,
    },
  };
}

export async function run({ argv }: CommandContext): Promise<void> {
  // The spec is read once: the legacy view prints the text, and the graph it holds is the model block. inspect
  // counts and lists, which read the same in both views (byte for byte on every fixture, example and smoke
  // spec), so it takes the by-reference view and builds no copy of a component per use.
  const api = loadProjectApi(argv, { mode: "by-reference" });
  const graph = (): ApiGraph => graphOfView(api);
  // Hidden: the model block alone (design-pr3 G2.2).
  if (argv.includes("--graph")) {
    process.stdout.write(`${JSON.stringify(inspectModel(graph()), null, 2)}\n`);
    warnIfStub(argv);
    return;
  }
  if (argv.includes("--json")) {
    const model = inspectModel(graph());
    const summary = {
      name: api.name,
      version: api.version,
      baseUrl: api.baseUrl,
      auth: api.auth,
      operations: api.source.operationCount,
      resources: api.resources.length,
      schemas: Object.keys(api.schemas).length,
      omitted: api.omitted ?? [],
      degraded: api.degraded ?? [],
      sources: INSPECT_LIST_SOURCES,
      model,
    };
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } else {
    process.stdout.write(formatInspect(api));
  }
  warnIfStub(argv);
}
