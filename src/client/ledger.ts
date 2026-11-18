/**
 * The capability ledger (design-pr3 3.10 and 4.15): one row per construct per
 * target, saying whether the target keeps it, carries it with less fidelity,
 * or has no way to call it. `buildLedger` compares what each operation needs
 * with PROFILES[target].capabilities; graph diagnostics of severity
 * `operation` become `omitted` rows for all six targets.
 *
 *   kept      the target carries the construct as the spec declares it
 *   degraded  the target carries it with less fidelity: a page strategy it cannot follow is a plain call that
 *             returns one page, a `deepObject` parameter is sent in the target's own style, a text answer is read
 *             as bytes
 *   omitted   the target has no way to call it: an octet-stream body on a target without `bytes`
 *
 * `generate --strict` exits 1 when strictFailures is not empty. The README
 * table that prints the ledger is PR 9's.
 *
 * Pure: no file read, no environment, no module state.
 */
import type { ApiGraph, AuthSchemeDecl, MediaKind, OperationNode, ParamDecl, ParamLocation, TypeDecl, Use } from "../graph/types.js";
import { isTypeRef } from "../graph/types.js";
import type { JsonPointer } from "../source/pointers.js";
import type { OperationContract } from "./model.js";
import { TARGETS, type Capabilities, type PROFILES, type TargetId } from "./targets/registry.js";

export type LedgerConstruct =
  | "operation" | "auth.scheme" | "body.encoding" | "response.kind" | "pagination" | "param.style" | "status.range" | "stream"
  | "webhooks" | "resource.nesting" | "type.constraint" | "type.readWrite" | "type.openEnum" | "type.int64";

export type LedgerStatus = "kept" | "degraded" | "omitted";

export interface LedgerRow {
  readonly construct: LedgerConstruct;
  /** An OperationKey, a TypeId or a scheme id. */
  readonly subject: string;
  readonly target: TargetId;
  readonly status: LedgerStatus;
  readonly why?: string;
  readonly pointer: JsonPointer;
}

/** Targets that emit types. The CLI, MCP and docs print values, not declarations. */
const TYPED_TARGETS: readonly TargetId[] = ["ts", "python", "go"];
/** Targets that receive webhooks. A CLI and an MCP server never verify a delivery. */
const WEBHOOK_TARGETS: readonly TargetId[] = ["ts", "python", "go", "docs"];
/** Targets whose numbers lose precision past 2^53: the TypeScript runtime reads JSON numbers. */
const FLOAT_NUMBERS: ReadonlySet<TargetId> = new Set(["ts"]);
/** The style a parameter takes when the spec writes none: no row for it. */
const DEFAULT_STYLE: Record<ParamLocation, string> = { path: "simple", query: "form", header: "simple", cookie: "form" };

function entry(construct: LedgerConstruct, subject: string, target: TargetId, status: LedgerStatus, pointer: JsonPointer, why?: string): LedgerRow {
  return Object.freeze({ construct, subject, target, status, pointer, ...(why !== undefined ? { why } : {}) });
}

type AuthNeed = "bearer" | "basic" | "apiKey.header" | "apiKey.query" | "apiKey.cookie" | "oauth2.clientCredentials";

/** What a scheme needs from a target, and what a target without it still sends. */
function authNeed(scheme: AuthSchemeDecl): { need?: AuthNeed; fallback?: AuthNeed; why: string } {
  switch (scheme.kind) {
    case "bearer": return { need: "bearer", why: "bearer token" };
    case "basic": return { need: "basic", why: "basic credentials" };
    case "apiKey": return { need: `apiKey.${scheme.in}`, why: `API key in the ${scheme.in} ${scheme.name}` };
    case "inferredHeaderKey": return { need: "apiKey.header", why: `API key in the header ${scheme.name}, inferred` };
    case "oauth2":
      return scheme.flows.clientCredentials
        ? { need: "oauth2.clientCredentials", fallback: "bearer", why: "OAuth2 client credentials: the kit sends a bearer token the caller obtains; no token flow runs" }
        : { fallback: "bearer", why: "OAuth2: the kit sends a bearer token the caller obtains; no authorization flow runs" };
    case "openIdConnect": return { fallback: "bearer", why: "OpenID Connect: the kit sends a bearer token the caller obtains" };
    case "unsupported": return { why: `a ${scheme.raw} scheme no generated client can send` };
  }
}

/** What a request body needs, from the media type the client sends. */
function bodyNeed(kind: MediaKind): "json" | "form" | "multipart" | "bytes" | "text" | undefined {
  switch (kind) {
    case "json": return "json";
    case "form": return "form";
    case "multipart": return "multipart";
    case "bytes":
    case "other": return "bytes";
    case "text": return "text";
    default: return undefined;
  }
}

function isBinary(use: Use): boolean {
  return !isTypeRef(use) && use.scalar.kind === "binary";
}

