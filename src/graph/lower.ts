import { bodyEncodingForContentType, HTTP_METHODS, type BodyEncoding, type HttpMethod, type OperationKind, type WebhookSignature } from "../ir.js";
import type { OperationKey } from "../match/key.js";
import { PATH_ITEM_METHODS, TRANSPORT_HEADER_NAMES } from "../source/keywords.js";
import { groupingTags, groupResources, kindFromPath, pathForNaming } from "../shape.js";
import type { NodeCursor } from "../source/cursor.js";
import { cursorAt } from "../source/cursor.js";
import type { Dialect, SourceDocument } from "../source/document.js";
import { loadApi, type LoadOptions } from "../source/load.js";
import { asString, isRecord, type JsonObject, type JsonValue } from "../source/json.js";
import { decodePointerPart, pointerChild, pointerGet, pointerOf, type JsonPointer } from "../source/pointers.js";
import { surfaceOperationKeys } from "../surface/manifest.js";
import type { Diagnostic, DiagnosticSeverity } from "./diagnostics.js";
import { graphqlGraphOf } from "./from-legacy.js";
import { readOperationHints, type HintReading } from "./hints.js";
import { indexGraph } from "./index.js";
import { graphReader, resolveUse, sentMedia, unknownUse } from "./resolve.js";
import { lowerComponentResponses, lowerMedia, lowerResponses, mediaChoices, mediaKindOf, successMedia, type ResponseContext } from "./responses.js";
import { breadcrumbName, createTypeTable, DiagnosticSink, type LoweringTypeTable } from "./schema.js";
import { lowerAuth, operationAuth, operationsDeclareSecurity } from "./semantics/auth.js";
import { errorTypesOf } from "./semantics/errors.js";
import { lowerEvents } from "./semantics/events.js";
import { paginationFor, type PaginationIndex } from "./semantics/pagination.js";
import { retryFacts } from "./semantics/retry.js";
import { streamFor } from "./semantics/streams.js";
import {
  GRAPH_FORMAT,
  type ApiGraph,
  type AuthModel,
  type GraphIndex,
  type Doc,
  type ErrorTypeDecl,
  type ErrorTypeId,
  type Fact,
  type Field,
  type MediaBody,
  type MediaKind,
  type OperationAuth,
  type OperationNode,
  type ParamDecl,
  type ParamLocation,
  type ParamStyle,
  type ResponseDecl,
  type ResponseId,
  type RetryFacts,
  type ServerDecl,
  type TypeDecl,
  type TypeId,
  type TypeSite,
  type Use,
} from "./types.js";

/*
 * lowerApi: an OpenAPI or Swagger 2 document into the graph (design-pr3 3.3,
 * 4.2, 4.3). It refuses an operation exactly where v1 (src/parse.ts) refuses
 * one, with v1's construct and message, and nothing else drops an operation.
 * Every node it reads goes back to the keyword registry when it is done with
 * it, so a keyword is consumed or diagnosed.
 *
 * Operation ids are synthesized as v1 synthesized them ("<resource>_<kind>_<n>"
 * over the operations that reached grouping), and the resource grouping is the
 * one function in src/shape.ts. Inline shapes are owned by the operation
 * written as "<METHOD> <path as written>": that token is unique in a document
 * and does not move when operations are added, refused or disambiguated.
 */

export interface LowerOptions {
  webhookSignature?: WebhookSignature;
  /** GraphQL only: the API name when the SDL has none. */
  graphqlName?: string;
  /** Default true. False skips owner hints entirely. */
  readOwnerHints?: boolean;
  /**
   * Tests: a keyword the registry says the graph carries, left unconsumed by
   * the lowerer, throws instead of writing `lockstep.keywordNotConsumed`.
   * Replaces the LOCKSTEP_STRICT_KEYWORDS switch: nothing in src/graph reads the environment.
   */
  strictKeywords?: boolean;
}


/** One operation that reached grouping, before ids, keys and the unaddressable check. */
interface Pending {
  readonly path: string;
  readonly wirePath: string;
  readonly method: HttpMethod;
  readonly owner: string;
  readonly pointer: JsonPointer;
  /** v1's pointer for rows about this operation: "#/paths/<path>/<method>" even when the path item was a $ref. */
  readonly rowPointer: JsonPointer;
  readonly op: JsonObject;
  readonly kindFromPath: OperationKind;
  readonly params: ParamDecl[];
  readonly body?: OperationNode["body"];
  readonly literalQuery: Record<string, string>;
  readonly responses: ReturnType<typeof lowerResponses>;
  readonly doc?: Doc;
  readonly deprecated?: { pointer: JsonPointer };
  readonly auth: OperationAuth;
  readonly retry: RetryFacts;
  readonly hints: HintReading;
  /** auth.unusable and auth.scopes rows; written with the operation key once keys are final. */
  readonly authRows: readonly Diagnostic[];
}

/** The lowering of one document. */
class Lowering {
  readonly sink: DiagnosticSink;
  readonly table: LoweringTypeTable;
  readonly context: ResponseContext;
  readonly componentParams = new Map<string, LoweredParam | undefined>();
  readonly pending: Pending[] = [];
  declaredOperations = 0;
  /** The declared schemes and the API default, read once before any operation. */
  readonly auth: AuthModel;
  /** Whether any operation writes its own `security`: an operation that writes none is then public. */
  readonly declaresSecurity: boolean;

  constructor(readonly doc: SourceDocument, readonly options: LowerOptions) {
    this.sink = new DiagnosticSink(doc.dialect, { strictKeywords: options.strictKeywords });
    this.table = createTypeTable(doc, { sink: this.sink, readOwnerHints: options.readOwnerHints });
    this.context = { table: this.table, registry: { byId: new Map() } };
    const authRows: Diagnostic[] = [];
    this.auth = lowerAuth(doc, authRows);
    for (const row of authRows) this.row(row);
    this.declaresSecurity = operationsDeclareSecurity(doc);
  }

  /** A row a semantics reader built in full (auth, owner hints). */
  row(row: Diagnostic, operation?: OperationKey): void {
    this.sink.note(row.code, row.severity, row.message, row.pointer, {
      ...(operation ?? row.operation ? { operation: operation ?? row.operation } : {}),
      ...(row.path ? { path: row.path } : {}),
      ...(row.method ? { method: row.method } : {}),
    });
  }

  /** v1's `drop`: an operation-severity row. */
  drop(code: string, message: string, path: string, method?: string, pointer?: JsonPointer): void {
    this.sink.note(code, "operation", message, pointer ?? (method ? pointerOf("paths", path, method) : pointerOf("paths", path)), { path, ...(method ? { method } : {}) });
  }

