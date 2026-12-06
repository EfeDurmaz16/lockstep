import type {
  ApiIR,
  ArrayFormat,
  AuthRequirement,
  AuthScheme,
  Discriminator,
  Omission,
  Operation,
  Pagination,
  Param,
  Resource,
  Schema,
  Webhook,
} from "../ir.js";
import { HTTP_METHODS } from "../ir.js";
import type { ClientModel, ResourceNode } from "../client/model.js";
import type { ExampleHints, PropertyHint } from "../example-synth.js";
import type { OperationKey } from "../match/key.js";
import type { SourceDocument } from "../source/document.js";
import { KEYWORDS } from "../source/keywords.js";
import { isRecord, type JsonObject } from "../source/json.js";
import { loadApi, type LoadOptions } from "../source/load.js";
import { pointerParent, pointerTokens, type JsonPointer } from "../source/pointers.js";
import { graphFromLegacyIr, legacyFileMeta, type LegacyMeta } from "./from-legacy.js";
import { scanUnmodeled } from "./legacy-loss.js";
import { graphOfDocument, isScalarValue, singularOf, successUse, type LowerOptions } from "./lower.js";
import { graphReader, objectOf, rawBodyMedia, sentMedia, v1ResourceGrouping } from "./resolve.js";
import { errorMedia, mediaChoices } from "./responses.js";
import { deepFreeze, UNRESOLVED_REF } from "./schema.js";
import { INFERRED_HEADER_SCHEME } from "./semantics/auth.js";
import { continuationInputs, pageCursorPath, pageInputIsCursor, pageItemsPath, pageTerminalPaths, type PaginationIndex } from "./semantics/pagination.js";
import { followLocalRef } from "./semantics/refs.js";
import { DIAGNOSTIC_CODES, sortOmissions, type Diagnostic } from "./diagnostics.js";
import type { ApiGraph, OperationNode, PaginationFact, ParamDecl, Scalar, ScalarUse, SchemeId, TagMapping, TypeDecl, TypeId, Use, ValuePath } from "./types.js";
import type { RouteConstraints, SpecConstraints } from "./values.js";

/*
 * The legacy view (design-pr3 3.6, 4.8): today's ApiIR built from the graph,
 * for the emitters and consumers that still read one. Resolved mode builds the
 * tree v1 built: every use gets its own frozen node, and within one root (a
 * parameter, a body, a response, a table entry) a component already expanded
 * once is `{ kind: "ref", name }` at every later use, siblings included, which
 * is where v1 cut cycles and repeats too. Sharing one node per decl (the
 * design's first reading) changed kits, because emitters key caches on node
 * identity, and made the view's JSON exponential where a spec shares a schema
 * at many levels (Stripe: 43 GB written out); see `LegacyNodes.schemaOf`.
 * A component object carries its name; `api.schemas[name]` is its own root.
 *
 * By-reference mode (design-pr3 3.6): every use of a component is
 * `{ kind: "ref", name, nullable? }`, inline shapes are expanded at their use,
 * and `api.schemas` holds each component once. No legacy emitter reads it yet
 * (src/legacy-emit/modes.ts); appendix A lists what a consumer must handle
 * before it may.
 *
 * Auth, pagination, streams and webhooks are projected the way v1 read them,
 * so the legacy emitters see what they saw before: the page style is the input
 * the operation declares, and a scheme v1 cannot express (a Link header, a
 * next URL, Stripe's starting_after) keeps v1's reading of that input. An owner
 * hint the v1 shape can express (a cursor with its response path, a page with
 * both terminal paths, an offset) is projected as the owner declared it. The
 * stream flags follow v1's reading of every response. The graph keeps the
 * full facts.
 *
 * The constraint and example projections (legacyConstraints,
 * legacyExampleHints) return v1's types, whose values are raw JSON Schema read
 * by src/graph/values.ts. The graph decides which operations, parameters,
 * bodies and components exist; the raw nodes are read from the loaded
 * document at the graph's pointers.
 */

export type LegacyMode = "resolved" | "by-reference";

export interface LegacyOptions {
  /**
   * Default "resolved" for OpenAPI and Swagger 2, "by-reference" for GraphQL: each input's view keeps the
   * tree its v1 front end built. parseGraphql wrote a ref at every use of a named type and each named type
   * once in `schemas`, which is the by-reference view.
   */
  mode?: LegacyMode;
  /** Resource grouping and operation names come from the model when it is given; otherwise from v1's grouping (src/shape.ts). */
  model?: ClientModel;
  /**
   * The document the graph was lowered from. When it is given, `omitted` keeps v1's encounter order and
   * `degraded` holds the rows v1 printed for what the legacy shape cannot carry (the loss pass,
   * src/graph/legacy-loss.ts) beside the lowerer's own rows. Without it both lists are the graph's diagnostics.
   */
  doc?: SourceDocument;
}

/** What a legacy view was built from. */
export interface LegacyOrigin {
  readonly graph: ApiGraph;
  readonly model?: ClientModel;
  readonly mode: LegacyMode;
  /**
   * The document the graph was lowered from, when the view was built with it. The constraint and example
   * projections (legacyConstraints, legacyExampleHints) read raw schema nodes at the graph's pointers, so a
   * view that was loaded holds what they need; one built from a graph alone (readGraph, a legacy IR) has none.
   */
  readonly doc?: SourceDocument;
}

const ORIGIN = Symbol.for("lockstep.legacy.origin");
const OPERATION = Symbol.for("lockstep.legacy.operation");

/** The graph a legacy view was built from, held on a non-enumerable symbol so no module state is needed. */
export function legacyOrigin(api: ApiIR): LegacyOrigin | undefined {
  return (api as unknown as Record<symbol, LegacyOrigin | undefined>)[ORIGIN];
}

/**
 * The graph behind a legacy view: the one toLegacyIr built it from, or, for an IR with none (built by
 * hand, read from an ir.json), its up-conversion through graphFromLegacyIr. `meta` names that IR's
 * source; by default an ir.json of no bytes, which is enough for graphDigest (it reads no source identity).
 */
export function graphOfView(api: ApiIR, meta: () => LegacyMeta = () => legacyFileMeta(api, "")): ApiGraph {
  return legacyOrigin(api)?.graph ?? graphFromLegacyIr(api, meta());
}

/** The graph key of a legacy operation built by toLegacyIr. */
export function legacyOperationKey(op: Operation): OperationKey | undefined {
  return (op as unknown as Record<symbol, OperationKey | undefined>)[OPERATION];
}

/**
 * Codes the v1 IR never carried in `degraded`; showing them would change inspect and README output: the
 * owner hint rows and the info codes only the keyword registry writes (spec.metadata, spec.annotation, ...).
 */
const NOT_LEGACY_ROWS = new Set([
  "hint.stainless",
  "hint.unusable",
  ...KEYWORDS.flatMap(({ rule }) => (rule.fate === "info" || rule.fate === "degraded") && !DIAGNOSTIC_CODES[rule.code] ? [rule.code] : []),
]);

/** v1's id for the inferred header key scheme. */
const LEGACY_INFERRED_HEADER = "__lockstep_inferred_header";

function legacySchemeName(id: SchemeId): string {
  return id === INFERRED_HEADER_SCHEME ? LEGACY_INFERRED_HEADER : id;
}

/** Which resource each operation of the graph belongs to, and the resources in the view's order. */
interface ViewGrouping {
  readonly names: readonly string[];
  readonly order: readonly string[];
  readonly methods?: readonly (string | undefined)[];
  readonly singulars?: readonly (string | undefined)[];
}

function viewGrouping(list: readonly OperationNode[], model: ClientModel | undefined): ViewGrouping {
  const v1Grouping = v1ResourceGrouping(list);
  if (model) return modelGrouping(model, list, v1Grouping);
  return recordedGrouping(list) ?? v1Grouping;
}

/** The view's `omitted` and `degraded`: v1's rows when the document is in hand (legacyRows), else the graph's own. */
function viewRows(graph: ApiGraph, doc: SourceDocument | undefined): { omitted: Omission[]; degraded: Omission[] } {
  return doc ? legacyRows(graph, doc) : {
    omitted: graph.diagnostics.filter((row) => row.severity === "operation").map(omissionOf),
    degraded: graph.diagnostics.filter((row) => row.severity !== "operation" && !NOT_LEGACY_ROWS.has(row.code)).map(omissionOf),
  };
}