function hasBinaryPart(graph: ApiGraph, node: OperationNode): boolean {
  const media = node.body?.chosen !== undefined ? node.body.media[node.body.chosen] : undefined;
  const use = media?.type;
  if (!use) return false;
  if (!isTypeRef(use)) return isBinary(use);
  const decl = graph.types.get(use.id);
  if (!decl || decl.shape.kind !== "object") return false;
  return decl.shape.fields.some((field) => isBinary(field.type));
}

function paramRow(param: ParamDecl, key: string, target: TargetId, caps: Capabilities, out: LedgerRow[]): void {
  if (param.style.style === DEFAULT_STYLE[param.in] && (param.in !== "query" || param.style.explode)) return;
  const kept = caps.paramStyles.has(param.style.style) && (param.style.style !== "form" || param.style.explode);
  out.push(entry("param.style", key, target, kept ? "kept" : "degraded", param.pointer,
    kept ? undefined : `${param.in} parameter ${param.wire} (${param.style.style}${param.style.explode ? ", explode" : ""}) is sent in the target's own style`));
}

function responseRow(contract: OperationContract, node: OperationNode, target: TargetId, caps: Capabilities, out: LedgerRow[]): void {
  const key = contract.key;
  const need = node.stream?.framing === "jsonl" ? "jsonl" : contract.response.kind;
  if (caps.responses.has(need)) out.push(entry("response.kind", key, target, "kept", node.pointer));
  else if (need === "text" && caps.responses.has("bytes")) out.push(entry("response.kind", key, target, "degraded", node.pointer, "a text answer is read as bytes"));
  else if (need === "jsonOrSse" && caps.responses.has("sse")) out.push(entry("response.kind", key, target, "degraded", node.pointer, "only the event stream is read; the JSON answer beside it is not"));
  else if (need === "jsonl" && caps.responses.has("text")) out.push(entry("response.kind", key, target, "degraded", node.pointer, "a JSON Lines stream is read as one text body"));
  else out.push(entry("response.kind", key, target, "omitted", node.pointer, `the target cannot read a ${need} answer`));
  if (node.stream) {
    const framing = node.stream.framing;
    const status: LedgerStatus = caps.responses.has(framing) ? "kept" : caps.responses.has("text") || caps.responses.has("bytes") ? "degraded" : "omitted";
    out.push(entry("stream", key, target, status, node.pointer, status === "kept" ? undefined : `the target has no ${framing} reader`));
  }
}

function bodyRow(graph: ApiGraph, node: OperationNode, target: TargetId, caps: Capabilities, out: LedgerRow[]): void {
  if (!node.body) return;
  const key = node.key;
  const chosen = node.body.chosen !== undefined ? node.body.media[node.body.chosen] : undefined;
  if (!chosen) {
    out.push(entry("body.encoding", key, target, "omitted", node.pointer, "no declared request media type is one a client can send"));
    return;
  }
  const need = bodyNeed(chosen.kind);
  if (!need || !caps.bodies.has(need)) out.push(entry("body.encoding", key, target, "omitted", chosen.pointer, `the target cannot send a ${chosen.mediaType} body`));
  else if (target === "cli" && need === "multipart" && hasBinaryPart(graph, node)) out.push(entry("body.encoding", key, target, "omitted", chosen.pointer, "the CLI refuses a binary multipart body; use the SDK"));
  else out.push(entry("body.encoding", key, target, "kept", chosen.pointer));
}

/**
 * Targets that emit no method at all for an operation, with the reason. Today only Go, which skips GraphQL
 * operations. planClient leaves these targets' symbols out; every other omission keeps the symbol, because
 * the emitters write the method and refuse the input at call time.
 */
export function targetsWithoutMethod(node: OperationNode): ReadonlyMap<TargetId, string> {
  return node.graphql ? new Map([["go", "GraphQL operations are not generated for Go yet"]]) : new Map();
}

function operationLedgerRows(graph: ApiGraph, contract: OperationContract, profiles: typeof PROFILES, out: LedgerRow[]): void {
  const node = graph.operations.get(contract.key);
  if (!node) return;
  const key = contract.key;
  const methodless = targetsWithoutMethod(node);
  for (const target of TARGETS) {
    const caps: Capabilities = profiles[target].capabilities;
    const missing = methodless.get(target);
    if (missing !== undefined) {
      out.push(entry("operation", key, target, "omitted", node.pointer, missing));
      continue;
    }
    out.push(entry("operation", key, target, "kept", node.pointer));
    bodyRow(graph, node, target, caps, out);
    responseRow(contract, node, target, caps, out);
    if (contract.page) {
      const status: LedgerStatus = caps.paging.has(contract.page.scheme.kind) ? "kept" : "degraded";
      out.push(entry("pagination", key, target, status, node.pagination?.pointer ?? node.pointer,
        status === "kept" ? undefined : `the target cannot follow ${contract.page.scheme.kind} pages: a plain call returns one page`));
    } else if (node.pagination) {
      out.push(entry("pagination", key, target, "degraded", node.pagination.pointer,
        "no pager: the SDKs walk only a top-level list with no path parameter, no other body, no stream and a row field; a call returns one page"));
    }
    for (const param of node.params) paramRow(param, key, target, caps, out);
    const ranged = node.responses.some((use) => use.status === "2XX") && !node.responses.some((use) => typeof use.status === "number" && use.status >= 200 && use.status < 300);
    if (ranged) out.push(entry("status.range", key, target, caps.statusRanges ? "kept" : "omitted", node.pointer, caps.statusRanges ? undefined : "the target has no 2XX success"));
    if (contract.resource.length > 1 && !caps.nestedResources) {
      out.push(entry("resource.nesting", key, target, "degraded", node.pointer, `the chain ${contract.resource.join(".")} is one joined namespace`));
    }
  }
}

