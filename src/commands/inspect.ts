import { legacySummary } from "../graph/legacy.js";
import { graphDigest } from "../graph/hash.js";
import type { Digest } from "../source/document.js";
import { GRAPH_FORMAT, type ApiGraph } from "../graph/types.js";
import type { CommandContext } from "./registry.js";
import { loadProjectApi, loadProjectGraph, warnIfStub } from "./spec-load.js";

/**
 * The `model` block of `inspect --json` (design-pr3 3.15): what the graph holds. `inspect --graph` prints the
 * block alone and adds what the graph costs to write, `graphBytes`; the size gate reads it there.
 */
export interface InspectModel {
  readonly format: typeof GRAPH_FORMAT;
  readonly digest: string;
  readonly inputBytes: number;
  /**
   * Bytes of graph.ndjson for this graph, counted line by line; the file is not written. Only when asked for
   * (`--graph`): the count takes packing every record, which on a large spec cost more than reading the spec.
   */
  readonly graphBytes?: number;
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

/**
 * `measured` is measureGraph(graph) when the caller wants the size: that one pass packs every record and hashes
 * every node, so the digest is read from it. Without it the digest alone is computed (every node hashed once,
 * no record packed) and the block has no graphBytes.
 */
export function inspectModel(graph: ApiGraph, measured?: { readonly digest: Digest; readonly bytes: number }): InspectModel {
  const digest = measured?.digest ?? graphDigest(graph);
  const graphBytes = measured?.bytes;
  const diagnostics = { operation: 0, degraded: 0, info: 0 };
  for (const row of graph.diagnostics) diagnostics[row.severity] += 1;
  const operations = [...graph.operations.values()];
  return {
    format: GRAPH_FORMAT,
    digest,
    inputBytes: graph.source.inputBytes,
    ...(graphBytes !== undefined ? { graphBytes } : {}),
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
  // Hidden: the model block alone, with the size of the graph file (design-pr3 G2.2).
  if (argv.includes("--graph")) {
    // Loaded here: only the size needs the graph file's writer.
    const { measureGraph } = await import("../graph/serialize.js");
    const { graph } = loadProjectGraph(argv);
    process.stdout.write(`${JSON.stringify(inspectModel(graph, measureGraph(graph)), null, 2)}\n`);
    warnIfStub(argv);
    return;
  }
  if (argv.includes("--json")) {
    // The JSON counts and lists; it prints no operation and no schema. So it reads the graph and asks the
    // legacy view's summary, which builds none of the view's operations, parameters or schema nodes.
    const { graph, doc } = loadProjectGraph(argv);
    const view = legacySummary(graph, doc ? { doc } : {});
    const summary = {
      name: view.name,
      version: view.version,
      baseUrl: view.baseUrl,
      auth: view.auth,
      operations: view.operations,
      resources: view.resources,
      schemas: view.schemas,
      omitted: view.omitted,
      degraded: view.degraded,
      sources: INSPECT_LIST_SOURCES,
      model: inspectModel(graph),
    };
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } else {
    // The table prints every operation, which reads the same in both views (byte for byte on every fixture,
    // example and smoke spec), so it takes the by-reference view and builds no copy of a component per use.
    // The formatter is loaded here: it brings the name solver, which the JSON never asks.
    const { formatInspect } = await import("../adapter.js");
    process.stdout.write(formatInspect(loadProjectApi(argv, { mode: "by-reference" })));
  }
  warnIfStub(argv);
}