/** `source.operationCount`: the operations the graph holds and the ones it found no address for. */
function declaredOperationCount(graph: ApiGraph): number {
  return graph.operations.size + graph.diagnostics.filter((row) => row.code === "operation.unaddressable").length;
}

/**
 * The operations the legacy view holds, and the graph its rows are read from: a raw-body operation reads as if the
 * lowerer had refused it, a row in `omitted` and not one in the operation count.
 */
function viewedOperations(graph: ApiGraph): { list: OperationNode[]; viewed: ApiGraph; refused: number } {
  const rows: Diagnostic[] = [];
  const list = [...graph.operations.values()].filter((node) => {
    const refusal = graph.source.dialect === "graphql" ? undefined : rawBodyRefusal(node);
    if (refusal) rows.push(refusal);
    return !refusal;
  });
  return { list, viewed: rows.length ? { ...graph, diagnostics: [...graph.diagnostics, ...rows] } : graph, refused: rows.length };
}

/**
 * The refusal row of an operation whose body is raw text or bytes. The native SDKs send such a body (descriptor
 * encodings `text` and `bytes`), so the graph keeps the operation. The legacy view's readers know json, form and
 * multipart only and would send it as JSON, the silent fallback DECISIONS.md refused, so the view leaves it out
 * with the row the lowerer wrote before the SDKs could send it.
 */
function rawBodyRefusal(node: OperationNode): Diagnostic | undefined {
  const media = rawBodyMedia(node.body);
  if (!media) return undefined;
  const tokens = pointerTokens(node.pointer);
  const path = tokens?.[0] === "paths" && tokens[1] !== undefined ? tokens[1] : node.route.path;
  return {
    code: "requestBody.contentType",
    severity: "operation",
    message: `request body content-type ${media.mediaType} is not supported`,
    pointer: node.pointer,
    path,
    method: node.route.method,
  };
}

/** The names `api.schemas` is keyed by: each component decl's authored name, in the graph's order. */
function viewSchemaIds(graph: ApiGraph): Map<string, TypeId> {
  const out = new Map<string, TypeId>();
  for (const decl of graph.types.values()) {
    if (decl.origin === "component" && decl.hint.authored !== undefined) out.set(decl.hint.authored, decl.id);
  }
  return out;
}

/** What `inspect --json` prints from the legacy view. */
export interface LegacySummary {
  readonly name: ApiIR["name"];
  readonly version: ApiIR["version"];
  readonly baseUrl: ApiIR["baseUrl"];
  readonly auth: ApiIR["auth"];
  readonly operations: number;
  readonly resources: number;
  readonly schemas: number;
  readonly omitted: readonly Omission[];
  readonly degraded: readonly Omission[];
}

/**
 * The counts and lists of toLegacyIr(graph, options), read without building the view: no legacy operation,
 * parameter or schema node is made. A command that only counts (`inspect --json`) asks this, so a large spec
 * does not pay for a tree nothing reads. Every value comes from the helper toLegacyIr itself calls.
 */
export function legacySummary(graph: ApiGraph, options: Pick<LegacyOptions, "model" | "doc"> = {}): LegacySummary {
  const { list, viewed, refused } = viewedOperations(graph);
  const { omitted, degraded } = viewRows(viewed, options.doc);
  return {
    name: graph.api.title,
    version: graph.api.version,
    baseUrl: graph.api.baseUrl,
    auth: singleSchemeAuth(graph.auth.default.map(requirementOf), authSchemesOf(graph)).kind,
    operations: declaredOperationCount(graph) - refused,
    resources: viewGrouping(list, options.model).order.length,
    schemas: viewSchemaIds(graph).size,
    omitted,
    degraded,
  };
}

/** How many times toLegacyIr has built a view in this process. Read by the test that holds `inspect --json` to none. */
export const legacyViews = { built: 0 };

export function toLegacyIr(graph: ApiGraph, options: LegacyOptions = {}): ApiIR {
  legacyViews.built += 1;
  // GraphQL enters the graph from parseGraphql's IR (graphFromLegacyIr, cut C3), so its view keeps that IR's
  // conventions: no stamped discriminator tags, `deprecated` only when true, no per-operation or API-level
  // requirement lists (parseGraphql records the one scheme), and pagination after the document.
  const graphql = graph.source.dialect === "graphql";
  const mode = options.mode ?? (graphql ? "by-reference" : "resolved");
  const nodes = new LegacyNodes(graph, mode === "by-reference", options.doc, !graphql);
  const pages: PaginationIndex = graphReader((id) => graph.types.get(id), graph.responses.byId, "toLegacyIr");
  const schemas: Record<string, Schema> = {};
  for (const [name, id] of viewSchemaIds(graph)) schemas[name] = nodes.node(id);

  const { list, viewed, refused } = viewedOperations(graph);
  const grouping = viewGrouping(list, options.model);
  const resources = new Map<string, Resource>();
  list.forEach((node, index) => {
    const name = grouping.names[index]!;
    const resource = resources.get(name) ?? { name, singular: grouping.singulars?.[index] ?? singularOf(name), operations: [] };
    resource.operations.push(legacyOperation(graph, nodes, pages, node, name, grouping.methods?.[index]));
    resources.set(name, resource);
  });

  const { omitted, degraded } = viewRows(viewed, options.doc);
  const authSchemes = authSchemesOf(graph);
  const authRequirements = graph.auth.default.map(requirementOf);
  const authScheme = singleSchemeAuth(authRequirements, authSchemes);
  const webhooks: Webhook[] = graph.events.deliveries.filter((delivery) => delivery.source === "webhooks").map((delivery) => ({
    name: delivery.name,
    method: delivery.method,
    body: nodes.schemaOf(delivery.body),
    summary: delivery.doc?.summary,
    description: delivery.doc?.description,
  }));
  const api: ApiIR = {
    name: graph.api.title,
    version: graph.api.version,
    baseUrl: graph.api.baseUrl,
    description: graph.api.description,
    auth: authScheme.kind,
    authScheme,
    ...(Object.keys(authSchemes).length && !graphql ? { authSchemes } : {}),
    ...(graphql ? {} : { authRequirements }),
    resources: grouping.order.map((name) => resources.get(name)!),
    ...(webhooks.length || graph.events.signature
      ? { webhooks: { events: webhooks, ...(graph.events.signature ? { signature: graph.events.signature } : {}) } }
      : {}),
    schemas,
    ...(omitted.length ? { omitted } : {}),
    ...(degraded.length ? { degraded } : {}),
    source: {
      openapi: graph.source.specVersion,
      pathCount: graph.source.paths,
      operationCount: declaredOperationCount(graph) - refused,
    },
  };
  const origin: LegacyOrigin = { graph, ...(options.model ? { model: options.model } : {}), mode, ...(options.doc ? { doc: options.doc } : {}) };
  Object.defineProperty(api, ORIGIN, { value: origin, enumerable: false });
  return api;
}

/**
 * The grouping a legacy IR recorded: graphFromLegacyIr keeps each operation's resource and method as
 * declared hints (the lowerer writes owner hints, never declared ones). Used when every operation has
 * one, so a GraphQL view and a migrated ir.json keep the resources their front end named.
 */
function recordedGrouping(list: readonly OperationNode[]): { names: string[]; order: string[]; methods: (string | undefined)[]; singulars: (string | undefined)[] } | undefined {
  const names: string[] = [];
  const methods: (string | undefined)[] = [];
  const singulars: (string | undefined)[] = [];
  for (const node of list) {
    const hints = node.grouping.hints;
    if (hints?.group?.source !== "declared" || hints.group.value.length !== 1) return undefined;
    names.push(hints.group.value[0]!);
    methods.push(hints.method?.source === "declared" ? hints.method.value : undefined);
    singulars.push(hints.singular?.source === "declared" ? hints.singular.value : undefined);
  }
  return { names, order: [...new Set(names)], methods, singulars };
}

export interface LegacyApiOptions extends LoadOptions, LowerOptions {
  mode?: LegacyMode;
}

/**
 * The legacy IR of a spec as the product reads it: loadApi, the graph (lowerApi for OpenAPI and
 * Swagger 2, graphFromLegacyIr(parseGraphql) for GraphQL), then toLegacyIr with the loaded document, so
 * the loss pass runs and the view's origin holds what the constraint and example projections read. The
 * call that replaced the v1 parser (design-pr3 G4.4) and parseGraphql as an entry point (G4.2).
 */
export function legacyApi(input: string, options: LegacyApiOptions = {}): ApiIR {
  const { graph, doc } = loadedGraph(input, options);
  const view = toLegacyIr(graph, { ...(doc ? { doc } : {}), ...(options.mode ? { mode: options.mode } : {}) });
  if (doc) VIEW_DOCUMENTS.set(view, doc);
  return view;
}