function int64Use(use: Use): boolean {
  return !isTypeRef(use) && use.scalar.kind === "integer" && use.scalar.format === "int64";
}

function hasInt64(decl: TypeDecl): boolean {
  const shape = decl.shape;
  switch (shape.kind) {
    case "scalar": return shape.scalar.kind === "integer" && shape.scalar.format === "int64";
    case "object": return shape.fields.some((field) => int64Use(field.type));
    case "array": return int64Use(shape.items);
    case "map": return int64Use(shape.values);
    default: return false;
  }
}

function typeRows(graph: ApiGraph, out: LedgerRow[]): void {
  for (const decl of graph.types.values()) {
    const shape = decl.shape;
    const readWrite = shape.kind === "object" && shape.fields.some((field) => field.access !== "readWrite");
    const int64 = hasInt64(decl);
    if (!readWrite && !int64) continue;
    for (const target of TYPED_TARGETS) {
      if (readWrite) out.push(entry("type.readWrite", decl.id, target, "degraded", decl.pointer, "readOnly and writeOnly fields share one type with the rest; no separate request and response type is generated"));
      if (int64) {
        const lossy = FLOAT_NUMBERS.has(target);
        out.push(entry("type.int64", decl.id, target, lossy ? "degraded" : "kept", decl.pointer, lossy ? "an int64 is a JSON number here and loses precision past 2^53" : undefined));
      }
    }
  }
}

function authRows(graph: ApiGraph, profiles: typeof PROFILES, out: LedgerRow[]): void {
  // Every scheme an operation can be called with, once per target.
  const used = new Set<string>();
  for (const alternative of graph.auth.default) for (const scheme of alternative.schemes) used.add(scheme.scheme);
  for (const node of graph.operations.values()) for (const alternative of node.auth.requirements) for (const scheme of alternative.schemes) used.add(scheme.scheme);
  for (const [id, scheme] of graph.auth.schemes) {
    if (!used.has(id)) continue;
    const { need, fallback, why } = authNeed(scheme);
    for (const target of TARGETS) {
      const caps = profiles[target].capabilities;
      const status: LedgerStatus = need && caps.auth.has(need) ? "kept" : fallback && caps.auth.has(fallback) ? "degraded" : "omitted";
      out.push(entry("auth.scheme", id, target, status, scheme.pointer, status === "kept" ? undefined : why));
    }
  }
}

export function buildLedger(graph: ApiGraph, operations: Iterable<OperationContract>, profiles: typeof PROFILES): LedgerRow[] {
  const out: LedgerRow[] = [];
  authRows(graph, profiles, out);
  for (const contract of operations) operationLedgerRows(graph, contract, profiles, out);
  for (const delivery of graph.events.deliveries) {
    for (const target of WEBHOOK_TARGETS) {
      const kept = profiles[target].capabilities.webhooks;
      out.push(entry("webhooks", delivery.name, target, kept ? "kept" : "omitted", delivery.pointer, kept ? undefined : "the target has no webhook verifier or event types"));
    }
  }
  typeRows(graph, out);
  // An operation the lowerer refused: no target can call it. It has no key of its own, so the subject is the route
  // the refusal names (a refused twin shares it with a kept operation), else the key, else the code.
  for (const diagnostic of graph.diagnostics) {
    if (diagnostic.severity !== "operation") continue;
    const route = [diagnostic.method?.toUpperCase(), diagnostic.path].filter(Boolean).join(" ");
    const subject = route || diagnostic.operation || diagnostic.code;
    for (const target of TARGETS) out.push(entry("operation", subject, target, "omitted", diagnostic.pointer, diagnostic.message));
  }
  return out;
}

/** Rows with status "omitted", grouped by target in TARGETS order. `generate --strict` exits 1 when this is not empty. */
export function strictFailures(ledger: readonly LedgerRow[]): LedgerRow[] {
  return TARGETS.flatMap((target) => ledger.filter((row) => row.status === "omitted" && row.target === target));
}
