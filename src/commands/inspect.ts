import { formatInspect } from "../adapter.js";
import { graphFromLegacyIr } from "../graph/from-legacy.js";
import { graphDigest } from "../graph/hash.js";
import { lowerApi } from "../graph/lower.js";
import { graphLines } from "../graph/serialize.js";
import { GRAPH_FORMAT, type ApiGraph } from "../graph/types.js";
import type { ApiIR } from "../ir.js";
import { loadApi } from "../source/load.js";
import type { CommandContext } from "./registry.js";
import { loadProjectApi, projectOf, remoteRefOptions, sources, specFrom, warnIfStub } from "./shared.js";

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

/**
 * The graph of the project's spec, read the way the rest of inspect reads it (project overlay, webhook
 * signature, prefetched remote documents). GraphQL enters the graph through graphFromLegacyIr (cut C3).
 */
function projectGraph(argv: string[], api: () => ApiIR): ApiGraph {
  const project = projectOf(argv);
  const path = specFrom(argv, project);
  const doc = loadApi(path, { text: sources.read(path), ...(project?.overlay ? { overlay: project.overlay } : {}), ...remoteRefOptions() });
  if (doc.dialect === "graphql") return graphFromLegacyIr(api(), { dialect: "graphql", digest: doc.digest, inputBytes: doc.inputBytes, files: doc.files });
  return lowerApi(doc, project?.webhookSignature ? { webhookSignature: project.webhookSignature } : {});
}

export async function run({ argv }: CommandContext): Promise<void> {
  // Hidden: the model block alone (design-pr3 G2.2).
  if (argv.includes("--graph")) {
    process.stdout.write(`${JSON.stringify(inspectModel(projectGraph(argv, () => loadProjectApi(argv))), null, 2)}\n`);
    warnIfStub(argv);
    return;
  }
  const api = loadProjectApi(argv);
  if (argv.includes("--json")) {
    const model = inspectModel(projectGraph(argv, () => api));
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
      model,
    };
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } else {
    process.stdout.write(formatInspect(api));
  }
  warnIfStub(argv);
}