const VIEW_DOCUMENTS = new WeakMap<ApiIR, SourceDocument>();

/**
 * The document legacyApi loaded `view` from (none for GraphQL SDL, or for a view built another way). A generation
 * handed the view reads the document here instead of loading the spec again, which would read its files.
 */
export function documentOfView(view: ApiIR): SourceDocument | undefined {
  return VIEW_DOCUMENTS.get(view);
}

/** A spec's graph and the document the legacy view's loss pass and projections read (none for GraphQL SDL). */
export interface LoadedGraph {
  readonly graph: ApiGraph;
  readonly doc?: SourceDocument;
}

/** legacyApi up to the view: loadApi, then the graph. What a command that reads the graph alone loads. */
export function loadedGraph(input: string, options: LegacyApiOptions = {}): LoadedGraph {
  const doc = loadApi(input, options);
  // An SDL view keeps no document: the loss pass and the projections read raw OpenAPI nodes, and SDL has none.
  return { graph: graphOfDocument(doc, options), ...(doc.dialect === "graphql" ? {} : { doc }) };
}

/** A model resource chain as one legacy resource name: ["terminal", "readers"] is "terminal_readers". */
function chainName(path: readonly string[]): string {
  return path.map((segment) => segment.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase()).join("_");
}

/**
 * Resource grouping and operation names from the client model: one legacy
 * resource per resource node that holds operations (tree order), each
 * operation named by its canonical verb. An operation the model does not hold,
 * or one at the client root, keeps v1's grouping.
 */
function modelGrouping(
  model: ClientModel,
  list: readonly OperationNode[],
  fallback: { names: readonly string[]; order: readonly string[] },
): { names: string[]; order: string[]; methods: (string | undefined)[] } {
  const order: string[] = [];
  const visit = (node: ResourceNode): void => {
    const name = chainName(node.path);
    if (node.operations.length && name && !order.includes(name)) order.push(name);
    node.children.forEach(visit);
  };
  visit(model.resources);
  const names: string[] = [];
  const methods: (string | undefined)[] = [];
  list.forEach((node, index) => {
    const contract = model.operations.get(node.key);
    const name = contract ? chainName(contract.resource) : "";
    names.push(name || fallback.names[index]!);
    methods.push(name ? contract!.canonical.full.split(".").at(-1) : undefined);
  });
  for (const name of [...fallback.order, ...names]) if (names.includes(name) && !order.includes(name)) order.push(name);
  return { names, order: order.filter((name) => names.includes(name)), methods };
}

/**
 * The legacy view's `omitted` and `degraded` as v1 printed them, so `inspect`, `check` and the kit
 * README say what they said until the capability ledger is printed (PR 9): the refused operations in
 * v1's encounter order, and the reduced rows sorted as v1 sorted them, built from the rows v1's parse.ts
 * wrote itself (the lowerer writes the same ones) and the loss pass's rows for everything the legacy
 * shape cannot carry. A path item refused whole reports nothing beneath it, as in v1. Rows only the
 * graph writes (schema.allOfConflict, lockstep.keywordNotConsumed, the registry's own codes) stay in
 * `graph.diagnostics`, which `inspect --json` counts.
 */
function legacyRows(graph: ApiGraph, doc: SourceDocument): { omitted: Omission[]; degraded: Omission[] } {
  const omitted = refusedInDocumentOrder(graph.diagnostics.filter((row) => row.severity === "operation").map(omissionOf), doc);
  const droppedPaths = new Set(omitted.filter((row) => !row.method).map((row) => row.path));
  const lowerer = graph.diagnostics.filter(lowererRow).map(omissionOf);
  const lost = scanUnmodeled(doc.root).filter((row) => !droppedPaths.has(row.path));
  return { omitted, degraded: sortOmissions([...lowerer, ...lost]) };
}

/** The reduced rows v1's parse.ts wrote beside its scan; the lowerer writes them with the same text. */
const V1_PARSER_ROWS = new Set(["auth.unusable", "auth.scopes", "path.literalQuery", "operation.getBody"]);

/**
 * A graph row the legacy `degraded` list keeps beside the loss pass: one v1's parse.ts wrote itself.
 * Rows of the v1 code table are the loss pass's to write (with v1's wording, path and count), except
 * the formData-beside-body row, which v1's parse.ts wrote at the operation's parameter list and the
 * lowerer writes there too.
 */
function lowererRow(row: Diagnostic): boolean {
  if (row.severity === "operation") return false;
  if (row.code === "parameter.in") return /\/parameters$/.test(row.pointer);
  return V1_PARSER_ROWS.has(row.code);
}

/**
 * Refused operations in the order v1 met them: path items in document order; under one path the
 * path item's own row, then the methods it refused in the order the item writes them, then
 * additionalOperations, then the operations refused while lowering, in HTTP_METHODS order; the
 * unaddressable pairs, found after grouping, last. Rows with equal places keep the graph's order.
 */
function refusedInDocumentOrder(rows: readonly Omission[], doc: SourceDocument): Omission[] {
  const paths = isRecord(doc.root.paths) ? doc.root.paths : {};
  const pathRank = new Map(Object.keys(paths).map((path, index) => [path, index] as const));
  const keysOf = (path: string, under?: string): string[] => {
    let item = paths[path];
    for (let depth = 0; depth < 16 && isRecord(item) && typeof item.$ref === "string" && item.$ref.startsWith("#"); depth += 1) item = doc.get(item.$ref as JsonPointer);
    const node = under && isRecord(item) ? item[under] : item;
    return isRecord(node) ? Object.keys(node) : [];
  };
  const place = (row: Omission): [number, number] => {
    if (row.construct === "operation.unaddressable") return [Number.MAX_SAFE_INTEGER, 0];
    const path = pathRank.get(row.path) ?? Number.MAX_SAFE_INTEGER - 1;
    if (!row.method) return [path, -1];
    if (row.construct === "operation.invalid" || row.construct === "method.headBody" || row.construct === "method.unsupported") return [path, keysOf(row.path).indexOf(row.method)];
    if (row.construct === "method.additionalOperation") return [path, 1_000 + keysOf(row.path, "additionalOperations").indexOf(row.method)];
    return [path, 2_000 + (HTTP_METHODS as readonly string[]).indexOf(row.method)];
  };
  return rows
    .map((row, index) => ({ row, index, at: place(row) }))
    .sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1] || a.index - b.index)
    .map((entry) => entry.row);
}

function omissionOf(row: Diagnostic): Omission {
  return {
    path: row.path ?? row.pointer,
    ...(row.method && row.count === undefined ? { method: row.method } : {}),
    reason: row.message,
    pointer: row.pointer,
    construct: row.code,
    severity: row.severity,
    ...(row.count !== undefined ? { count: row.count } : {}),
  };
}

/* ------------------------------------------------------------------------
 * Operations
 * --------------------------------------------------------------------- */

