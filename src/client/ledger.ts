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
 * Beside what each operation needs, the ledger names what the graph carries
 * and the legacy emitters drop (the constructs v1 reported as degraded and the
 * graph now holds as facts): tuples, typed map values, open and numeric enums,
 * readOnly and writeOnly fields, int64 on TypeScript, constraints on types and
 * parameters, request media besides the one sent, success answers besides the
 * one typed, response headers, and servers besides the default. Each is read
 * from what the legacy view and the emitters do with it today.
 *
 * `generate --strict` exits 1 when strictFailures is not empty. The README
 * table that prints the ledger is PR 9's.
 *
 * Pure: no file read, no environment, no module state.
 */
import type { ApiGraph, AuthSchemeDecl, MediaKind, OperationNode, ParamDecl, ParamLocation, TypeDecl, Use } from "../graph/types.js";
import { rawBodyMedia, sentMedia } from "../graph/resolve.js";
import { isTypeRef } from "../graph/types.js";
import type { JsonPointer } from "../source/pointers.js";
import type { OperationContract } from "./model.js";
import { TARGETS, type Capabilities, type PROFILES, type TargetId } from "./targets/registry.js";

export type LedgerConstruct =
  | "operation" | "auth.scheme" | "body.encoding" | "response.kind" | "pagination" | "param.style" | "status.range" | "stream"
  | "webhooks" | "resource.nesting" | "type.constraint" | "type.readWrite" | "type.openEnum" | "type.int64"
  /** Constructs the graph carries that the legacy emitters drop (test/support/parse-v1/deltas.ts CARRIED_BY_GRAPH). */
  | "type.tuple" | "type.mapValues" | "body.alternate" | "response.alternate" | "response.headers" | "servers";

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
/** Targets that call the API: everything but the docs. */
const CALLING_TARGETS: readonly TargetId[] = ["ts", "python", "go", "cli", "mcp"];
/** Targets whose input checks and declarations could carry a constraint: the SDK types, the CLI flags, the MCP tool schemas. */
const CONSTRAINT_TARGETS: readonly TargetId[] = CALLING_TARGETS;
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

/**
 * A binary value anywhere in a use: through object fields, array items, tuple
 * members, union variants and aliases (v1 schemaContainsBinary). The CLI cannot
 * send a multipart body that holds one, so it offers no field flags for it.
 */
function holdsBinary(graph: ApiGraph, use: Use, seen: Set<string> = new Set()): boolean {
  if (!isTypeRef(use)) return use.scalar.kind === "binary";
  if (seen.has(use.id)) return false;
  const decl = graph.types.get(use.id);
  if (!decl) return false;
  const next = new Set(seen).add(use.id);
  const shape = decl.shape;
  switch (shape.kind) {
    case "object": return shape.fields.some((field) => holdsBinary(graph, field.type, next));
    case "array": return holdsBinary(graph, shape.items, next);
    case "tuple": return [...shape.prefix, ...(shape.rest ? [shape.rest] : [])].some((member) => holdsBinary(graph, member, next));
    case "union": return shape.variants.some((variant) => holdsBinary(graph, variant, next));
    case "alias": return holdsBinary(graph, shape.target, next);
    case "scalar": return shape.scalar.kind === "binary";
    default: return false;
  }
}

/** The sent body is multipart and carries a binary part somewhere: the CLI refuses it. */
export function binaryMultipartBody(graph: ApiGraph, node: OperationNode): boolean {
  const media = sentMedia(node.body);
  return node.body?.encoding === "multipart" && media?.type !== undefined && holdsBinary(graph, media.type);
}

/** An object that allows no key at all: sending it or not is the same request. */
function emptyClosed(graph: ApiGraph, use: Use | undefined): boolean {
  if (!use || !isTypeRef(use)) return false;
  const shape = graph.types.get(use.id)?.shape;
  return shape?.kind === "object" && shape.fields.length === 0 && shape.extra === "closed";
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
    // The lowerer sends no body on GET: an optional one is left out (an empty closed one loses nothing), a required one refuses the operation.
    if (node.body.required) out.push(entry("body.encoding", key, target, "omitted", node.pointer, "no declared request media type is one a client can send"));
    else if (!node.body.media.every((media) => emptyClosed(graph, media.type))) {
      out.push(entry("body.encoding", key, target, "degraded", node.body.media[0]?.pointer ?? node.pointer, `the optional ${node.route.method.toUpperCase()} request body is not sent`));
    }
    return;
  }
  const need = bodyNeed(chosen.kind);
  if (!need || !caps.bodies.has(need)) out.push(entry("body.encoding", key, target, "omitted", chosen.pointer, `the target cannot send a ${chosen.mediaType} body`));
  else if (target === "cli" && need === "multipart" && binaryMultipartBody(graph, node)) out.push(entry("body.encoding", key, target, "omitted", chosen.pointer, "the CLI refuses a binary multipart body; use the SDK"));
  else out.push(entry("body.encoding", key, target, "kept", chosen.pointer));
}

