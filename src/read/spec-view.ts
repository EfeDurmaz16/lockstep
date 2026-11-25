// The operation list of one API as the readers use it: what a published SDK, a docs page or a
// recorded request is checked for. Built from graphs (src/graph) and matched with the kernel route
// matcher (`compileRoutes`, `matchRoute`), so every reader agrees on which template a concrete
// request hits and which server prefix it may carry. One API may be several spec files; `x-path`
// and `deprecated` are honored; an operation lowering refuses is listed in `omitted`, never dropped.
import { resolve } from "node:path";
import { openApi } from "../graph/lower.js";
import { isTypeRef, type ApiGraph, type OperationNode, type ServerDecl, type Use } from "../graph/types.js";
import { operationKey, type OperationKey } from "../match/key.js";
import { asVerb, type HttpVerb, type RouteMatch, type RouteTable } from "../match/route.js";
import type { Digest, SourceDocument } from "../source/document.js";
import { specViewFromData } from "./spec-data.js";

export interface SpecOperation {
  /** "GET /v1/orders/{id}" */
  key: OperationKey;
  operationId?: string;
  /** Upper case, as the key spells it. */
  method: HttpVerb;
  /** The wire path template as the spec writes it: no query, no fragment. */
  path: string;
  /** The path used for matching: `x-path` when the spec carries it (Xero), else `path`. */
  matchPath: string;
  deprecated: boolean;
  pathParams: string[];
  queryParams: string[];
  hasBody: boolean;
  /** Top-level property names of a JSON object body; [] when unknown. */
  bodyFields: string[];
  /** OperationKind from src/ir.ts, as a string. */
  kind: string;
  /** Which spec file declared it, as the caller named it. */
  file: string;
  /** The operation's tags as the spec writes them. */
  tags: string[];
  /** `x-path` when the spec gives the real path apart from the key. */
  xPath?: string;
  /** The digest of the graph source the operation came from. */
  source: Digest;
}

export interface SpecView {
  title: string;
  files: string[];
  baseUrl?: string;
  /** Server path prefixes ("/v1", "/api/v2") a request path may carry in front of a template. */
  basePaths: string[];
  operations: SpecOperation[];
  /** compileRoutes over (method, matchPath), basePaths passed in. */
  table: RouteTable<SpecOperation>;
  /** Operations lowering refused, with the reason (never dropped in silence). */
  omitted: Array<{ method: string; path: string; reason: string }>;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Top-level field names of the body generated clients send, when it is an object; aliases are followed. */
function bodyFieldsOf(graph: ApiGraph, op: OperationNode): string[] {
  const body = op.body;
  const media = body ? body.media[body.chosen ?? 0] : undefined;
  let use: Use | undefined = media?.type;
  for (let depth = 0; use && isTypeRef(use) && depth < 8; depth += 1) {
    const shape = graph.types.get(use.id)?.shape;
    if (!shape) return [];
    if (shape.kind === "object") return shape.fields.map((field) => field.wire);
    if (shape.kind !== "alias") return [];
    use = shape.target;
  }
  return [];
}

/** `x-path` of one operation, read from the document at the operation's pointer. */
function xPathOf(doc: SourceDocument | undefined, op: OperationNode): string | undefined {
  const raw = doc?.get(op.pointer);
  const xPath = isRecord(raw) ? raw["x-path"] : undefined;
  return typeof xPath === "string" && xPath.trim() ? xPath.trim() : undefined;
}

/** One graph with the file label it is reported under and, when at hand, the document it was lowered from (for `x-path`). */
export interface SpecGraph {
  graph: ApiGraph;
  file?: string;
  doc?: SourceDocument;
}

function isSpecGraph(item: ApiGraph | SpecGraph): item is SpecGraph {
  return "graph" in item;
}

/**
 * One graph, or several graphs that together describe one API (Xero ships 15 files). Operation keys that
 * collide across graphs keep the first and add a note to `omitted`.
 */
export function specView(graphs: ApiGraph | SpecGraph | readonly (ApiGraph | SpecGraph)[]): SpecView {
  const list: readonly (ApiGraph | SpecGraph)[] = Array.isArray(graphs) ? graphs : [graphs as ApiGraph | SpecGraph];
  const operations: SpecOperation[] = [];
  const omitted: SpecView["omitted"] = [];
  const byKey = new Map<OperationKey, SpecOperation>();
  const bases = new Set<string>();
  const files: string[] = [];
  let title = "";
  let baseUrl: string | undefined;
  for (const item of list) {
    const { graph, file, doc } = isSpecGraph(item) ? item : { graph: item, file: undefined, doc: undefined };
    const label = file ?? graph.source.files[0]?.uri ?? graph.api.title;
    files.push(label);
    if (!title) title = graph.api.title;
    // The graph's baseUrl falls back to a loopback URL for a document with no server; that is not the API's URL.
    const declaresServer = graph.api.servers.length > 0;
    if (baseUrl === undefined && graph.api.baseUrl && declaresServer) baseUrl = graph.api.baseUrl;
    for (const server of [...graph.api.servers, ...(graph.api.baseUrl && declaresServer ? [{ url: graph.api.baseUrl }] : [])]) {
      const base = serverBasePath(server);
      if (base) bases.add(base);
    }
    for (const row of graph.diagnostics) {
      if (row.severity !== "operation") continue;
      omitted.push({ method: (row.method ?? "").toUpperCase(), path: row.path ?? row.pointer, reason: `${label}: ${row.message}` });
    }
    for (const op of graph.operations.values()) {
      const method = asVerb(op.route.method);
      if (!method) {
        omitted.push({ method: op.route.method.toUpperCase(), path: op.route.path, reason: `${label}: ${op.route.method.toUpperCase()} is not a verb the readers compare` });
        continue;
      }
      const key = operationKey(method, op.route.path);
      const first = byKey.get(key);
      if (first) {
        omitted.push({ method, path: op.route.path, reason: `${label}: ${key} is also declared in ${first.file}; the first file's operation is kept` });
        continue;
      }
      const xPath = xPathOf(doc, op);
      const operation: SpecOperation = {
        key,
        ...(op.operationId ? { operationId: op.operationId.value } : {}),
        method,
        path: op.route.path,
        matchPath: xPath ?? op.route.path,
        deprecated: op.deprecated !== undefined,
        pathParams: op.params.filter((param) => param.in === "path").map((param) => param.wire),
        queryParams: op.params.filter((param) => param.in === "query").map((param) => param.wire),
        hasBody: op.body !== undefined,
        bodyFields: bodyFieldsOf(graph, op),
        kind: op.kind.value,
        file: label,
        tags: [...op.grouping.tags],
        ...(xPath ? { xPath } : {}),
        source: graph.source.digest,
      };
      byKey.set(key, operation);
      operations.push(operation);
    }
  }
  return specViewFromData({ title, files, ...(baseUrl !== undefined ? { baseUrl } : {}), basePaths: [...bases], operations, omitted });
}

/** The view of spec files on disk, each lowered once through the one spec reader. */
export function loadSpecView(paths: readonly string[]): SpecView {
  return specView(
    paths.map((path) => {
      const { doc, graph } = openApi(resolve(path));
      return { graph, doc, file: path };
    }),
  );
}