function legacyOperation(graph: ApiGraph, nodes: LegacyNodes, pages: PaginationIndex, node: OperationNode, resource: string, method?: string): Operation {
  const kind = node.kind.value;
  const refined = node.kind.why === "singleton";
  const suffix = node.variant && !refined ? node.variant.name : "";
  const dispatchQuery = node.dispatch?.query ?? {};
  const dispatchHeaders = node.dispatch?.headers ?? {};
  const credentialHeaders = credentialHeadersOf(graph, node);
  const params = (location: ParamDecl["in"]): Param[] => node.params
    .filter((param) => param.in === location)
    .filter((param) => location !== "query" || !(param.wire in dispatchQuery))
    .filter((param) => location !== "header" || (!(param.wire in dispatchHeaders) && !credentialHeaders.has(param.wire.toLowerCase())))
    .map((param) => legacyParam(graph, nodes, param));
  const chosen = sentMedia(node.body);
  const success = legacySuccess(graph, nodes, node);
  const errorBodies = new Map<string, () => Schema>();
  for (const error of node.errors) {
    const decl = graph.responses.byId.get(error.response);
    if (!decl) continue;
    const index = errorMedia(mediaChoices(decl.content), graph.source.dialect);
    if (index !== undefined) errorBodies.set(String(error.status), () => nodes.schemaOf(decl.content[index]!.type));
  }
  const errorStatuses = [...new Set(node.responses.map((use) => use.status).filter((status): status is number => typeof status === "number" && status >= 400 && status <= 599))].sort((a, b) => a - b);
  const base = node.variant ? graph.operations.get(node.variant.of) : undefined;
  const pagination = projectedPagination(graph, pages, node);
  const stream = legacyStream(graph, nodes, node);
  const graphql = graph.source.dialect === "graphql";
  const op: Operation = {
    id: node.operationId?.value ?? node.key,
    idAuthored: node.operationId?.authored ?? false,
    name: method ? `${resource}.${method}` : refined ? `${resource}.get` : `${resource}.${kind}${suffix ? `${suffix.charAt(0).toUpperCase()}${suffix.slice(1)}` : ""}`,
    ...(node.grouping.hints?.lockstepName ? { nameOverride: node.grouping.hints.lockstepName.value } : {}),
    kind,
    method: node.route.method,
    path: node.route.path,
    pathParams: params("path"),
    queryParams: params("query"),
    headerParams: params("header"),
    cookieParams: params("cookie"),
    ...(Object.keys(dispatchQuery).length || Object.keys(dispatchHeaders).length
      ? { dispatch: { ...(Object.keys(dispatchQuery).length ? { query: { ...dispatchQuery } } : {}), ...(Object.keys(dispatchHeaders).length ? { headers: { ...dispatchHeaders } } : {}) } }
      : {}),
    body: chosen ? nodes.schemaOf(chosen.type) : undefined,
    bodyRequired: Boolean(chosen && node.body?.required),
    bodyEncoding: chosen ? node.body?.encoding : undefined,
    success: success.schema,
    successStatus: success.status,
    successMediaType: node.success?.mediaType,
    ...(success.empty ? { successEmpty: true } : {}),
    // parseGraphql: a delete-shaped field; v1: the DELETE method.
    destructive: graphql ? kind === "delete" : node.route.method === "delete",
    idempotent: node.retry.idempotent,
    summary: node.doc?.summary,
    description: node.doc?.description,
    successDescription: node.successDescription,
    // parseGraphql wrote `deprecated` only on a deprecated field.
    deprecated: graphql ? (node.deprecated ? true : undefined) : node.deprecated !== undefined,
    errorStatuses,
    errorBodies: errorBodies.size ? lazyRecord(errorBodies) : undefined,
    stream: stream.stream || undefined,
    ...(stream.event ? { streamEvent: stream.event } : {}),
    streamJson: stream.json || undefined,
    ...(graphql && node.auth.inherited ? {} : { authRequirements: node.auth.requirements.map(requirementOf) }),
    ...(node.auth.degraded ? { authDegraded: true as const } : {}),
    ...(node.variant && base ? { variant: { of: base.operationId?.value ?? base.key, name: node.variant.name } } : {}),
    // Last, where each front end attached it (v1 after grouping and variants, parseGraphql after the
    // document), so an ir.json keeps its key order.
    ...(pagination && !node.graphql ? { pagination } : {}),
    ...(node.graphql ? { graphql: { ...node.graphql } } : {}),
    ...(pagination && node.graphql ? { pagination } : {}),
  };
  Object.defineProperty(op, OPERATION, { value: node.key, enumerable: false });
  return op;
}

/** "$" for the body itself, "$.a.b" below it: v1's path strings. */
/**
 * A record whose entries are built on first read and kept: each read of a key returns the same node. The
 * error bodies are a root each (a fresh tree per use, cut the way v1 cut it), so building one later gives the
 * node an eager build gave. Few readers open them, and on Stripe they were about half of the view's heap.
 */
function lazyRecord(entries: ReadonlyMap<string, () => Schema>): Record<string, Schema> {
  const record: Record<string, Schema> = {};
  for (const [key, build] of entries) {
    let built: Schema | undefined;
    Object.defineProperty(record, key, { enumerable: true, get: () => (built ??= build()) });
  }
  return record;
}

function dollarPath(path: ValuePath): string {
  return path.length ? `$.${path.join(".")}` : "$";
}

/**
 * v1's Pagination, read from the graph the way v1 read it (paginationFrom):
 * the style is the input the operation declares (a cursor or time cursor, then
 * a page, then an offset), whatever scheme the graph settled on, and the
 * cursor path is read for every style. Present only when the graph pages the
 * operation, the operation is a list, and it declares such an input. An owner
 * hint the v1 shape can express is projected as declared instead.
 */
function projectedPagination(graph: ApiGraph, pages: PaginationIndex, node: OperationNode): Pagination | undefined {
  // A declared fact is a legacy IR's own Pagination (graphFromLegacyIr): it reads back as written.
  if (node.pagination?.source === "declared") return hintedPagination(node.pagination.value, true);
  if (!node.pagination || node.kind.value !== "list") return undefined;
  if (node.pagination.source === "owner-hint") {
    const declared = hintedPagination(node.pagination.value);
    if (declared) return declared;
  }
  const inputs = continuationInputs(node, pages);
  const continuation = inputs.cursor ?? inputs.timeCursor;
  const input = continuation ?? inputs.page ?? inputs.offset;
  if (!input) return undefined;
  const body = successUse(graph.responses.byId, graph.source.dialect, node.success);
  const items = pageItemsPath(body, pages);
  // A page with nowhere for rows is not a page v1's pager could walk (DECISIONS 2026-09-03).
  if (!items.length && objectOf(body, pages)?.fields.length === 0) return undefined;
  const cursor = pageCursorPath(body, pages);
  // A string page input with a next cursor field is planned as a cursor (paginationFor says the same).
  const pageCursor = !continuation && inputs.page !== undefined && cursor !== undefined && pageInputIsCursor(inputs.page, pages);
  const style: Pagination["style"] = continuation || pageCursor ? "cursor" : inputs.page ? "page" : "offset";
  const terminal = style === "page" ? pageTerminalPaths(body, pages) : undefined;
  return {
    style,
    param: input.slot.name,
    ...(inputs.in === "body" ? { location: "body" as const } : {}),
    ...(inputs.limit ? { limitParam: inputs.limit.slot.name } : {}),
    itemsPath: dollarPath(items),
    ...(cursor ? { cursorPath: dollarPath(cursor.path) } : {}),
    ...(terminal ? { currentPagePath: dollarPath(terminal.currentPath), totalPagesPath: dollarPath(terminal.totalPagesPath) } : {}),
  };
}

/**
 * A declared page strategy in v1's shape, when v1's shape can say it: a cursor with its response path, a
 * page (with both terminal paths or none), an offset. `recorded` reads back a legacy IR's own Pagination
 * (graphFromLegacyIr's encoding): a GraphQL variable slot is the IR's default location, and a cursor with
 * no response path ([]) is a cursor the runtime looks up by key, so it has no cursorPath.
 */
function hintedPagination(fact: PaginationFact, recorded = false): Pagination | undefined {
  const scheme = fact.scheme;
  if (scheme.kind !== "cursor" && scheme.kind !== "page" && scheme.kind !== "offset") return undefined;
  if (scheme.in.in !== "query" && scheme.in.in !== "body" && !(recorded && scheme.in.in === "graphqlVariable")) return undefined;
  if (scheme.kind === "cursor" && !scheme.nextPath.length && !recorded) return undefined;
  const terminal = scheme.kind === "page" && typeof scheme.terminal === "object" && "currentPath" in scheme.terminal ? scheme.terminal : undefined;
  return {
    style: scheme.kind,
    param: scheme.in.name,
    ...(scheme.in.in === "body" ? { location: "body" as const } : {}),
    ...(fact.limit ? { limitParam: fact.limit.name } : {}),
    itemsPath: dollarPath(fact.itemsPath),
    ...(scheme.kind === "cursor" && scheme.nextPath.length ? { cursorPath: dollarPath(scheme.nextPath) } : {}),
    ...(scheme.kind === "page" && scheme.nextPath?.length ? { cursorPath: dollarPath(scheme.nextPath) } : {}),
    ...(terminal ? { currentPagePath: dollarPath(terminal.currentPath), totalPagesPath: dollarPath(terminal.totalPagesPath) } : {}),
  };
}

/**
 * v1's stream flags: `stream` when any response declares `text/event-stream`,
 * the event type from the first such entry with a type (the success response
 * first), and `json` when the success response declares JSON beside the stream.
 */