/**
 * Targets that emit no method at all for an operation, with the reason: Go skips GraphQL operations, and the
 * CLI, MCP and docs emitters, which read the legacy view, skip an operation whose request body is raw text or
 * bytes (the view refuses it; the SDKs send it). planClient leaves these targets' symbols out; every other
 * omission keeps the symbol, because the emitters write the method and refuse the input at call time.
 */
export function targetsWithoutMethod(node: OperationNode): ReadonlyMap<TargetId, string> {
  if (node.graphql) return new Map([["go", "GraphQL operations are not generated for Go yet"]]);
  const media = rawBodyMedia(node.body);
  if (media) {
    const why = `the ${media.mediaType} request body is sent by the SDKs only; the CLI, MCP and docs read the legacy view, which refuses it`;
    return new Map([["cli", why], ["mcp", why], ["docs", why]]);
  }
  return new Map();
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
        "no pager: the SDKs walk only a list (or an operation whose owner declared its pages) with no other body, no stream and a row field; a call returns one page"));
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

/** The constraints a scalar or array use states, as the words a row names them by. */
function scalarConstraints(use: Use): string[] {
  if (isTypeRef(use)) return [];
  const scalar = use.scalar;
  if (scalar.kind === "string" || scalar.kind === "integer" || scalar.kind === "number") return Object.keys(scalar.constraints ?? {});
  // A const string stays a one-value enum in the legacy view; a const number or boolean becomes the plain type.
  if (scalar.kind === "literal" && typeof scalar.value !== "string") return ["const"];
  return [];
}

/** What a decl constrains beyond its type, by keyword: the field, item or key rules no legacy emitter checks or declares. */
function declConstraints(decl: TypeDecl): string[] {
  const shape = decl.shape;
  const found = new Set<string>();
  const addConstraints = (words: readonly string[]): void => words.forEach((word) => found.add(word));
  switch (shape.kind) {
    case "scalar": addConstraints(scalarConstraints({ scalar: shape.scalar, nullable: false, origin: decl.pointer })); break;
    case "array": addConstraints(Object.keys(shape.constraints ?? {})); addConstraints(scalarConstraints(shape.items)); break;
    case "object":
      for (const field of shape.fields) addConstraints(scalarConstraints(field.type));
      if (shape.requiredOneOf?.length) found.add("requiredOneOf");
      break;
    case "map":
      if (shape.keys?.pattern !== undefined) found.add("patternProperties");
      if (shape.keys?.enum !== undefined) found.add("propertyNames");
      addConstraints(scalarConstraints(shape.values));
      break;
    // A number enum is a plain number in the legacy view: its values are not typed.
    case "enum": if (shape.base !== "string") found.add("enum"); break;
    default: break;
  }
  return [...found].sort();
}

/** The value type of extra keys, which the legacy view drops: `additionalProperties: {schema}` and maps. */
function typedExtraValues(decl: TypeDecl): boolean {
  const shape = decl.shape;
  if (shape.kind === "map") return true;
  return shape.kind === "object" && typeof shape.extra === "object";
}

function typeRows(graph: ApiGraph, out: LedgerRow[]): void {
  for (const decl of graph.types.values()) {
    const shape = decl.shape;
    const readWrite = shape.kind === "object" && shape.fields.some((field) => field.access !== "readWrite");
    const int64 = hasInt64(decl);
    const openEnum = shape.kind === "enum" && shape.base === "string" && shape.open;
    const tuple = shape.kind === "tuple";
    const mapValues = typedExtraValues(decl);
    for (const target of TYPED_TARGETS) {
      if (readWrite) out.push(entry("type.readWrite", decl.id, target, "degraded", decl.pointer, "readOnly and writeOnly fields share one type with the rest; no separate request and response type is generated"));
      if (int64) {
        const lossy = FLOAT_NUMBERS.has(target);
        out.push(entry("type.int64", decl.id, target, lossy ? "degraded" : "kept", decl.pointer, lossy ? "an int64 is a JSON number here and loses precision past 2^53" : undefined));
      }
      // The legacy view reads an open string enum as a plain string, so no target lists the known values.
      if (openEnum) out.push(entry("type.openEnum", decl.id, target, "degraded", decl.pointer, "an open enum is typed as a plain string; its known values are not listed"));
      // The legacy view reads a tuple as an array of the union of its member types.
      if (tuple) out.push(entry("type.tuple", decl.id, target, "degraded", decl.pointer, "a tuple is typed as an array of its member types; the position of each is not typed"));
      if (mapValues) out.push(entry("type.mapValues", decl.id, target, "degraded", decl.pointer, "extra keys are allowed, but their value type is not declared"));
    }
    const constraints = declConstraints(decl);
    if (constraints.length) {
      for (const target of CONSTRAINT_TARGETS) {
        out.push(entry("type.constraint", decl.id, target, "degraded", decl.pointer, `${constraints.join(", ")} not checked or declared by the target; the API enforces them`));
      }
    }
  }
}