  /** v1's `warn`: a degraded row the lowerer writes itself. */
  warn(code: string, message: string, path: string, method?: string, pointer?: JsonPointer, severity: DiagnosticSeverity = "degraded"): void {
    this.sink.note(code, severity, message, pointer ?? (method ? pointerOf("paths", path, method) : pointerOf("paths", path)), { path, ...(method ? { method } : {}) });
  }
}

/**
 * loadApi, the graph and indexGraph: the call every command makes (design-pr3 3.3). OpenAPI and
 * Swagger 2 are lowered; GraphQL SDL enters through graphFromLegacyIr(parseGraphql(...)) (cut C3).
 */
export function openApi(input: string, options: LoadOptions & LowerOptions = {}): { doc: SourceDocument; graph: ApiGraph; index: GraphIndex } {
  const doc = loadApi(input, options);
  const graph = graphOfDocument(doc, options);
  return { doc, graph, index: indexGraph(graph) };
}

/** The graph of a loaded document of any dialect: lowerApi for OpenAPI and Swagger 2, graphqlGraphOf for GraphQL. */
export function graphOfDocument(doc: SourceDocument, options: LowerOptions = {}): ApiGraph {
  return doc.dialect === "graphql" ? graphqlGraphOf(doc, options) : lowerApi(doc, options);
}

export function lowerApi(doc: SourceDocument, options: LowerOptions = {}): ApiGraph {
  if (doc.dialect === "graphql") throw new Error(`${doc.input}: lowerApi reads OpenAPI and Swagger 2; GraphQL enters the graph through graphFromLegacyIr`);
  const lowering = new Lowering(doc, options);
  const { table, sink } = lowering;
  const root = cursorAt(doc, "#", "root");
  const rootRaw = doc.root;
  root.take("openapi");
  root.take("swagger");

  const info = lowerInfo(lowering, root);
  const servers = lowerServers(lowering, root);
  const baseUrl = documentBaseUrl(rootRaw);
  for (const key of ["host", "basePath", "schemes", "consumes", "produces", "definitions", "parameters", "responses"]) root.take(key);

  table.declareComponents();
  table.lowerComponents();
  const components = root.child("components", "components");
  if (components) {
    for (const key of ["schemas", "responses", "parameters", "requestBodies", "headers", "examples", "pathItems", "mediaTypes"]) components.take(key);
  }
  lowerComponentResponses(doc, lowering.context);
  // Read by the auth model (built with the lowering) and the event catalog (below).
  for (const key of ["security", "securityDefinitions", "webhooks"]) root.take(key);
  components?.take("securitySchemes");
  components?.take("callbacks");
  if (components) sink.rest(components);

  const paths = isRecord(rootRaw.paths) ? rootRaw.paths : {};
  root.take("paths");
  for (const [path, rawItem] of Object.entries(paths)) lowerPathItem(lowering, path, rawItem);
  const events = lowerEvents(doc, table, options.webhookSignature);
  sink.rest(root);

  const lowered = finishOperations(lowering);
  const types = table.finish();
  const { operations, errorTypes } = withErrorTypes(lowered, lowering.context.registry.byId, types);
  return {
    format: GRAPH_FORMAT,
    api: {
      title: info.title,
      version: info.version,
      ...(info.description ? { description: info.description } : {}),
      servers,
      baseUrl,
    },
    source: {
      digest: doc.digest,
      dialect: doc.dialect,
      specVersion: asString(rootRaw.openapi, asString(rootRaw.swagger, "unknown")),
      inputBytes: doc.inputBytes,
      paths: Object.keys(paths).length,
      declaredOperations: lowering.declaredOperations,
      files: doc.files,
    },
    types,
    operations,
    responses: { byId: lowering.context.registry.byId },
    errorTypes,
    auth: lowering.auth,
    events,
    diagnostics: table.diagnostics,
  };
}

/* ------------------------------------------------------------------------
 * Document-level parts
 * --------------------------------------------------------------------- */

function lowerInfo(lowering: Lowering, root: NodeCursor): { title: string; version: string; description?: string } {
  const cursor = root.child("info", "info");
  const raw = isRecord(lowering.doc.root.info) ? lowering.doc.root.info : {};
  if (!cursor) return { title: asString(raw.title, "API"), version: asString(raw.version, "0.0.0") };
  const title = asString(cursor.take("title"), "API");
  const version = asString(cursor.take("version"), "0.0.0");
  const description = asString(cursor.take("description")) || undefined;
  lowering.sink.rest(cursor);
  return { title, version, ...(description ? { description } : {}) };
}

function lowerServers(lowering: Lowering, root: NodeCursor): ServerDecl[] {
  const raw = lowering.doc.root.servers;
  root.take("servers");
  if (!Array.isArray(raw)) return [];
  const out: ServerDecl[] = [];
  raw.forEach((_entry, index) => {
    const cursor = root.child("servers", "server", index);
    if (!cursor) return;
    const url = asString(cursor.take("url"));
    const description = asString(cursor.take("description")) || undefined;
    const variablesRaw = cursor.take<unknown>("variables");
    const variables: Record<string, { default: string; enum?: readonly string[] }> = {};
    if (isRecord(variablesRaw)) {
      for (const [name, variable] of Object.entries(variablesRaw)) {
        if (!isRecord(variable)) continue;
        const values = Array.isArray(variable.enum) ? variable.enum.filter((value): value is string => typeof value === "string") : undefined;
        variables[name] = { default: asString(variable.default), ...(values?.length ? { enum: values } : {}) };
      }
    }
    lowering.sink.rest(cursor);
    out.push({ url, ...(description ? { description } : {}), ...(Object.keys(variables).length ? { variables } : {}), pointer: cursor.pointer });
  });
  return out;
}

/** The base URL generated clients default to: the first server with its variables at their defaults, or Swagger 2 host. */
export function documentBaseUrl(root: JsonObject): string {
  const servers = Array.isArray(root.servers) ? root.servers : [];
  const first = isRecord(servers[0]) ? serverUrlOf(servers[0]) : "";
  if (first) return first;
  if (typeof root.host === "string" && root.host) {
    const scheme = Array.isArray(root.schemes) && typeof root.schemes[0] === "string" ? root.schemes[0] : "https";
    const basePath = typeof root.basePath === "string" ? root.basePath : "";
    return `${scheme}://${root.host}${basePath}`;
  }
  return "http://127.0.0.1";
}