function legacyStream(graph: ApiGraph, nodes: LegacyNodes, node: OperationNode): { stream: boolean; event?: Schema; json: boolean } {
  const isSse = (mediaType: string): boolean => mediaType === "text/event-stream";
  const ordered = [...(node.success ? [node.success.response] : []), ...node.responses.map((use) => use.response)];
  const decls = [...new Set(ordered)].map((id) => graph.responses.byId.get(id)).filter((decl) => decl !== undefined);
  if (!decls.some((decl) => decl.content.some((media) => isSse(media.mediaType)))) return { stream: false, json: false };
  const event = decls.flatMap((decl) => decl.content).find((media) => isSse(media.mediaType) && media.type)?.type;
  const success = node.success ? graph.responses.byId.get(node.success.response) : undefined;
  const media = (success?.content ?? []).map((entry) => (entry.mediaType.split(";")[0] ?? "").trim().toLowerCase());
  return { stream: true, ...(event ? { event: nodes.schemaOf(event) } : {}), json: media.includes("text/event-stream") && media.some((key) => /json/.test(key)) };
}

/** v1's success schema: an empty object for 204 and 205, the picked media's type, or `any` when no body is readable. */
function legacySuccess(graph: ApiGraph, nodes: LegacyNodes, node: OperationNode): { schema: Schema; status: number; empty: boolean } {
  const success = node.success;
  if (!success) return { schema: { kind: "any" }, status: 200, empty: false };
  if (success.status === 204 || success.status === 205) {
    return { schema: nodes.freeze({ kind: "object", properties: {}, required: [], additional: false, nullable: false }), status: success.status, empty: false };
  }
  const use = successUse(graph.responses.byId, graph.source.dialect, success);
  return { schema: use ? nodes.schemaOf(use) : { kind: "any" }, status: success.status, empty: success.empty };
}

function legacyParam(graph: ApiGraph, nodes: LegacyNodes, param: ParamDecl): Param {
  const schema = nodes.schemaOf(param.type);
  const example = param.examples?.find(isScalarValue);
  const fallback = isScalarValue(param.default) ? param.default : undefined;
  const arrayFormat = schema.kind === "array" ? arrayFormatOfStyle(graph, param) : undefined;
  return {
    name: param.wire,
    schema,
    required: param.required,
    description: param.doc?.description,
    ...(example !== undefined ? { example } : {}),
    ...(fallback !== undefined ? { default: fallback } : {}),
    ...(arrayFormat ? { arrayFormat } : {}),
  };
}


/** The single-key array serialization v1 recorded: Swagger 2 collectionFormat, or a query style with explode false. */
function arrayFormatOfStyle(graph: ApiGraph, param: ParamDecl): ArrayFormat | undefined {
  if (param.in !== "query") return undefined;
  const { style, explode } = param.style;
  if (graph.source.dialect === "swagger2" && style === "tsv") return "tsv";
  if (explode) return undefined;
  if (style === "form") return "csv";
  if (style === "spaceDelimited") return "ssv";
  if (style === "pipeDelimited") return "pipes";
  return undefined;
}

/** API-key header schemes an operation authenticates with: the client sends them from its config, so they are not inputs. */
function credentialHeadersOf(graph: ApiGraph, node: OperationNode): Set<string> {
  const out = new Set<string>();
  for (const requirement of node.auth.requirements) {
    for (const { scheme } of requirement.schemes) {
      const declared = graph.auth.schemes.get(scheme);
      if (declared && (declared.kind === "apiKey" && declared.in === "header")) out.add(declared.name.toLowerCase());
      if (declared && declared.kind === "inferredHeaderKey") out.add(declared.name.toLowerCase());
    }
  }
  return out;
}

function requirementOf(requirement: ApiGraph["auth"]["default"][number]): AuthRequirement {
  return { schemes: requirement.schemes.map(({ scheme, scopes }) => ({ name: legacySchemeName(scheme), scopes: [...scopes] })) };
}

function authSchemesOf(graph: ApiGraph): Record<string, AuthScheme> {
  const out: Record<string, AuthScheme> = {};
  for (const name of [...graph.auth.schemes.keys()].sort()) {
    const scheme = graph.auth.schemes.get(name)!;
    out[legacySchemeName(name)] = scheme.kind === "bearer" || scheme.kind === "oauth2" || scheme.kind === "openIdConnect"
      ? { kind: "bearer", in: "header", name: "Authorization", scheme: "bearer" }
      : scheme.kind === "basic"
        ? { kind: "basic", in: "header", name: "Authorization", scheme: "basic" }
        : scheme.kind === "apiKey"
          ? { kind: "apiKey", in: scheme.in, name: scheme.name }
          : scheme.kind === "inferredHeaderKey"
            ? { kind: "apiKey", in: "header", name: scheme.name }
            : { kind: "none", scheme: scheme.raw };
  }
  return out;
}

/** The pre-authority single-scheme projection: the first usable scheme, none when anonymous is allowed. */
function singleSchemeAuth(requirements: readonly AuthRequirement[], schemes: Record<string, AuthScheme>): AuthScheme {
  if (!requirements.length || requirements.some((alternative) => alternative.schemes.length === 0)) return { kind: "none" };
  for (const alternative of requirements) {
    for (const required of alternative.schemes) {
      const scheme = schemes[required.name];
      if (scheme && scheme.kind !== "none") return scheme;
    }
  }
  return { kind: "none" };
}

/* ------------------------------------------------------------------------
 * Schema nodes
 * --------------------------------------------------------------------- */

type ObjectSchema = Extract<Schema, { kind: "object" }>;

class LegacyNodes {
  private readonly memo = new Map<TypeId, Schema>();
  /** How many decl nodes are being built around the current use: 0 where an operation or a webhook uses a type. */
  private depth = 0;
  /** The components expanded so far in the current root (v1's `seen`). */
  private seen = new Set<TypeId>();
  private building = new Set<TypeId>();
  /** Discriminator tags each named object answers to, by property: v1 stamped them on every copy (stampNamedSchemas). */
  private readonly stamps = new Map<string, Map<string, string[]>>();
  /** By-reference mode: one frozen ref node per component and nullability. */
  private readonly refs = new Map<string, Schema>();

  /** `stampTags` false: the front end never stamped discriminator tags onto members (parseGraphql). */
  constructor(private readonly graph: ApiGraph, private readonly byReference = false, private readonly doc?: SourceDocument, stampTags = true) {
    for (const decl of stampTags ? renderedUnions(graph) : []) {
      if (decl.shape.kind !== "union" || !decl.shape.discriminator) continue;
      const { property, mapping } = decl.shape.discriminator;
      for (const [tag, id] of Object.entries(mapping)) {
        const name = this.nameOf(id);
        if (!name) continue;
        const byProperty = this.stamps.get(name) ?? new Map<string, string[]>();
        const tags = byProperty.get(property) ?? [];
        if (!tags.includes(tag)) tags.push(tag);
        byProperty.set(property, tags);
        this.stamps.set(name, byProperty);
      }
    }
  }

  freeze<T extends Schema>(schema: T): T {
    return deepFreeze(schema);
  }

  /** The name v1 gave a decl's object node: the component name, or an inline object's title. */
  nameOf(id: TypeId): string | undefined {
    const decl = this.graph.types.get(id);
    if (!decl) return id.startsWith("c:") ? id.slice(2) : undefined;
    if (decl.origin === "component") return decl.hint.authored;
    return decl.doc?.title;
  }

  schemaOf(use: Use | undefined): Schema {
    if (!use) return { kind: "any" };
    if (!("id" in use)) return deepFreeze(scalarNode(use.scalar, use.nullable, use));
    const decl = this.graph.types.get(use.id);
    if (!decl) return { kind: "ref", name: use.id.startsWith("c:") ? use.id.slice(2) : use.id };
    if (this.byReference && decl.origin === "component" && decl.hint.authored !== undefined) return this.refTo(decl, use.nullable);
    // v1 built every use its own node and cut a component it had already expanded once in the same root (a
    // parameter, a body, a response, a table entry), siblings included, to `{ kind: "ref", name }`. The view
    // does the same: emitters key caches on node identity (the Go model names an inline shape once per node
    // and reads a named node that is not the table's entry as a use of it), and a shape shared by many uses
    // must not grow without bound when it is written out (ir.json, the lock's source hashes, the release
    // hash): a document that doubles a shared schema at each of 22 levels stays linear, as it was in v1.
    // Unlike v1, a cut use keeps its nullability (sibling-ref-now-ref): v1 dropped it.
    if (this.depth === 0) this.seen = new Set();
    const component = decl.origin === "component";
    if (component && this.seen.has(use.id)) return { kind: "ref", name: this.nameOf(use.id) ?? use.id, ...(use.nullable ? { nullable: true } : {}) };
    if (!component && this.building.has(use.id)) return { kind: "ref", name: this.nameOf(use.id) ?? use.id };
    if (component) this.seen.add(use.id);
    const node = this.fresh(decl);
    if (!use.nullable || node.kind === "any" || node.kind === "ref" || node.nullable) return node;
    return deepFreeze({ ...node, nullable: true } as Schema);
  }

