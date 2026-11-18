// Test support: ApiGraph values written by hand, for the client model tests (design-pr3 M1).
// `literalGraph` fills every field a test does not care about with a plain default.
// `graphFromV1` builds the operation half of a graph from the frozen v1 parser plus the
// document's own tags, so the name engine's graph input can be compared with its ApiIR
// input on real specs before the lowerer exists. Neither is a lowerer: no types, no responses.
import type { HttpMethod } from "../../src/ir.js";
import type { OperationKey } from "../../src/match/key.js";
import { surfaceOperationKeys } from "../../src/surface/manifest.js";
import { loadApi } from "../../src/source/load.js";
import { pointerOf, type JsonPointer } from "../../src/source/pointers.js";
import { isRecord } from "../../src/source/json.js";
import { groupingTags, pathForNaming } from "../../src/shape.js";
import {
  GRAPH_FORMAT,
  type ApiGraph,
  type AuthRequirementUse,
  type AuthSchemeDecl,
  type Fact,
  type OperationHints,
  type OperationKind,
  type OperationNode,
  type ParamDecl,
  type SchemeId,
} from "../../src/graph/types.js";
import { parseV1 } from "./parse-v1/index.js";

export interface LiteralOperation {
  method: HttpMethod;
  /** The wire path: no query, no fragment. */
  path: string;
  /** The path key as the spec writes it, when it differs from the wire path (`/v1/messages?beta=true`). */
  specPath?: string;
  operationId?: string;
  /** Default: true when operationId is given. */
  authored?: boolean;
  kind?: OperationKind;
  tags?: string[];
  summary?: string;
  hints?: OperationHints;
  graphql?: { document: string; field: string };
  stream?: boolean;
  paged?: boolean;
  deprecated?: boolean;
  variant?: { of: OperationKey; name: string };
  /** Default: the API default, inherited. */
  auth?: AuthRequirementUse[];
  params?: ParamDecl[];
}

export interface LiteralSpec {
  title?: string;
  version?: string;
  schemes?: Record<SchemeId, AuthSchemeDecl>;
  defaultAuth?: AuthRequirementUse[];
  operations: LiteralOperation[];
}

export function fact<T>(value: T, pointer: JsonPointer = "#"): Fact<T> {
  return { value, source: "declared", confidence: "high", pointer };
}

/** The kind a plain REST route reads as: GET on an item is get, GET on a collection list, and so on. */
export function plainKind(method: HttpMethod, path: string): OperationKind {
  const item = /\}\/?$/.test(path);
  if (method === "get" || method === "query") return item ? "get" : "list";
  if (method === "post") return item ? "action" : "create";
  if (method === "put" || method === "patch") return "update";
  return "delete";
}

/** One requirement that sends `schemes` together. */
export function requires(...schemes: SchemeId[]): AuthRequirementUse {
  return { schemes: schemes.map((scheme) => ({ scheme, scopes: [] })) };
}

export function literalGraph(spec: LiteralSpec): ApiGraph {
  const keys = surfaceOperationKeys(spec.operations.map((op, index) => ({ method: op.method, path: op.path, operationId: op.operationId ?? `op${index + 1}` })));
  const operations = new Map<OperationKey, OperationNode>();
  spec.operations.forEach((op, index) => {
    const key = keys[index] as OperationKey;
    const pointer = pointerOf("paths", op.specPath ?? op.path, op.method);
    const safe = op.method === "get" || op.method === "query";
    const node: OperationNode = {
      key,
      ...(op.operationId !== undefined ? { operationId: { value: op.operationId, authored: op.authored ?? true } } : {}),
      route: { method: op.method, path: op.path },
      kind: fact(op.kind ?? plainKind(op.method, op.path), pointer),
      params: op.params ?? [],
      responses: [],
      errors: [],
      ...(op.stream ? { stream: { framing: "sse", alsoJson: false } } : {}),
      ...(op.paged ? { pagination: fact({ scheme: { kind: "cursor", in: { in: "query", name: "cursor" }, nextPath: ["next_cursor"] }, itemsPath: ["data"] }, pointer) } : {}),
      auth: { requirements: op.auth ?? spec.defaultAuth ?? [], inherited: op.auth === undefined },
      retry: { safe, idempotent: safe || op.method === "put" || op.method === "delete" },
      grouping: { tags: op.tags ?? [], ...(op.hints ? { hints: op.hints } : {}) },
      ...(op.variant ? { variant: op.variant } : {}),
      ...(op.graphql ? { graphql: op.graphql } : {}),
      ...(op.summary !== undefined ? { doc: { summary: op.summary } } : {}),
      ...(op.deprecated ? { deprecated: { pointer } } : {}),
      pointer,
    };
    operations.set(key, node);
  });
  const schemes = new Map(Object.entries(spec.schemes ?? {}).map(([id, decl]) => [id, { ...decl, pointer: pointerOf("components", "securitySchemes", id) }] as const));
  return {
    format: GRAPH_FORMAT,
    api: { title: spec.title ?? "Literal API", version: spec.version ?? "1.0.0", servers: [], baseUrl: "https://api.example.test" },
    source: { digest: "sha256:0", dialect: "openapi3.1", specVersion: "3.1.0", inputBytes: 0, paths: operations.size, declaredOperations: operations.size, files: [] },
    types: new Map(),
    operations,
    responses: { byId: new Map() },
    errorTypes: new Map(),
    auth: { schemes, default: spec.defaultAuth ?? [], defaultSource: "declared" },
    events: { deliveries: [] },
    diagnostics: [],
  };
}

/**
 * The operations of a spec as a graph, read with the frozen v1 parser: one node per v1
 * operation, in v1 order, with the document's own path key, tags and x-lockstep-name.
 * Twins on one method and wire path are told apart by operationId, else by order.
 */
export function graphFromV1(source: string, text: string): ApiGraph {
  const ir = parseV1(source, text);
  const root = loadApi(source, { text }).root;
  const paths = isRecord(root.paths) ? root.paths : {};
  const declared: { specPath: string; method: string; wire: string; op: Record<string, unknown>; used: boolean }[] = [];
  for (const [specPath, item] of Object.entries(paths)) {
    if (!isRecord(item)) continue;
    for (const [method, op] of Object.entries(item)) if (isRecord(op)) declared.push({ specPath, method, wire: pathForNaming(specPath) || "/", op, used: false });
  }
  const rows = ir.resources.flatMap((resource) => resource.operations);
  const operations: LiteralOperation[] = rows.map((op) => {
    const twins = declared.filter((row) => !row.used && row.method === op.method && row.wire === op.path);
    const row = twins.find((twin) => twin.op.operationId === op.id) ?? twins[0];
    if (row) row.used = true;
    const lockstepName = op.nameOverride;
    return {
      method: op.method,
      path: op.path,
      ...(row ? { specPath: row.specPath } : {}),
      operationId: op.id,
      authored: op.idAuthored === true,
      kind: op.kind,
      tags: groupingTags(row?.op.tags),
      ...(op.summary !== undefined ? { summary: op.summary } : {}),
      ...(lockstepName ? { hints: { lockstepName: fact(lockstepName) } } : {}),
      ...(op.graphql ? { graphql: op.graphql } : {}),
      stream: op.stream === true,
      paged: op.pagination !== undefined,
    };
  });
  return literalGraph({ title: ir.name, version: ir.version, operations });
}