function serverUrlOf(server: JsonObject): string {
  const url = asString(server.url);
  const variables = isRecord(server.variables) ? server.variables : {};
  return url.replace(/\{([^}]+)\}/g, (whole, name: string) => {
    const variable = variables[name];
    return isRecord(variable) && typeof variable.default === "string" ? variable.default : whole;
  });
}

/* ------------------------------------------------------------------------
 * Path items and operations
 * --------------------------------------------------------------------- */

/** A `$ref` followed once, as v1 followed it: the target and where it is, or the node itself. */
function derefOnce(doc: SourceDocument, raw: unknown, at: JsonPointer): { value: unknown; at: JsonPointer } {
  if (isRecord(raw) && typeof raw.$ref === "string" && raw.$ref.startsWith("#")) {
    const target = pointerGet(doc.root, raw.$ref);
    if (target !== undefined) return { value: target, at: (raw.$ref === "#/" ? "#" : raw.$ref) as JsonPointer };
  }
  return { value: raw, at };
}

function lowerPathItem(lowering: Lowering, path: string, rawItem: unknown): void {
  const { doc } = lowering;
  const entryAt = pointerOf("paths", path);
  const { value: item, at: itemAt } = derefOnce(doc, rawItem, entryAt);
  if (!isRecord(item)) {
    lowering.drop("pathItem.invalid", "path item is not an object", path);
    return;
  }
  // A path item that is still a $ref here points outside the document: every operation under it is gone.
  if (typeof item.$ref === "string") {
    const remote = /^https?:\/\//i.test(item.$ref);
    lowering.drop(
      remote ? "ref.remote" : item.$ref.startsWith("#") ? "ref.unresolved" : "ref.file",
      remote
        ? `path item $ref ${item.$ref} was not fetched; pass --fetch-refs to read remote references, or map the prefix with overlay.refs`
        : `path item $ref ${item.$ref} could not be resolved`,
      path,
    );
    return;
  }
  const cursor = cursorAt(doc, itemAt, "pathItem");
  for (const [method, raw] of Object.entries(item)) {
    if (!PATH_ITEM_METHODS.includes(method)) continue;
    cursor.take(method);
    lowering.declaredOperations += 1;
    if (!isRecord(raw)) lowering.drop("operation.invalid", "operation is not an object", path, method);
    else if (method === "head" && (raw.requestBody !== undefined || rawParams(doc, item, raw).some((param) => asString(param.in) === "body"))) {
      lowering.drop("method.headBody", "HEAD request body is not supported by generated transports", path, method);
    } else if (!(HTTP_METHODS as string[]).includes(method)) lowering.drop("method.unsupported", "method not supported", path, method);
  }
  if (isRecord(item.additionalOperations)) {
    for (const method of Object.keys(item.additionalOperations)) {
      lowering.declaredOperations += 1;
      lowering.drop(
        "method.additionalOperation",
        `HTTP method ${method} (additionalOperations) is not supported by generated transports`,
        path,
        method,
        pointerOf("paths", path, "additionalOperations", method),
      );
    }
  }
  cursor.take("additionalOperations");
  cursor.take("parameters");
  const wirePath = pathForNaming(path) || "/";
  for (const method of HTTP_METHODS) {
    const op = item[method];
    if (!isRecord(op)) continue;
    lowerOperation(lowering, path, wirePath, method, item, itemAt, op);
  }
  lowering.sink.rest(cursor);
}

/** A path item's and an operation's parameters, merged by location and name (the operation wins), each `$ref` followed once. */
function rawParams(doc: SourceDocument, item: JsonObject, op: JsonObject): JsonObject[] {
  return mergedParams(doc, item, op, pointerOf(), pointerOf()).map((entry) => entry.value);
}

function mergedParams(doc: SourceDocument, item: JsonObject, op: JsonObject, itemAt: JsonPointer, opAt: JsonPointer): Array<{ value: JsonObject; at: JsonPointer }> {
  const byKey = new Map<string, { value: JsonObject; at: JsonPointer }>();
  let anon = 0;
  const collectParams = (list: unknown, base: JsonPointer): void => {
    if (!Array.isArray(list)) return;
    list.forEach((raw, index) => {
      const { value, at } = derefOnce(doc, raw, pointerChild(base, "parameters", index));
      if (!isRecord(value)) return;
      const location = asString(value.in, "query");
      const name = asString(value.name);
      byKey.set(name ? `${location}:${name}` : `${location}:anon${anon++}`, { value, at });
    });
  };
  collectParams(item.parameters, itemAt);
  collectParams(op.parameters, opAt);
  return [...byKey.values()];
}

/** What a path key says after "?": wire constants, a templated query key, and what is not sent as written. */
function literalQueryOf(path: string): { constants: Record<string, string>; templated: Array<{ key: string; param: string }>; problems: string[] } {
  const out = { constants: {} as Record<string, string>, templated: [] as Array<{ key: string; param: string }>, problems: [] as string[] };
  const query = (path.split("#")[0] ?? "").split("?").slice(1).join("?");
  if (!query) return out;
  const pairs = [...new URLSearchParams(query)].filter(([key]) => key);
  const counts = new Map<string, number>();
  for (const [key] of pairs) counts.set(key, (counts.get(key) ?? 0) + 1);
  for (const [key, value] of pairs) {
    const param = /^\{([^{}]+)\}$/.exec(value)?.[1];
    if (param) {
      out.templated.push({ key, param });
      continue;
    }
    out.constants[key] = value;
  }
  for (const [key, count] of counts) {
    if (count > 1 && key in out.constants) {
      out.problems.push(`query key ${key} is repeated in the path string; only the last value (${out.constants[key]}) is sent`);
    }
  }
  for (const [key, value] of Object.entries(out.constants)) {
    if (value.includes("{")) out.problems.push(`query value ${value} for ${key} is partly templated; it is sent as written`);
  }
  return out;
}

/** "beta" for ?beta=true, "version2" for ?version=2. */
export function variantNameOf(literal: Readonly<Record<string, string>>): string {
  return Object.entries(literal)
    .map(([key, value]) => (value === "" || value === "true" ? key : `${key}-${value}`))
    .join("-")
    .replace(/[^A-Za-z0-9]+(.)?/g, (_match, next: string | undefined) => (next ? next.toUpperCase() : ""));
}

/** One lowered parameter: a ParamDecl, a Swagger 2 body, a Swagger 2 form field, or nothing sendable. */
type LoweredParam =
  | { kind: "param"; decl: ParamDecl }
  | { kind: "body"; type: Use; required: boolean; pointer: JsonPointer }
  | { kind: "form"; wire: string; type: Use; required: boolean; description?: string; file: boolean; pointer: JsonPointer };