  /**
   * A decl's node built for one use, as v1 built one per use. Components are cut by `seen`; `building`
   * guards the inline shapes under the component being expanded (a document that refers to a shape inside
   * itself), so it starts empty at each component.
   */
  private fresh(decl: TypeDecl): Schema {
    const outer = this.building;
    if (decl.origin === "component") this.building = new Set();
    this.building.add(decl.id);
    this.depth += 1;
    const node = this.build(decl);
    this.depth -= 1;
    this.building.delete(decl.id);
    this.building = outer;
    return deepFreeze(node);
  }

  /** By-reference mode: a use of a component. The ref is nullable when the use or the component is. */
  private refTo(decl: TypeDecl, nullable: boolean): Schema {
    const name = decl.hint.authored!;
    const flagged = nullable || decl.nullable;
    const key = `${flagged ? "?" : ""}${name}`;
    const cached = this.refs.get(key);
    if (cached) return cached;
    const ref = deepFreeze<Schema>(flagged ? { kind: "ref", name, nullable: true } : { kind: "ref", name });
    this.refs.set(key, ref);
    return ref;
  }

  /** A component's own node, `api.schemas[name]`: a root of its own, as v1 parsed each table entry. */
  node(id: TypeId): Schema {
    const cached = this.memo.get(id);
    if (cached) return cached;
    const decl = this.graph.types.get(id)!;
    const outer = { seen: this.seen, depth: this.depth };
    this.seen = new Set();
    this.depth = 1;
    const node = this.build(decl);
    this.seen = outer.seen;
    this.depth = outer.depth;
    deepFreeze(node);
    this.memo.set(id, node);
    return node;
  }

  private build(decl: TypeDecl): Schema {
    const shape = decl.shape;
    const nullable = decl.nullable;
    const name = this.nameOf(decl.id);
    switch (shape.kind) {
      case "object": {
        const properties: Record<string, Schema> = {};
        const descriptions: Record<string, string> = {};
        for (const field of shape.fields) {
          properties[field.wire] = this.schemaOf(field.type);
          const prose = field.doc?.description;
          if (prose) descriptions[field.wire] = prose;
        }
        // v1's keys, undefined ones included (`name`, `discriminator`): a reader may test for a key, and ir.json and
        // lock hashes read key order. v1 named a merged allOf object after the merge, so there the name is the last key.
        const merged = this.mergedAllOf(decl);
        const object: ObjectSchema = {
          kind: "object",
          ...(merged ? {} : { name }),
          properties,
          ...(Object.keys(descriptions).length ? { descriptions } : {}),
          // v1 kept a required name with no property only where extra keys are allowed: on a closed object it cannot be met.
          required: this.writtenOrder(decl, [
            ...shape.fields.filter((field) => field.required).map((field) => field.wire),
            ...(shape.extra !== "closed" ? shape.requiredUndeclared ?? [] : []),
          ]),
          additional: shape.extra !== "closed",
          nullable,
          discriminator: shape.discriminator ? this.legacyDiscriminator(shape.discriminator) : undefined,
          ...(merged && name ? { name } : {}),
        };
        return name ? this.stamped(object, name) : object;
      }
      case "map": {
        const object: ObjectSchema = { kind: "object", name, properties: {}, required: [], additional: true, nullable, discriminator: undefined };
        return name ? this.stamped(object, name) : object;
      }
      case "array":
        return { kind: "array", items: this.schemaOf(shape.items), nullable };
      case "tuple": {
        // The IR has no tuple: an array of every positional type (and the rest), each distinct type once.
        const members = [...shape.prefix, ...(shape.rest ? [shape.rest] : [])].map((use) => this.schemaOf(use));
        const distinct = new Map(members.map((member) => [JSON.stringify(member), member] as const));
        const items = [...distinct.values()];
        return { kind: "array", items: items.length === 1 ? items[0]! : { kind: "union", variants: items, nullable: false }, nullable };
      }
      case "enum":
        if (shape.base === "string") return { kind: "string", enum: shape.open ? undefined : shape.values.map(String), format: shape.format, nullable };
        return shape.base === "integer" ? { kind: "integer", nullable } : { kind: "number", format: shape.format, nullable };
      case "union": {
        const discriminator = shape.discriminator ? this.legacyDiscriminator(shape.discriminator) : undefined;
        return { kind: "union", variants: shape.variants.map((variant) => this.schemaOf(variant)), nullable, discriminator };
      }
      case "scalar":
        return scalarNode(shape.scalar, nullable);
      case "alias": {
        // A component that is only a ref to another: v1 read the target and named the object after this component.
        // By reference, the component still holds the target's shape, so `api.schemas[name]` stands on its own.
        const target = this.byReference && "id" in shape.target && this.graph.types.has(shape.target.id) && !this.building.has(shape.target.id)
          ? this.node(shape.target.id)
          : this.schemaOf(shape.target);
        const node = nullable && target.kind !== "any" && target.kind !== "ref" && !target.nullable ? ({ ...target, nullable: true } as Schema) : target;
        if (node.kind !== "object" || !name) return node;
        return this.stamped({ ...node, name }, name);
      }
    }
  }

  /**
   * Required names in the order the document writes them, as v1 kept them: the object's own `required`
   * list, or for merged allOf members each member's list in member order. A name the document does not
   * list that way (the graph merged it from elsewhere) follows in field order. Without the document the
   * graph's field order stands: the graph holds required as a fact of each field, not as a list.
   */
  private writtenOrder(decl: TypeDecl, names: readonly string[]): string[] {
    if (!this.doc || names.length < 2) return [...names];
    const written: string[] = [];
    const visit = (raw: unknown, depth: number): void => {
      let node = raw;
      for (let hop = 0; hop < 16 && isRecord(node) && typeof node.$ref === "string" && node.$ref.startsWith("#"); hop += 1) node = this.doc!.get(node.$ref as JsonPointer);
      if (!isRecord(node) || depth > 16) return;
      if (Array.isArray(node.allOf)) for (const member of node.allOf) visit(member, depth + 1);
      if (Array.isArray(node.required)) for (const name of node.required) if (typeof name === "string") written.push(name);
    };
    visit(this.doc.get(decl.pointer), 0);
    const wanted = new Set(names);
    return [...new Set([...written.filter((name) => wanted.has(name)), ...names])];
  }

  /** The document writes this object as allOf members that v1 merged (more than one member). */
  private mergedAllOf(decl: TypeDecl): boolean {
    const raw = this.doc?.get(decl.pointer);
    return isRecord(raw) && Array.isArray(raw.allOf) && raw.allOf.length > 1;
  }

  /** A discriminator with each target named as v1 named it. */
  private legacyDiscriminator(discriminator: TagMapping): Discriminator {
    return { property: discriminator.property, mapping: Object.fromEntries(Object.entries(discriminator.mapping).map(([tag, id]) => [tag, this.nameOf(id) ?? id])) };
  }

  /** The discriminator tags a named object answers to, written onto its tag property and made required. */
  private stamped(object: ObjectSchema, name: string): ObjectSchema {
    const byProperty = this.stamps.get(name);
    if (!byProperty) return object;
    const properties = { ...object.properties };
    const required = [...object.required];
    for (const [property, tags] of byProperty) {
      const existing = properties[property];
      const declared = existing?.kind === "string" ? existing.enum ?? [] : [];
      properties[property] = { kind: "string", enum: [...new Set([...declared, ...tags])], nullable: false };
      if (!required.includes(property)) required.push(property);
    }
    return { ...object, properties, required };
  }
}

/**
 * The discriminated unions v1 stamped from: those it walked in the component table, the request
 * bodies and the success bodies, through the edges a legacy node renders (map values and typed
 * extra keys are not rendered, so a union under additionalProperties stamped nothing).
 */