/** Parameter constraints: a parameter's scalar is written at its use, so the row is the operation's. */
function paramConstraintRows(node: OperationNode, out: LedgerRow[]): void {
  for (const param of node.params) {
    const constraints = scalarConstraints(param.type);
    if (!constraints.length) continue;
    for (const target of CONSTRAINT_TARGETS) {
      out.push(entry("type.constraint", node.key, target, "degraded", param.pointer, `${param.in} parameter ${param.wire}: ${constraints.join(", ")} not checked or declared by the target; the API enforces them`));
    }
  }
}

/**
 * What the graph carries about an operation's other media and answers, which the legacy emitters drop: the
 * request media types besides the one sent, the success answers besides the one typed, and response headers.
 */
function alternateRows(graph: ApiGraph, node: OperationNode, out: LedgerRow[]): void {
  const key = node.key;
  const chosen = node.body?.chosen;
  const others = node.body ? node.body.media.filter((_media, at) => at !== chosen) : [];
  if (others.length && chosen !== undefined) {
    const sent = node.body!.media[chosen]!.mediaType;
    for (const target of CALLING_TARGETS) {
      out.push(entry("body.alternate", key, target, "degraded", others[0]!.pointer, `only ${sent} is sent; ${others.map((media) => media.mediaType).join(", ")} ${others.length === 1 ? "is" : "are"} not offered`));
    }
  }
  const successes = node.responses.filter((use) => (typeof use.status === "number" ? use.status >= 200 && use.status < 300 : use.status === "2XX"));
  const extra = successes.filter((use) => use.response !== node.success?.response || use.status !== node.success?.status);
  if (node.success && extra.length) {
    for (const target of CALLING_TARGETS) {
      out.push(entry("response.alternate", key, target, "degraded", extra[0]!.pointer, `only the ${node.success.status} answer is typed; ${extra.map((use) => String(use.status)).join(", ")} ${extra.length === 1 ? "is" : "are"} read as it`));
    }
  }
  const headers = new Set<string>();
  for (const use of node.responses) for (const header of graph.responses.byId.get(use.response)?.headers ?? []) headers.add(header.wire);
  if (headers.size) {
    const pointer = node.responses[0]!.pointer;
    for (const target of TYPED_TARGETS) {
      out.push(entry("response.headers", key, target, "degraded", pointer, `response headers ${[...headers].sort().join(", ")} are not typed; read them from the raw response`));
    }
  }
}

/** Servers beyond the default one, and server variables: every target defaults to one base URL and takes an override. */
function serverRows(graph: ApiGraph, out: LedgerRow[]): void {
  const servers = graph.api.servers;
  const variables = servers.filter((server) => server.variables && Object.keys(server.variables).length);
  if (servers.length < 2 && !variables.length) return;
  const why = [
    servers.length > 1 ? `${servers.length - 1} other server${servers.length > 2 ? "s are" : " is"} not listed` : "",
    variables.length ? "server variables are not templated; their defaults are filled in" : "",
  ].filter(Boolean).join(", ");
  for (const target of TARGETS) out.push(entry("servers", "servers", target, "degraded", servers[servers.length > 1 ? 1 : 0]!.pointer, `${why}; set the base URL to reach them`));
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
  serverRows(graph, out);
  for (const contract of operations) {
    operationLedgerRows(graph, contract, profiles, out);
    const node = graph.operations.get(contract.key);
    if (node && !node.graphql) {
      paramConstraintRows(node, out);
      alternateRows(graph, node, out);
    }
  }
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

/** One line per target with rows: `ts 412 kept, 3 degraded, 1 omitted`. What `generate` prints. */
export function ledgerCounts(ledger: readonly LedgerRow[]): string[] {
  return TARGETS.flatMap((target) => {
    const rows = ledger.filter((row) => row.target === target);
    if (!rows.length) return [];
    const count = (status: LedgerStatus): number => rows.filter((row) => row.status === status).length;
    return [`${target} ${count("kept")} kept, ${count("degraded")} degraded, ${count("omitted")} omitted`];
  });
}

/** An omitted row as `generate --strict` lists it: target, construct, subject and why. */
export function ledgerRowLine(row: LedgerRow): string {
  return `${row.target} ${row.construct} ${row.subject}${row.why ? `: ${row.why}` : ""}`;
}