const LOCATIONS = new Set(["path", "query", "header", "cookie"]);
/** Request media the runtimes send as they are: a string for text, bytes or a stream for the rest. */
const RAW_BODY_KINDS: ReadonlySet<MediaKind> = new Set<MediaKind>(["text", "bytes"]);

function lowerOperation(lowering: Lowering, path: string, wirePath: string, method: HttpMethod, item: JsonObject, itemAt: JsonPointer, op: JsonObject): void {
  const { doc, table } = lowering;
  const opAt = pointerChild(itemAt, method);
  const rowPointer = pointerOf("paths", path, method);
  const range = isRecord(op.responses) ? Object.keys(op.responses).find((code) => /^2xx$/i.test(code)) : undefined;
  if (range) {
    lowering.drop("response.successRange", `success response range ${range} is not supported; exact success status required`, path, method);
    return;
  }
  const owner = `${method.toUpperCase()} ${path}`;
  const cursor = cursorAt(doc, opAt, "operation");
  const swagger = doc.dialect === "swagger2";
  const authRows: Diagnostic[] = [];
  const auth = operationAuth(lowering.auth, cursor, lowering.declaresSecurity, authRows, { path, method });
  // The owner token stands in for the key on hint rows until keys are final (finishOperations sets the key).
  const hints = readOperationHints(cursor, owner as OperationKey, { vendorHints: lowering.options.readOwnerHints !== false });
  if (!swagger) {
    // Callbacks are read into the event catalog (lowerEvents); no generated surface receives them, as v1 said.
    const callbacks = cursor.take<unknown>("callbacks");
    if (isRecord(callbacks) && Object.keys(callbacks).length) lowering.sink.add({ code: "operation.callbacks", pointer: pointerChild(rowPointer, "callbacks"), path, method });
  }

  const params: ParamDecl[] = [];
  let swaggerBody: { type: Use; required: boolean; pointer: JsonPointer } | undefined;
  const formFields: Array<Extract<LoweredParam, { kind: "form" }>> = [];
  cursor.take("parameters");
  for (const { value, at } of mergedParams(doc, item, op, itemAt, opAt)) {
    const lowered = lowerParam(lowering, value, at, owner, path, method);
    if (!lowered) continue;
    if (lowered.kind === "body") swaggerBody = lowered;
    else if (lowered.kind === "form") formFields.push(lowered);
    else params.push(lowered.decl);
  }
  // `/search?q={query}`: the parameter declared in the path is sent as the required query key.
  const pathQuery = literalQueryOf(path);
  for (const { key, param } of pathQuery.templated) {
    const at = params.findIndex((candidate) => candidate.in === "path" && candidate.wire === param);
    const declared = at >= 0 ? params.splice(at, 1)[0] : undefined;
    params.push({
      ...(declared ?? { type: { scalar: { kind: "string" }, nullable: false, origin: pointerOf("paths", path) }, style: defaultParamStyle("query"), pointer: pointerOf("paths", path) }),
      in: "query",
      wire: key,
      required: true,
    } as ParamDecl);
  }
  for (const problem of pathQuery.problems) lowering.warn("path.literalQuery", problem, path, method, pointerOf("paths", path));
  for (const match of wirePath.matchAll(/\{([^}]+)\}/g)) {
    const name = match[1];
    if (!name || params.some((param) => param.in === "path" && param.wire === name)) continue;
    params.push({ in: "path", wire: name, type: { scalar: { kind: "string" }, nullable: false, origin: pointerOf("paths", path) }, required: true, style: defaultParamStyle("path"), pointer: pointerOf("paths", path) });
  }

  // The body: a Swagger 2 body parameter, Swagger 2 form fields, or the requestBody's media types.
  let body: OperationNode["body"] | undefined;
  if (swaggerBody) {
    if (formFields.length) {
      lowering.warn("parameter.in", `formData fields (${formFields.map((field) => field.wire).join(", ")}) are declared beside a body parameter; only the body is sent`, path, method, pointerOf("paths", path, method, "parameters"));
    }
    const consumes = consumesOf(doc.root, op);
    const mediaType = consumes.find((entry) => /json/i.test(entry)) ?? consumes[0] ?? "application/json";
    body = { required: swaggerBody.required, media: [{ mediaType, kind: "json", type: swaggerBody.type, pointer: swaggerBody.pointer }], chosen: 0 };
  } else if (formFields.length) {
    body = formBody(lowering, op, owner, opAt, formFields);
  }
  const requestBodyRaw = op.requestBody;
  cursor.take("requestBody");
  const requested = derefOnce(doc, requestBodyRaw, pointerChild(opAt, "requestBody"));
  const contentMap = isRecord(requested.value) && isRecord(requested.value.content) ? requested.value.content : undefined;
  if (contentMap && isRecord(requested.value) && body) body = { ...body, required: requested.value.required === true };
  if (!body && contentMap && isRecord(requested.value)) {
    const bodyCursor = cursorAt(doc, requested.at, "requestBody");
    if (requested.at !== pointerChild(opAt, "requestBody")) bodyCursor.take("$ref");
    const required = bodyCursor.take<unknown>("required") === true;
    bodyCursor.take("content");
    const entries = Object.keys(contentMap);
    // A structured encoding first; else a raw body the runtimes send as it is (text/*, octet-stream and the
    // other byte media, descriptor encodings "text" and "bytes"). Only a media type neither names is refused.
    const structured = entries.findIndex((contentType) => bodyEncodingForContentType(contentType) !== undefined);
    const chosenIndex = Math.max(0, structured >= 0 ? structured : entries.findIndex((contentType) => RAW_BODY_KINDS.has(mediaKindOf(contentType))));
    const chosenType = entries[chosenIndex];
    if (chosenType !== undefined) {
      const encoding = bodyEncodingForContentType(chosenType);
      const raw = encoding === undefined && RAW_BODY_KINDS.has(mediaKindOf(chosenType));
      if (encoding === undefined && !raw) {
        lowering.drop("requestBody.contentType", `request body content-type ${chosenType} is not supported`, path, method);
        discardOperation(lowering, owner);
        return;
      }
      const media: MediaBody[] = [];
      let chosen: number | undefined;
      entries.forEach((contentType, index) => {
        const step = index === chosenIndex ? "body" : `body@${breadcrumbName(contentType)}`;
        const lowered = lowerMedia(doc, table, pointerChild(requested.at, "content", contentType), contentType, { owner, steps: [step], role: "request", words: [] });
        if (!lowered) return;
        if (index === chosenIndex) chosen = media.length;
        media.push(lowered);
      });
      const chosenMedia = chosen !== undefined ? media[chosen] : undefined;
      if ((encoding === "form" || encoding === "multipart") && !formEncodable(table, chosenMedia?.type)) {
        lowering.drop("requestBody.formShape", `${encoding} body is not a named-field object; nothing to bracket-encode against`, path, method);
        discardOperation(lowering, owner);
        return;
      }
      // A media entry that is not an object still has a body to send; v1 typed it as any.
      if (chosen === undefined) {
        chosen = media.length;
        media.push({ mediaType: chosenType, kind: raw ? mediaKindOf(chosenType) : "json", pointer: pointerChild(requested.at, "content", chosenType) });
      }
      body = { required, media, chosen, ...(encoding ? { encoding } : {}) };
    }
    lowering.sink.rest(bodyCursor);
  }
  if (body && method === "get" && body.chosen !== undefined) {
    // fetch refuses a body on GET. An empty closed body loses nothing; a required one makes the call impossible.
    const sent = body.media[body.chosen]?.type;
    const fields = sent ? objectFields(table, sent) : [];
    if (sent && emptyClosedObject(table, sent)) {
      // Nothing to send and nothing lost.
    } else if (body.required) {
      lowering.drop("operation.getBody", `GET requires a request body${fields.length ? ` (${fields.join(", ")})` : ""}; generated transports cannot send a body on GET`, path, method);
      discardOperation(lowering, owner);
      return;
    } else {
      lowering.warn("operation.getBody", `optional GET request body${fields.length ? ` (${fields.join(", ")})` : ""} is not sent; generated transports cannot send a body on GET`, path, method, pointerOf("paths", path, method, isRecord(op.requestBody) ? "requestBody" : "parameters"));
    }
    const { chosen: _chosen, encoding: _encoding, ...unsent } = body;
    body = { ...unsent, required: false };
  }

  const responses = lowerResponses(doc, swagger ? { ...lowering.context, produces: producesOf(doc.root, op) } : lowering.context, owner, cursor);
  const docPart: Doc = {};
  const summary = asString(cursor.take("summary"));
  const description = asString(cursor.take("description"));
  const title = asString(cursor.take("title"));
  const external = cursor.take<unknown>("externalDocs");
  if (title) docPart.title = title;
  if (summary) docPart.summary = summary;
  if (description) docPart.description = description;
  if (isRecord(external) && typeof external.url === "string") docPart.externalDocs = external.url;
  const deprecated = cursor.take<unknown>("deprecated") === true ? { pointer: pointerChild(opAt, "deprecated") } : undefined;
  cursor.take("tags");
  cursor.take("operationId");
  cursor.take("consumes");
  cursor.take("produces");
  lowering.sink.rest(cursor, { path, method });

  const declaredRetry = retryFacts({ method, path: wirePath }, params, responses.declared);
  // x-speakeasy-retries rides on the facts as input to the model's retry policy; it decides nothing here.
  const retry: RetryFacts = hints.retries ? { ...declaredRetry, ownerHint: hints.retries } : declaredRetry;
  lowering.pending.push({
    path,
    wirePath,
    method,
    owner,
    pointer: opAt,
    rowPointer,
    op,
    kindFromPath: kindFromPath(method, path),
    params,
    ...(body ? { body } : {}),
    literalQuery: pathQuery.constants,
    responses,
    ...(Object.keys(docPart).length ? { doc: docPart } : {}),
    ...(deprecated ? { deprecated } : {}),
    auth,
    retry,
    hints,
    authRows,
  });
}