function renderedUnions(graph: ApiGraph): TypeDecl[] {
  const seen = new Set<TypeId>();
  const out: TypeDecl[] = [];
  const stack: TypeId[] = [];
  const push = (use: Use | undefined): void => {
    if (use && "id" in use && !seen.has(use.id)) {
      seen.add(use.id);
      stack.push(use.id);
    }
  };
  for (const decl of graph.types.values()) if (decl.origin === "component") push({ id: decl.id, nullable: false, origin: decl.pointer });
  for (const node of graph.operations.values()) {
    push(sentMedia(node.body)?.type);
    push(successUse(graph.responses.byId, graph.source.dialect, node.success));
  }
  while (stack.length) {
    const decl = graph.types.get(stack.pop()!);
    if (!decl) continue;
    const shape = decl.shape;
    if (shape.kind === "union") {
      out.push(decl);
      shape.variants.forEach(push);
    } else if (shape.kind === "object") {
      for (const field of shape.fields) push(field.type);
    } else if (shape.kind === "array") {
      push(shape.items);
    } else if (shape.kind === "tuple") {
      shape.prefix.forEach(push);
      push(shape.rest);
    } else if (shape.kind === "alias") {
      push(shape.target);
    }
  }
  // Graph order, so tags merge in a stable order.
  const order = new Map([...graph.types.keys()].map((id, index) => [id, index]));
  return out.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
}

/** A scalar as v1 typed it, with v1's keys (a string's `enum` and `format`, a number's `format`, undefined ones included). An unresolved `$ref` stays `{ kind: "ref", name }`, as v1 printed it. */
function scalarNode(scalar: Scalar, nullable: boolean, use?: ScalarUse): Schema {
  switch (scalar.kind) {
    case "string":
      return { kind: "string", enum: undefined, format: scalar.format, nullable };
    case "binary":
      return { kind: "string", enum: undefined, format: "binary", nullable };
    case "integer":
      return { kind: "integer", nullable };
    case "number":
      return { kind: "number", format: scalar.format, nullable };
    case "boolean":
      return { kind: "boolean", nullable };
    case "literal":
      if (typeof scalar.value === "string") return { kind: "string", enum: [scalar.value], format: undefined, nullable };
      if (typeof scalar.value === "boolean") return { kind: "boolean", nullable };
      return Number.isInteger(scalar.value) ? { kind: "integer", nullable } : { kind: "number", nullable };
    case "unknown":
      if (scalar.reason?.startsWith(UNRESOLVED_REF)) {
        const ref = scalar.reason.slice(UNRESOLVED_REF.length + 1);
        return { kind: "ref", name: ref.split("/").at(-1) ?? ref, ...(nullable || use?.nullable ? { nullable: true } : {}) };
      }
      return { kind: "any" };
    default:
      return { kind: "any" };
  }
}


/* ------------------------------------------------------------------------
 * Constraint and example projections
 * --------------------------------------------------------------------- */

/** The media types v1's side readers took a request body schema and example from. */
function sideReaderMedia(mediaType: string): boolean {
  const base = (mediaType.split(";")[0] ?? "").trim().toLowerCase();
  return base === "application/json" || base.endsWith("+json") || base === "application/x-www-form-urlencoded" || base === "multipart/form-data";
}

/** The path as the spec writes it (the side readers' route key), read back from the operation's pointer. */
function writtenPathOf(doc: SourceDocument, node: OperationNode): string {
  const tokens = pointerTokens(node.pointer);
  if (tokens?.[0] === "paths" && tokens.length === 3) return tokens[1]!;
  // A path item that is a $ref: the entry under paths that points at it.
  const item = pointerParent(node.pointer);
  const paths = isRecord(doc.root.paths) ? doc.root.paths : {};
  for (const [path, raw] of Object.entries(paths)) if (isRecord(raw) && raw.$ref === item) return path;
  return node.route.path;
}

/** "GET /v1/orders?beta=true": the key the side readers used. */
function sideRouteKey(doc: SourceDocument, node: OperationNode): string {
  return `${node.route.method.toUpperCase()} ${writtenPathOf(doc, node)}`;
}

/**
 * The raw request body node the side readers read: the first JSON, form or
 * multipart media of the request body, or the Swagger 2 `in: body` parameter.
 */
function rawBodyOf(doc: SourceDocument, node: OperationNode): { media: JsonObject } | { param: JsonObject } | undefined {
  for (const media of node.body?.media ?? []) {
    const raw = doc.get(media.pointer);
    if (!isRecord(raw)) continue;
    if (raw.in === "body") return { param: raw };
    if (sideReaderMedia(media.mediaType)) return { media: raw };
  }
  return undefined;
}

/** A raw parameter by `in:name`, its schema or (Swagger 2) the parameter itself. A body parameter is not a parameter here. */
function addRawParam(doc: SourceDocument, pointer: JsonPointer, out: Map<string, unknown>): void {
  const raw = doc.get(pointer);
  if (!isRecord(raw) || typeof raw.name !== "string" || typeof raw.in !== "string" || raw.in === "body") return;
  out.set(`${raw.in}:${raw.name}`, isRecord(raw.schema) ? raw.schema : raw);
}

function rawParamsOf(graph: ApiGraph, doc: SourceDocument, node: OperationNode): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const param of node.params) addRawParam(doc, param.pointer, out);
  // Swagger 2 form fields are the body object's fields; each points at its formData parameter.
  for (const media of node.body?.media ?? []) {
    if (!media.type || !("id" in media.type) || !/\/parameters$/.test(media.pointer)) continue;
    const decl = graph.types.get(media.type.id);
    if (decl?.shape.kind === "object") for (const field of decl.shape.fields) addRawParam(doc, field.pointer, out);
  }
  return out;
}

/**
 * The raw request schemas per route that src/graph/values.ts checks a
 * documented call against (v1: specConstraintsFromDoc). Routes are the graph's
 * operations, so a refused operation has none; parameters are the graph's,
 * so a transport header (Content-Type, Accept, Authorization) is not one.
 */
export function legacyConstraints(graph: ApiGraph, doc: SourceDocument): SpecConstraints | undefined {
  if (!isRecord(doc.root.paths)) return undefined;
  const routes = new Map<string, RouteConstraints>();
  for (const node of graph.operations.values()) {
    const raw = rawBodyOf(doc, node);
    const body = raw ? ("param" in raw ? raw.param.schema : raw.media.schema) : undefined;
    routes.set(sideRouteKey(doc, node), { ...(body !== undefined ? { body } : {}), params: rawParamsOf(graph, doc, node) });
  }
  return { doc: doc.root, routes };
}

/** A local $ref followed (v1's resolveLocal): the target, or the node itself when it is not a local ref. */
function followedRaw(doc: SourceDocument, raw: unknown): unknown {
  return followLocalRef(doc, raw, "#" as JsonPointer).value;
}

/** The first authored example of a schema or media node: `example`, then a named example's value, then `examples[0]`. */
function firstAuthoredExample(doc: SourceDocument, raw: JsonObject): unknown {
  if (raw.example !== undefined) return raw.example;
  if (isRecord(raw.examples)) {
    for (const entry of Object.values(raw.examples)) {
      const resolved = followedRaw(doc, entry);
      if (isRecord(resolved) && resolved.value !== undefined) return resolved.value;
    }
  }
  if (Array.isArray(raw.examples) && raw.examples.length) return raw.examples[0];
  return undefined;
}

/** Property examples and defaults of one component, its allOf members included (the first declaration of a key wins), and its object example. */
function componentHints(
  doc: SourceDocument,
  name: string,
  schema: unknown,
  properties: Map<string, Map<string, PropertyHint>>,
  objects: Map<string, unknown>,
): void {
  const resolved = followedRaw(doc, schema);
  if (!isRecord(resolved)) return;
  const objectExample = firstAuthoredExample(doc, resolved);
  if (isRecord(objectExample)) objects.set(name, objectExample);
  const parts = [resolved, ...(Array.isArray(resolved.allOf) ? resolved.allOf.map((part) => followedRaw(doc, part)) : [])];
  for (const part of parts) {
    if (!isRecord(part) || !isRecord(part.properties)) continue;
    for (const [key, property] of Object.entries(part.properties)) {
      const prop = followedRaw(doc, property);
      if (!isRecord(prop)) continue;
      const items = isRecord(prop.items) ? followedRaw(doc, prop.items) : undefined;
      const itemExample = isRecord(items) ? firstAuthoredExample(doc, items) : undefined;
      const example = firstAuthoredExample(doc, prop) ?? (itemExample !== undefined ? [itemExample] : undefined);
      const hint: PropertyHint = {
        ...(example !== undefined ? { example } : {}),
        ...(prop.default !== undefined ? { default: prop.default } : {}),
      };
      if (hint.example === undefined && hint.default === undefined) continue;
      let bucket = properties.get(name);
      if (!bucket) {
        bucket = new Map();
        properties.set(name, bucket);
      }
      if (!bucket.has(key)) bucket.set(key, hint);
    }
  }
}

