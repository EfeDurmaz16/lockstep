import type { ApiGraph, ServerDecl } from "../graph/types.js";
import type { OperationKey } from "../match/key.js";
import { compileRoutes, matchRoute, type RouteMatch, type RouteTable } from "../match/route.js";
import type { Digest } from "../source/document.js";

/**
 * The operation list readers match against: what a published SDK, a docs page
 * or a recorded request is checked for. Built from graphs, matched with the
 * kernel route matcher (`compileRoutes`, `matchRoute`), so every reader agrees
 * on which template a concrete request hits and which server prefix it may
 * carry. PR 4 moves the readers onto it.
 */

export interface SpecOperation {
  key: OperationKey;
  /** Upper case, as the key spells it. */
  method: string;
  /** The wire path template: no query, no fragment. */
  path: string;
  operationId?: string;
  deprecated: boolean;
  tags: readonly string[];
  /** `x-path` when the spec gives the real path apart from the key. The graph carries no such field yet, so this is never set. */
  xPath?: string;
  /** The digest of the graph source the operation came from. */
  source: Digest;
}

export interface SpecView {
  readonly operations: readonly SpecOperation[];
  /** Server path prefixes ("/v1", "/api/v2") a request path may carry in front of a template. */
  readonly basePaths: readonly string[];
  /** compileRoutes over `operations` with `basePaths`. */
  readonly table: RouteTable<SpecOperation>;
  /** Which operation a concrete request hits. A full URL is read by its path. */
  match(method: string, rawPath: string): RouteMatch<SpecOperation>;
}

/** A placeholder origin, so relative server URLs and templated hosts parse. */
const ORIGIN = "http://lockstep.invalid";

/**
 * The path prefix one server URL puts in front of every template, with server
 * variables at their default (or first enum value). A server whose path keeps a
 * variable with no value gives no prefix: guessing one would strip a real
 * path segment.
 */
function serverBasePath(server: Pick<ServerDecl, "url" | "variables">): string | undefined {
  const filled = server.url.replace(/\{([^}]*)\}/g, (whole, name: string) => {
    const variable = server.variables?.[name];
    return variable?.default ?? variable?.enum?.[0] ?? whole;
  });
  const authority = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i.exec(filled)?.[0] ?? "";
  const rest = filled.slice(authority.length);
  if (rest.includes("{")) return undefined;
  let path: string;
  try {
    path = new URL(authority ? `${ORIGIN}${rest}` : rest, ORIGIN).pathname;
  } catch {
    return undefined;
  }
  const trimmed = path.replace(/\/{2,}/g, "/").replace(/\/+$/, "");
  return trimmed && trimmed !== "/" ? trimmed : undefined;
}

/** The request path of a full URL, or the text itself. */
function requestPath(raw: string): string {
  const authority = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i.exec(raw)?.[0];
  if (!authority) return raw;
  const rest = raw.slice(authority.length);
  return rest.startsWith("/") ? rest : `/${rest}`;
}

/** One graph, or several graphs that together describe one API (multi-file specs, versioned specs). */
export function specView(graphs: ApiGraph | readonly ApiGraph[]): SpecView {
  const list: readonly ApiGraph[] = Array.isArray(graphs) ? graphs : [graphs as ApiGraph];
  const operations: SpecOperation[] = [];
  const bases = new Set<string>();
  for (const graph of list) {
    for (const server of [...graph.api.servers, ...(graph.api.baseUrl ? [{ url: graph.api.baseUrl }] : [])]) {
      const base = serverBasePath(server);
      if (base) bases.add(base);
    }
    for (const op of graph.operations.values()) {
      operations.push({
        key: op.key,
        method: op.route.method.toUpperCase(),
        path: op.route.path,
        ...(op.operationId ? { operationId: op.operationId.value } : {}),
        deprecated: op.deprecated !== undefined,
        tags: op.grouping.tags,
        source: graph.source.digest,
      });
    }
  }
  const basePaths = [...bases];
  const table = compileRoutes(operations.map((op) => ({ method: op.method, path: op.path, value: op })), { basePaths });
  return {
    operations,
    basePaths,
    table,
    match: (method, rawPath) => matchRoute(table, method, requestPath(rawPath)),
  };
}