/** A refused operation keeps no shapes: every inline decl it owns is removed. */
function discardOperation(lowering: Lowering, owner: string): void {
  lowering.table.discardOwner(owner);
}

function consumesOf(root: JsonObject, op: JsonObject): string[] {
  const list = Array.isArray(op.consumes) ? op.consumes : Array.isArray(root.consumes) ? root.consumes : [];
  return list.filter((value): value is string => typeof value === "string");
}

function producesOf(root: JsonObject, op: JsonObject): string[] {
  const list = Array.isArray(op.produces) ? op.produces : Array.isArray(root.produces) ? root.produces : [];
  return list.filter((value): value is string => typeof value === "string");
}

/** Swagger 2 form fields as one object body: multipart when a field is a file or only multipart is consumed. */
function formBody(lowering: Lowering, op: JsonObject, owner: string, opAt: JsonPointer, fields: ReadonlyArray<Extract<LoweredParam, { kind: "form" }>>): OperationNode["body"] {
  const consumes = consumesOf(lowering.doc.root, op).map((value) => bodyEncodingForContentType(value));
  const encoding: BodyEncoding = fields.some((field) => field.file) || (consumes.includes("multipart") && !consumes.includes("form")) ? "multipart" : "form";
  const objectFields: Field[] = fields.map((field) => ({
    wire: field.wire,
    type: field.type,
    required: field.required,
    access: "readWrite",
    ...(field.description ? { doc: { description: field.description } } : {}),
    pointer: field.pointer,
  }));
  const id = lowering.table.declareInline({ owner, steps: ["body"], role: "request", words: [] }, { kind: "object", fields: objectFields, extra: "closed" }, pointerChild(opAt, "parameters"));
  const mediaType = encoding === "multipart" ? "multipart/form-data" : "application/x-www-form-urlencoded";
  return {
    required: fields.some((field) => field.required),
    media: [{ mediaType, kind: encoding === "multipart" ? "multipart" : "form", type: { id, nullable: false, origin: pointerChild(opAt, "parameters") }, pointer: pointerChild(opAt, "parameters") }],
    chosen: 0,
    encoding,
  };
}

/**
 * The style a parameter has when its spec writes none: OpenAPI 3's defaults (form and exploded in the query
 * and cookies, simple elsewhere), or with `dialect` Swagger 2 the csv default, which never explodes. Shared
 * with graph.ndjson (serialize.ts), which predicts the field with it instead of writing it.
 */
export function defaultParamStyle(location: ParamLocation, dialect?: Dialect): ParamStyle {
  const form = location === "query" || location === "cookie";
  return { style: form ? "form" : "simple", explode: form && dialect !== "swagger2" };
}

const STYLES = new Set(["simple", "form", "spaceDelimited", "pipeDelimited", "deepObject", "label", "matrix"]);

function styleOf(doc: SourceDocument, raw: JsonObject, location: ParamLocation): ParamStyle {
  if (doc.dialect === "swagger2") {
    const format = asString(raw.collectionFormat, "csv");
    if (format === "multi") return { style: "form", explode: true };
    if (format === "ssv") return { style: "spaceDelimited", explode: false };
    if (format === "tsv") return { style: "tsv", explode: false };
    if (format === "pipes") return { style: "pipeDelimited", explode: false };
    return defaultParamStyle(location, doc.dialect);
  }
  const style = typeof raw.style === "string" && STYLES.has(raw.style) ? (raw.style as ParamStyle["style"]) : defaultParamStyle(location).style;
  const explode = typeof raw.explode === "boolean" ? raw.explode : style === "form";
  return { style, explode };
}