/** A whole request-body example: the media's own, else its schema's (Swagger 2: the body parameter's schema, else the parameter's). */
function bodyExampleOf(doc: SourceDocument, node: OperationNode): unknown {
  const raw = rawBodyOf(doc, node);
  if (!raw) return undefined;
  if ("param" in raw) {
    const schema = isRecord(raw.param.schema) ? followedRaw(doc, raw.param.schema) : undefined;
    return (isRecord(schema) ? firstAuthoredExample(doc, schema) : undefined) ?? firstAuthoredExample(doc, raw.param);
  }
  const own = firstAuthoredExample(doc, raw.media);
  if (own !== undefined) return own;
  const schema = isRecord(raw.media.schema) ? followedRaw(doc, raw.media.schema) : undefined;
  return isRecord(schema) ? firstAuthoredExample(doc, schema) : undefined;
}

/**
 * Spec-authored example material the legacy IR does not carry (v1:
 * exampleHintsFromDoc): property examples and defaults per component, object
 * examples, request-body examples per route, and the constraints.
 */
export function legacyExampleHints(graph: ApiGraph, doc: SourceDocument): ExampleHints | undefined {
  const properties = new Map<string, Map<string, PropertyHint>>();
  const objects = new Map<string, unknown>();
  const bodies = new Map<string, unknown>();
  for (const decl of graph.types.values()) {
    if (decl.origin !== "component" || decl.hint.authored === undefined) continue;
    componentHints(doc, decl.hint.authored, doc.get(decl.pointer), properties, objects);
  }
  for (const node of graph.operations.values()) {
    const example = bodyExampleOf(doc, node);
    if (example !== undefined) bodies.set(sideRouteKey(doc, node), example);
  }
  const constraints = legacyConstraints(graph, doc);
  return { bodies, properties, objects, ...(constraints ? { constraints } : {}) };
}

/**
 * The example hints a legacy emitter reads for a view (design-pr3 G4.6, replacing the side reader
 * exampleHintsFromText): legacyExampleHints of the view's origin. Hints are read only when the kit stores
 * the spec (`specText` given), as before. A view with no loaded document behind it (a hand-built IR, one
 * read from ir.json) has its spec text loaded and lowered once here; GraphQL SDL and text that does not
 * load give none.
 */
export function viewExampleHints(api: ApiIR, specText: string | undefined): ExampleHints | undefined {
  if (specText === undefined) return undefined;
  const origin = legacyOrigin(api);
  if (origin?.doc) return legacyExampleHints(origin.graph, origin.doc);
  if (origin?.graph.source.dialect === "graphql" || api.source?.openapi === "graphql") return undefined;
  try {
    // Not a path: the text is the input, and no sibling file is bundled (the side reader bundled none).
    const doc = loadApi("<kit spec text>", { text: specText });
    return doc.dialect === "graphql" ? undefined : legacyExampleHints(graphOfDocument(doc), doc);
  } catch {
    return undefined;
  }
}

/* ------------------------------------------------------------------------
 * resolveForCompare
 * --------------------------------------------------------------------- */

/**
 * Ref-normal form for comparing two IRs: every named object becomes
 * `{ kind: "ref", name }` (keeping a nullable flag) and its definition goes to
 * `named`, once per distinct definition (a second, different definition under
 * one name is "<name>@2"). Required lists are sorted: they are sets. Keys
 * whose value is undefined are dropped. A cycle in either IR is always cut by a
 * ref node, so the walk ends.
 */
export function resolveForCompare(api: ApiIR): { api: ApiIR; named: Record<string, Schema>; inlined: number; collapsed: number } {
  const named: Record<string, Schema> = {};
  const definitions = new Map<string, string[]>();
  const memo = new WeakMap<object, Schema>();
  // A ref to a component that is not an object is the component's shape: v1 printed one wherever it had
  // already expanded the component once in the same tree, the graph wherever it cut a cycle. Both are
  // inlined here unless the component is being inlined already (a real cycle), and counted.
  const expanding: string[] = [];
  let inlined = 0;
  let collapsed = 0;
  const inlineComponent = (schema: Extract<Schema, { kind: "ref" }>): Schema | undefined => {
    const target = api.schemas[schema.name];
    if (!target || target.kind === "object" || target.kind === "ref" || expanding.includes(schema.name)) return undefined;
    expanding.push(schema.name);
    try {
      const shape = norm(target);
      inlined += 1;
      return schema.nullable && shape.kind !== "any" && shape.kind !== "ref" && !shape.nullable ? { ...shape, nullable: true } as Schema : shape;
    } finally {
      expanding.pop();
    }
  };
  const norm = (schema: Schema): Schema => {
    if (schema.kind === "ref") return normalForm(schema);
    const cached = memo.get(schema);
    if (cached) return cached;
    const out = normalForm(schema);
    memo.set(schema, out);
    return out;
  };
  const normalForm = (schema: Schema): Schema => {
    switch (schema.kind) {
      case "object": {
        const definition: Schema = clean({
          kind: "object" as const,
          properties: Object.fromEntries(Object.entries(schema.properties).map(([key, value]) => [key, norm(value)])),
          descriptions: schema.descriptions && Object.keys(schema.descriptions).length ? schema.descriptions : undefined,
          required: [...new Set(schema.required)].sort(),
          additional: schema.additional,
          nullable: schema.name ? false : schema.nullable,
          discriminator: schema.discriminator,
        });
        if (!schema.name) return definition;
        const text = JSON.stringify(definition);
        const seen = definitions.get(schema.name) ?? [];
        let index = seen.indexOf(text);
        if (index < 0) {
          index = seen.length;
          seen.push(text);
          definitions.set(schema.name, seen);
          named[index === 0 ? schema.name : `${schema.name}@${index + 1}`] = definition;
        }
        return clean({ kind: "ref", name: index === 0 ? schema.name : `${schema.name}@${index + 1}`, nullable: schema.nullable || undefined });
      }
      case "array":
        return { kind: "array", items: norm(schema.items), nullable: schema.nullable };
      case "union": {
        // A union with an `any` arm reads as its other arms: v1 wrote union[X, any] for every allOf whose other
        // members only annotate or constrain X. Collapsed on both sides, and counted.
        const variants = schema.variants.map(norm);
        const typed = schema.discriminator ? variants : variants.filter((variant) => variant.kind !== "any");
        if (typed.length !== variants.length && typed.length > 0) {
          collapsed += 1;
          if (typed.length === 1) {
            const only = typed[0]!;
            return schema.nullable && only.kind !== "any" && only.kind !== "ref" && !only.nullable ? ({ ...only, nullable: true } as Schema) : only;
          }
          return clean({ kind: "union", variants: typed, nullable: schema.nullable });
        }
        return clean({ kind: "union", variants, nullable: schema.nullable, discriminator: schema.discriminator });
      }
      case "ref":
        return inlineComponent(schema) ?? clean({ kind: "ref", name: schema.name, nullable: schema.nullable || undefined });
      default:
        return clean({ ...schema });
    }
  };
  const params = (list: Param[]): Param[] => list.map((param) => clean({ ...param, schema: norm(param.schema) }) );
  // The component table first, so a name's first definition is the component's own.
  const schemas = Object.fromEntries(Object.entries(api.schemas).map(([key, value]) => [key, norm(value)]));
  const resources = api.resources.map((resource) => ({
    ...resource,
    operations: resource.operations.map((op) => clean({
      ...op,
      pathParams: params(op.pathParams),
      queryParams: params(op.queryParams),
      headerParams: params(op.headerParams),
      cookieParams: params(op.cookieParams),
      body: op.body ? norm(op.body) : undefined,
      success: norm(op.success),
      errorBodies: op.errorBodies ? Object.fromEntries(Object.entries(op.errorBodies).map(([key, value]) => [key, norm(value)])) : undefined,
      streamEvent: op.streamEvent ? norm(op.streamEvent) : undefined,
    })),
  }));
  const webhooks = api.webhooks ? { ...api.webhooks, events: api.webhooks.events.map((event) => clean({ ...event, body: norm(event.body) })) } : undefined;
  const out = clean({ ...api, resources, schemas, webhooks });
  const sorted = Object.fromEntries(Object.keys(named).sort().map((key) => [key, named[key]!]));
  return { api: out, named: sorted, inlined, collapsed };
}

/** A shallow copy without keys whose value is undefined. */
function clean<T extends object>(value: T): T {
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) if (item !== undefined) out[key] = item;
  return out as T;
}