/** A string, number or boolean: what a parameter example or default must be for v1 to read it. */
export function isScalarValue(value: unknown): value is string | number | boolean {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

/** The first scalar of two values, else the first defined one: v1 read a scalar hint before a non-scalar one. */
function preferScalar(...values: unknown[]): JsonValue | undefined {
  const scalar = values.find(isScalarValue);
  return (scalar ?? values.find((value) => value !== undefined)) as JsonValue | undefined;
}

function lowerParam(lowering: Lowering, raw: JsonObject, at: JsonPointer, owner: string, path: string, method: string): LoweredParam | undefined {
  const component = componentParamName(lowering, at);
  if (component !== undefined) {
    if (lowering.componentParams.has(at)) return lowering.componentParams.get(at);
    const lowered = lowerParamNode(lowering, raw, at, `p:${breadcrumbName(component)}`, path, method);
    lowering.componentParams.set(at, lowered);
    return lowered;
  }
  return lowerParamNode(lowering, raw, at, owner, path, method);
}

/** "X" for "#/components/parameters/X" (Swagger 2: "#/parameters/X"). */
function componentParamName(lowering: Lowering, at: JsonPointer): string | undefined {
  const prefix = lowering.doc.dialect === "swagger2" ? "#/parameters/" : "#/components/parameters/";
  if (!at.startsWith(prefix)) return undefined;
  const rest = at.slice(prefix.length);
  return rest && !rest.includes("/") ? decodePointerPart(rest) : undefined;
}

function lowerParamNode(lowering: Lowering, raw: JsonObject, at: JsonPointer, owner: string, path: string, method: string): LoweredParam | undefined {
  const { doc, table, sink } = lowering;
  const cursor = cursorAt(doc, at, "parameter");
  const location = asString(raw.in);
  const name = asString(raw.name);
  cursor.take("in");
  cursor.take("name");
  if (!name && location !== "body") {
    sink.add({ code: "parameter.unnamed", pointer: at, path, method });
    sink.rest(cursor);
    return undefined;
  }
  const swagger = doc.dialect === "swagger2";
  // Everything the parameter itself carries is taken first: a parameter with no schema is its own schema, and
  // use() reports whatever is left on the node.
  const required = cursor.take<unknown>("required") === true;
  const description = asString(cursor.take("description")) || undefined;
  const deprecated = cursor.take<unknown>("deprecated") === true ? { pointer: pointerChild(at, "deprecated") } : undefined;
  const title = asString(cursor.take("title")) || undefined;
  for (const key of ["summary", "externalDocs", "example", "examples", "default", "collectionFormat"]) cursor.take(key);
  if (!swagger) {
    cursor.take("style");
    cursor.take("explode");
  }
  const schemaRaw = isRecord(raw.schema) ? raw.schema : undefined;
  const examples = [raw.example, schemaRaw?.example].filter((value) => value !== undefined) as JsonValue[];
  const fallback = preferScalar(raw.default, schemaRaw?.default);
  const site: TypeSite = { owner, steps: [`param.${breadcrumbName(location)}.${breadcrumbName(name)}`], role: "param", words: [name] };

  let selfSchema = false;
  let type: Use;
  if (location === "body") {
    const schema = raw.schema !== undefined ? cursor.child("schema", "schema") : undefined;
    type = schema
      ? table.use(schema, { owner, steps: ["body"], role: "request", words: [] })
      : { scalar: { kind: raw.schema === undefined ? "string" : "unknown" }, nullable: false, origin: at } as Use;
  } else if (raw.schema !== undefined) {
    const schema = cursor.child("schema", "schema");
    type = schema ? table.use(schema, site) : unknownUse(pointerChild(at, "schema"));
  } else if (!swagger && isRecord(raw.content)) {
    // content stays untaken, so the registry names it; its first schema still types the parameter.
    const first = Object.keys(raw.content)[0];
    const schemaAt = first !== undefined ? pointerChild(at, "content", first, "schema") : undefined;
    type = schemaAt && isRecord(doc.get(schemaAt)) ? table.use(cursorAt(doc, schemaAt, "schema"), site) : { scalar: { kind: "string" }, nullable: false, origin: at };
  } else if (!raw.type) {
    type = { scalar: { kind: "string" }, nullable: false, origin: at };
  } else if (raw.type === "file") {
    cursor.take("type");
    cursor.take("x-nullable");
    type = { scalar: { kind: "binary" }, nullable: raw["x-nullable"] === true, origin: at };
  } else {
    // The parameter is its own schema (Swagger 2, and v1 read the same keys in any document).
    selfSchema = true;
    type = table.use(cursor, site);
  }
  if (!selfSchema) sink.rest(cursor);

  if (location === "body") return { kind: "body", type, required, pointer: at };
  if (swagger && location === "formData") {
    return { kind: "form", wire: name, type, required, ...(description ? { description } : {}), file: raw.type === "file", pointer: at };
  }
  if (!LOCATIONS.has(location)) {
    sink.add({ code: "parameter.in", pointer: pointerChild(at, "in"), path, method, detail: `in: ${location || "(none)"}` });
    return undefined;
  }
  // OpenAPI 3: a header parameter named Content-Type, Accept or Authorization SHALL be ignored; the transport owns it.
  if (location === "header" && TRANSPORT_HEADER_NAMES.has(name.toLowerCase())) {
    sink.add({ code: "parameter.transportHeader", pointer: at, path, method, detail: name, severity: required ? "degraded" : "info" });
    return undefined;
  }
  return {
    kind: "param",
    decl: {
      in: location as ParamLocation,
      wire: name,
      type,
      required: required || location === "path",
      style: styleOf(doc, raw, location as ParamLocation),
      ...(description || title ? { doc: { ...(title ? { title } : {}), ...(description ? { description } : {}) } } : {}),
      ...(deprecated ? { deprecated } : {}),
      ...(fallback !== undefined ? { default: fallback } : {}),
      ...(examples.length ? { examples } : {}),
      pointer: at,
    },
  };
}

/* ------------------------------------------------------------------------
 * Shape questions the lowerer asks of the open table
 * --------------------------------------------------------------------- */

function lookupOf(table: LoweringTypeTable): (id: TypeId) => TypeDecl | undefined {
  return (id) => table.lookup(id);
}

/** Encodable as a form when the body resolves to a named-field object, or to nothing in particular (v1's `any`). */
function formEncodable(table: LoweringTypeTable, use: Use | undefined): boolean {
  if (!use) return true;
  const resolved = resolveUse(lookupOf(table), use);
  if (resolved.decl) return resolved.decl.shape.kind === "object" || resolved.decl.shape.kind === "map";
  const scalar = resolved.scalar;
  if (!scalar) return false;
  if (scalar.kind === "unknown") return !scalar.reason?.startsWith("unresolved $ref");
  return scalar.kind === "null";
}

function objectDecl(table: LoweringTypeTable, use: Use): TypeDecl | undefined {
  const resolved = resolveUse(lookupOf(table), use);
  return resolved.decl && resolved.decl.shape.kind === "object" ? resolved.decl : undefined;
}

function objectFields(table: LoweringTypeTable, use: Use): string[] {
  const decl = objectDecl(table, use);
  return decl && decl.shape.kind === "object" ? decl.shape.fields.map((field) => field.wire) : [];
}

function emptyClosedObject(table: LoweringTypeTable, use: Use): boolean {
  const decl = objectDecl(table, use);
  return Boolean(decl && decl.shape.kind === "object" && decl.shape.fields.length === 0 && decl.shape.extra === "closed");
}

/** The one value a use admits when it is a single-member string enum or a string literal. */
function constantOf(table: LoweringTypeTable, use: Use): string | undefined {
  const resolved = resolveUse(lookupOf(table), use);
  if (resolved.decl?.shape.kind === "enum" && resolved.decl.shape.base === "string" && !resolved.decl.shape.open && resolved.decl.shape.values.length === 1) {
    return String(resolved.decl.shape.values[0]);
  }
  if (resolved.scalar?.kind === "literal" && typeof resolved.scalar.value === "string") return resolved.scalar.value;
  return undefined;
}

/** Required params with one legal value: the wire names the operation by them, and no caller passes them. */
function constantParamsOf(table: LoweringTypeTable, params: readonly ParamDecl[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const param of params) {
    if (!param.required) continue;
    const value = constantOf(table, param.type);
    if (value !== undefined) out[param.wire] = value;
  }
  return out;
}

function bodyConstantsOf(table: LoweringTypeTable, body: OperationNode["body"]): Record<string, string> {
  const sent = sentMedia(body)?.type;
  const decl = sent ? objectDecl(table, sent) : undefined;
  if (!decl || decl.shape.kind !== "object") return {};
  const out: Record<string, string> = {};
  for (const field of decl.shape.fields) {
    if (!field.required) continue;
    const value = constantOf(table, field.type);
    if (value !== undefined) out[field.wire] = value;
  }
  return out;
}

/** v1's singular of a resource or path word. */
export function singularOf(name: string): string {
  if (name.endsWith("ies")) return `${name.slice(0, -3)}y`;
  if (name.endsWith("ses")) return name.slice(0, -2);
  if (name.endsWith("s") && !name.endsWith("ss")) return name.slice(0, -1);
  return name;
}

/** The type a success response is read as: the picked media's type, nothing for a bodyless one. */
export function successUse(responses: ReadonlyMap<ResponseId, ResponseDecl>, dialect: Dialect, success: OperationNode["success"]): Use | undefined {
  if (!success || success.status === 204 || success.status === 205) return undefined;
  const decl = responses.get(success.response);
  if (!decl) return undefined;
  const pick = successMedia(mediaChoices(decl.content), dialect);
  return pick ? decl.content[pick.index]?.type : undefined;
}

/**
 * A GET that reads as a list from its path but pages nothing and answers one
 * object with declared fields and no collection is a singleton read (v1's
 * refineSingletonGets). A plural leaf keeps the path's verdict.
 */
function singletonGet(table: LoweringTypeTable, path: string, success: Use | undefined): boolean {
  const leaf = path.split("/").filter((segment) => segment && !segment.startsWith("{")).at(-1) ?? "";
  if (singularOf(leaf) !== leaf) return false;
  if (!success) return false;
  const lookup = lookupOf(table);
  const declaresShape = (use: Use, depth: number): boolean => {
    if (depth > 64) return false;
    const decl = resolveUse(lookup, use).decl;
    if (!decl) return false;
    if (decl.shape.kind === "union") return decl.shape.variants.some((variant) => declaresShape(variant, depth + 1));
    return decl.shape.kind === "object" && decl.shape.fields.length > 0;
  };
  const isArray = (use: Use): boolean => {
    const kind = resolveUse(lookup, use).decl?.shape.kind;
    return kind === "array" || kind === "tuple";
  };
  const carriesCollection = (use: Use, depth: number): boolean => {
    if (depth > 64) return false;
    const decl = resolveUse(lookup, use).decl;
    if (!decl) return false;
    if (decl.shape.kind === "array" || decl.shape.kind === "tuple") return true;
    if (decl.shape.kind === "union") return decl.shape.variants.some((variant) => carriesCollection(variant, depth + 1));
    if (decl.shape.kind !== "object") return false;
    return decl.shape.fields.some((field) => isArray(field.type));
  };
  return declaresShape(success, 0) && !carriesCollection(success, 0);
}

/* ------------------------------------------------------------------------
 * Ids, the unaddressable check, variants, keys
 * --------------------------------------------------------------------- */

function finishOperations(lowering: Lowering): Map<OperationKey, OperationNode> {
  const { table } = lowering;
  const pending = lowering.pending;
  const grouping = groupResources(pending.map((item) => ({
    method: item.method,
    path: item.path,
    tags: groupingTags(item.op.tags),
    operationId: asString(item.op.operationId) || undefined,
  })));
  const ids = pending.map((item, index) => asString(item.op.operationId, `${grouping.names[index]}_${item.kindFromPath}_${index + 1}`));
  const dispatch = pending.map((item) => {
    // A constant the path string carries (`?beta=true`) is sent like a one-value required parameter.
    const query = { ...constantParamsOf(table, item.params.filter((param) => param.in === "query")), ...item.literalQuery };
    const headers = constantParamsOf(table, item.params.filter((param) => param.in === "header"));
    return { query, headers };
  });

  // Two operations that send the same request cannot be told apart by any surface: refuse both (v1 checks within a resource).
  const refused = new Set<number>();
  const byResource = new Map<string, number[]>();
  pending.forEach((_item, index) => {
    const name = grouping.names[index]!;
    byResource.set(name, [...(byResource.get(name) ?? []), index]);
  });
  for (const members of byResource.values()) {
    const seen = new Map<string, number[]>();
    for (const index of members) {
      const item = pending[index]!;
      const key = [
        item.method,
        item.wirePath,
        JSON.stringify(Object.entries(dispatch[index]!.query).sort()),
        JSON.stringify(Object.entries(dispatch[index]!.headers).sort()),
        JSON.stringify(Object.entries(bodyConstantsOf(table, item.body)).sort()),
      ].join(" ");
      seen.set(key, [...(seen.get(key) ?? []), index]);
    }
    for (const group of seen.values()) {
      if (group.length < 2) continue;
      const groupIds = group.map((index) => ids[index]!).sort();
      for (const index of group) {
        refused.add(index);
        const item = pending[index]!;
        lowering.drop(
          "operation.unaddressable",
          `operation is not addressable: it sends the same request as ${groupIds.filter((id) => id !== ids[index]).join(", ")}, and no parameter distinguishes them`,
          item.wirePath,
          item.method,
          item.rowPointer,
        );
      }
    }
  }
  for (const index of refused) {
    const owner = pending[index]!.owner;
    table.discardOwner(owner);
    for (const id of [...lowering.context.registry.byId.keys()]) if (id.startsWith(`i:${owner}#`)) lowering.context.registry.byId.delete(id);
  }
  const kept = pending.map((_item, index) => index).filter((index) => !refused.has(index));

  // PR 1's key: method and wire path, "#<operationId>" only when two kept operations share it.
  const keys = disambiguate(surfaceOperationKeys(kept.map((index) => ({ method: pending[index]!.method.toUpperCase(), path: keyPath(pending[index]!.wirePath), operationId: ids[index]! }))));
  const keyOf = new Map(kept.map((index, at) => [index, keys[at] as OperationKey]));

  // A beta twin: same method and wire path as an operation without a literal query, selected by its own constant.
  const baseByRoute = new Map<string, number>();
  for (const index of kept) if (!Object.keys(pending[index]!.literalQuery).length) baseByRoute.set(`${pending[index]!.method} ${pending[index]!.wirePath}`, index);

  const responseTable = lowering.context.registry.byId;
  const pages: PaginationIndex = graphReader(lookupOf(table), responseTable, "lowerApi");
  const operations = new Map<OperationKey, OperationNode>();
  const owners = new Map<string, OperationKey>();
  for (const index of kept) {
    const item = pending[index]!;
    const key = keyOf.get(index)!;
    owners.set(item.owner, key);
    for (const row of item.authRows) lowering.row(row, key);
    for (const row of item.hints.diagnostics) lowering.row(row, key);
    const success = item.responses.success;
    const literal = item.literalQuery;
    const baseIndex = Object.keys(literal).length ? baseByRoute.get(`${item.method} ${item.wirePath}`) : undefined;
    const variant = baseIndex !== undefined ? { of: keyOf.get(baseIndex)!, name: variantNameOf(literal) } : undefined;
    const dispatchOf = dispatch[index]!;
    const hints = item.hints.operation;
    const stream = success ? streamFor(responseTable.get(success.response)?.content ?? []) : undefined;
    const node: Omit<OperationNode, "pagination"> = {
      key,
      operationId: { value: ids[index]!, authored: Boolean(asString(item.op.operationId)) },
      route: { method: item.method, path: item.wirePath },
      kind: { value: item.kindFromPath, source: "inferred", confidence: "medium", pointer: item.pointer, why: "path" },
      params: item.params,
      ...(Object.keys(dispatchOf.query).length || Object.keys(dispatchOf.headers).length
        ? { dispatch: { ...(Object.keys(dispatchOf.query).length ? { query: dispatchOf.query } : {}), ...(Object.keys(dispatchOf.headers).length ? { headers: dispatchOf.headers } : {}) } }
        : {}),
      ...(item.body ? { body: item.body } : {}),
      responses: item.responses.uses,
      ...(success ? { success } : {}),
      errors: item.responses.errors,
      ...(stream ? { stream } : {}),
      auth: item.auth,
      retry: item.retry,
      grouping: { tags: groupingTags(item.op.tags), ...(Object.keys(hints).length ? { hints } : {}) },
      ...(variant ? { variant } : {}),
      ...(item.doc ? { doc: item.doc } : {}),
      ...(success && responseTable.get(success.response)?.description ? { successDescription: responseTable.get(success.response)!.description } : {}),
      ...(item.deprecated ? { deprecated: item.deprecated } : {}),
      pointer: item.pointer,
    };
    // Pagination reads the path's verdict; a list-shaped GET that pages nothing and answers one object is then a read (v1's refineSingletonGets).
    const pagination = paginationFor(node, pages, item.hints.pagination);
    let kind: Fact<OperationKind> = node.kind;
    if (item.method === "get" && item.kindFromPath === "list" && !pagination && singletonGet(table, item.wirePath, successUse(responseTable, lowering.doc.dialect, success))) {
      kind = { value: "get", source: "inferred", confidence: "medium", pointer: item.pointer, why: "singleton" };
    }
    operations.set(key, { ...node, kind, ...(pagination ? { pagination } : {}) });
  }
  table.setOwnerKeys(owners);
  return operations;
}

/** Error bodies decided once (semantics/errors.ts), and each error case pointed at its error type. Runs on the finished type table. */
function withErrorTypes(
  lowered: ReadonlyMap<OperationKey, OperationNode>,
  responses: ReadonlyMap<ResponseId, ResponseDecl>,
  types: ReadonlyMap<TypeId, TypeDecl>,
): { operations: Map<OperationKey, OperationNode>; errorTypes: Map<ErrorTypeId, ErrorTypeDecl> } {
  const { errorTypes, byResponse } = errorTypesOf(lowered.values(), { byId: responses }, types);
  const operations = new Map<OperationKey, OperationNode>();
  for (const [key, node] of lowered) {
    if (!node.errors.some((error) => byResponse.has(error.response))) {
      operations.set(key, node);
      continue;
    }
    const errors = node.errors.map((error) => {
      const errorType = byResponse.get(error.response);
      return errorType ? { ...error, errorType } : error;
    });
    operations.set(key, { ...node, errors });
  }
  return { operations, errorTypes };
}

/** A path PR 1's operationKey accepts: whitespace is percent-encoded (a key is a name, never a request). */
function keyPath(path: string): string {
  return /\s/.test(path) ? path.replace(/\s/g, (space) => encodeURIComponent(space)) : path;
}

/** Keys that still collide after "#<operationId>" (two operations with one id on one route) get "~2", "~3". */
function disambiguate(keys: string[]): string[] {
  const seen = new Map<string, number>();
  return keys.map((key) => {
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    return count === 1 ? key : `${key}~${count}`;
  });
}
