/**
 * The operation descriptor (design-pr6 4.4 and 5.8): everything a runtime
 * needs to send one operation, as one static data value. It is the seam
 * between the emitter lanes and the runtime lanes. descriptorOf is the only
 * place a descriptor is built; the three writers render the same data and add
 * nothing (decision 0.6).
 *
 * Pure. It reads the contract, and the graph only for the media kind and the
 * content type of the body a client sends (BodyEncoding has no bytes or text).
 */
import type { ClientModel, OperationContract } from "../client/model.js";
import { screaming, words } from "../client/names/words.js";
import { defaultAuthOf, type TransportPlan } from "../client/transport.js";
import { canonicalJson } from "../corpus-registry.js";
import { indexGraph } from "../graph/index.js";
import { objectOf, sentMedia } from "../graph/resolve.js";
import { isTypeRef, type ApiGraph, type GraphIndex, type MediaKind, type PaginationScheme, type ParamSlot, type ParamStyle, type Shape, type StatusKey, type Use, type ValuePath } from "../graph/types.js";
import type { HttpMethod } from "../ir.js";
import type { OperationKey } from "../match/key.js";
import type { SdkTarget } from "./contract.js";

export interface DescriptorField {
  readonly wire: string;
  readonly in: "path" | "query" | "header" | "cookie";
  /** Absent means the default of the location (form, explode true for query and cookie; simple, explode false for path and header). */
  readonly style?: ParamStyle["style"];
  readonly explode?: boolean;
}
export interface DescriptorSlot { readonly in: "query" | "body" | "header"; readonly name: string }
export type DescriptorPage =
  | { readonly kind: "cursor"; readonly param: DescriptorSlot; readonly next: ValuePath; readonly done?: ValuePath }
  | { readonly kind: "afterId"; readonly param: DescriptorSlot; readonly id: ValuePath; readonly hasMore: ValuePath }
  | { readonly kind: "page"; readonly param: DescriptorSlot; readonly start: 0 | 1;
      /** Neither: stop on an empty page. */
      readonly current?: ValuePath; readonly totalPages?: ValuePath;
      /** The next page number is the value here: null, absent or the page just sent ends; the first request sends start. */
      readonly next?: ValuePath }
  | { readonly kind: "offset"; readonly param: DescriptorSlot; readonly total?: ValuePath }
  | { readonly kind: "linkHeader" }
  | { readonly kind: "nextUrl"; readonly next: ValuePath };
export type DescriptorBodyEncoding = "json" | "form" | "multipart" | "bytes" | "text";
export interface OperationDescriptorData {
  /** OperationContract.canonical.full: "inboxes.threads.list". Hooks, logs and spans use it. */
  readonly id: string;
  readonly key: OperationKey;
  readonly method: HttpMethod;
  /** OperationContract.route.path: no query, no fragment. */
  readonly path: string;
  readonly fields: readonly DescriptorField[];
  readonly body?: { readonly encoding: DescriptorBodyEncoding; readonly contentType: string;
    /** multipart: wire names of file parts. */
    readonly files?: readonly string[] };
  readonly response:
    | { readonly kind: "json" | "empty" | "bytes" | "text" | "sse" }
    | { readonly kind: "jsonOrSse"; readonly flag: { readonly in: "body" | "query"; readonly name: string } };
  /** The exact Accept value when the success media type is a vendor JSON type. */
  readonly accept?: string;
  readonly page?: { readonly step: DescriptorPage; readonly items: ValuePath; readonly limit?: DescriptorSlot };
  readonly retry: "safe" | "idempotent" | "with-key" | "never";
  readonly idempotency?: { readonly header: string; readonly mint: boolean };
  /**
   * Scheme ids, OR of AND. Absent: the client default (the API's default requirement, or the fallback credential
   * when the spec declares no scheme). "none": the operation has no sendable alternative and no fallback.
   */
  readonly auth?: readonly (readonly string[])[] | "none";
  readonly dispatch?: { readonly query?: Readonly<Record<string, string>>; readonly headers?: Readonly<Record<string, string>> };
  readonly errorStatuses?: readonly StatusKey[];
  readonly deprecated?: string | true;
  /** Older canonical names of this operation that still resolve as deprecated aliases (from TargetSymbol.aliases). */
  readonly renamedFrom?: readonly string[];
  /**
   * A GraphQL operation: the runtime sends `{ query: document, variables: <the body fields> }` and hands back
   * `data[field]`; a non-empty `errors` array is an ApiError. Absent on REST operations.
   */
  readonly graphql?: { readonly document: string; readonly field: string };
  /**
   * The required boolean success field (`ok`, then `success`) of a JSON success object (DECISIONS.md 2026-08-25, S5):
   * a 2xx body with it set to false is a LogicalError, not a value. Absent when the answer declares none.
   */
  readonly logicalError?: string;
}

/** What descriptorOf may read besides the contract and the graph. Each is optional and changes only the field named. */
export interface DescriptorOptions {
  /** A prebuilt index of `graph` (descriptorsOf builds one for all operations). */
  readonly index?: GraphIndex;
  /** The target whose aliases fill renamedFrom. Absent: no renamedFrom. */
  readonly target?: SdkTarget;
  /** The lifted API version header is left out of dispatch when its value is the client default. */
  readonly transport?: TransportPlan;
}

const LOCATION_DEFAULT: Readonly<Record<DescriptorField["in"], ParamStyle>> = {
  path: { style: "simple", explode: false },
  query: { style: "form", explode: true },
  header: { style: "simple", explode: false },
  cookie: { style: "form", explode: true },
};

function encodingOf(kind: MediaKind): DescriptorBodyEncoding {
  switch (kind) {
    case "json": case "form": case "multipart": case "text": return kind;
    // A media type a client can only send as opaque bytes (an image, application/octet-stream, x-ndjson).
    default: return "bytes";
  }
}

function slotOf(slot: ParamSlot): DescriptorSlot {
  // A GraphQL variable travels in the request body.
  return { in: slot.in === "graphqlVariable" ? "body" : slot.in, name: slot.name };
}

function stepOf(scheme: PaginationScheme): DescriptorPage {
  switch (scheme.kind) {
    case "cursor": return { kind: "cursor", param: slotOf(scheme.in), next: scheme.nextPath, ...(scheme.donePath ? { done: scheme.donePath } : {}) };
    case "afterId": return { kind: "afterId", param: slotOf(scheme.in), id: scheme.idPath, hasMore: scheme.hasMorePath };
    case "page": {
      const terminal = scheme.terminal;
      return {
        kind: "page",
        param: slotOf(scheme.in),
        start: scheme.start,
        ...(terminal !== "emptyPage" && "currentPath" in terminal ? { current: terminal.currentPath } : {}),
        ...(terminal !== "emptyPage" ? { totalPages: terminal.totalPagesPath } : {}),
        ...(scheme.nextPath?.length ? { next: scheme.nextPath } : {}),
      };
    }
    case "offset": return { kind: "offset", param: slotOf(scheme.in), ...(scheme.totalPath ? { total: scheme.totalPath } : {}) };
    case "linkHeader": return { kind: "linkHeader" };
    case "nextUrl": return { kind: "nextUrl", next: scheme.nextPath };
  }
}

/** True when a use is a binary value or a list of them (a file part). */
function isFile(use: Use, index: GraphIndex): boolean {
  const resolved = index.resolve(use);
  if (resolved.scalar?.kind === "binary") return true;
  const shape = resolved.decl?.shape;
  return shape?.kind === "array" && index.resolve(shape.items).scalar?.kind === "binary";
}

function sameAlternatives(left: readonly (readonly string[])[], right: readonly (readonly string[])[]): boolean {
  const key = (list: readonly (readonly string[])[]): string => JSON.stringify(list.map((group) => [...group].sort()));
  return key(left) === key(right);
}

/** Pure. The only place a descriptor is built. */
export function descriptorOf(contract: OperationContract, graph: ApiGraph, options: DescriptorOptions = {}): OperationDescriptorData {
  const index = options.index ?? indexGraph(graph);
  const node = index.op(contract.key);
  const fields: DescriptorField[] = [];
  for (const field of contract.fields) {
    if (field.in === "body") continue;
    const base = LOCATION_DEFAULT[field.in];
    const style = field.style;
    fields.push({
      wire: field.wire,
      in: field.in,
      ...(style && style.style !== base.style ? { style: style.style } : {}),
      ...(style && style.explode !== base.explode ? { explode: style.explode } : {}),
    });
  }

  const media = sentMedia(node.body);
  let body: OperationDescriptorData["body"];
  if (media) {
    const encoding = encodingOf(media.kind);
    const files = encoding === "multipart" && media.type
      ? (objectOf(media.type, index)?.fields ?? []).filter((field) => isFile(field.type, index)).map((field) => field.wire)
      : [];
    body = { encoding, contentType: media.mediaType, ...(files.length ? { files } : {}) };
  }

  const response: OperationDescriptorData["response"] = contract.response.kind === "jsonOrSse"
    ? { kind: "jsonOrSse", flag: { in: contract.response.flag.in, name: contract.response.flag.name } }
    : { kind: contract.response.kind };

  const page = contract.page
    ? { step: stepOf(contract.page.scheme), items: contract.page.itemsPath, ...(contract.page.limit ? { limit: slotOf(contract.page.limit) } : {}) }
    : undefined;

  let auth: OperationDescriptorData["auth"];
  // No sendable alternative: the fallback credential (a spec with no scheme) is the client default; with none, nothing is sent.
  if (!contract.auth.alternatives.length) auth = contract.auth.fallback ? undefined : "none";
  else {
    const mine = contract.auth.alternatives.map((group) => group.map((entry) => entry.scheme));
    const clientDefault = options.transport?.defaultAuth ?? defaultAuthOf(graph);
    if (mine.length && !sameAlternatives(mine, clientDefault)) auth = mine;
  }

  const lifted = options.transport?.apiVersion;
  let dispatch: OperationDescriptorData["dispatch"];
  if (contract.dispatch) {
    const headers = Object.fromEntries(Object.entries(contract.dispatch.headers ?? {})
      .filter(([name, value]) => !(lifted && name.toLowerCase() === lifted.header.toLowerCase() && value === lifted.value)));
    const query = contract.dispatch.query;
    dispatch = {
      ...(query && Object.keys(query).length ? { query: { ...query } } : {}),
      ...(Object.keys(headers).length ? { headers } : {}),
    };
    if (!dispatch.query && !dispatch.headers) dispatch = undefined;
  }

  const errorStatuses = contract.errors.map((error) => error.status);
  const logical = node.graphql ? undefined : logicalErrorField(contract, graph, index);
  const aliases = options.target ? contract.names[options.target]?.aliases : undefined;
  return {
    id: contract.canonical.full,
    key: contract.key,
    method: contract.route.method,
    path: contract.route.path,
    fields,
    ...(body ? { body } : {}),
    response,
    ...(node.success?.mediaType ? { accept: node.success.mediaType } : {}),
    ...(page ? { page } : {}),
    retry: contract.retry.class,
    ...(contract.idempotency.header ? { idempotency: { header: contract.idempotency.header, mint: contract.idempotency.mint === "when-declared" } } : {}),
    ...(auth !== undefined ? { auth } : {}),
    ...(dispatch ? { dispatch } : {}),
    ...(errorStatuses.length ? { errorStatuses } : {}),
    ...(contract.deprecation ? { deprecated: contract.deprecation.message ?? true } : {}),
    ...(aliases?.length ? { renamedFrom: aliases.map((path) => path.join(".")) } : {}),
    ...(node.graphql ? { graphql: { document: node.graphql.document, field: node.graphql.field } } : {}),
    ...(logical ? { logicalError: logical } : {}),
  };
}

/** Wire names of a success field that reports a logical failure, in the order DECISIONS.md S5 reads them. */
const LOGICAL_ERROR_FIELDS = ["ok", "success"] as const;

function isBoolean(use: Use, graph: ApiGraph): boolean {
  let current: Use | undefined = use;
  for (let hops = 0; current && isTypeRef(current) && hops < 8; hops += 1) {
    const shape: Shape | undefined = graph.types.get(current.id)?.shape;
    if (shape?.kind === "scalar") return shape.scalar.kind === "boolean" || (shape.scalar.kind === "literal" && typeof shape.scalar.value === "boolean");
    current = shape?.kind === "alias" ? shape.target : undefined;
  }
  return Boolean(current && !isTypeRef(current) && (current.scalar.kind === "boolean" || (current.scalar.kind === "literal" && typeof current.scalar.value === "boolean")));
}

/** The S5 discriminator of a JSON success: its first required boolean field named ok or success. */
function logicalErrorField(contract: OperationContract, graph: ApiGraph, index: GraphIndex): string | undefined {
  if (contract.response.kind !== "json") return undefined;
  const fields = objectOf(contract.response.type, index)?.fields ?? [];
  return LOGICAL_ERROR_FIELDS.find((name) => fields.some((field) => field.wire === name && field.required && isBoolean(field.type, graph)));
}

/** Canonical JSON (sorted keys, no undefined). Used by descriptors.lock.json and by tests that compare the three renderings. */
export function descriptorJson(descriptor: OperationDescriptorData): string {
  return canonicalJson(descriptor);
}

/** The descriptors of every operation the target emits a method for: one the ledger omits holds no symbol and is skipped. */
export function descriptorsOf(model: ClientModel, graph: ApiGraph, target: SdkTarget): Map<OperationKey, OperationDescriptorData> {
  const index = indexGraph(graph);
  const out = new Map<OperationKey, OperationDescriptorData>();
  for (const contract of model.operations.values()) {
    if (!contract.names[target]) continue;
    out.set(contract.key, descriptorOf(contract, graph, { index, target, transport: model.transport }));
  }
  return out;
}

/** The module-private descriptor constant of an operation (design 4.7): `_OP_<SCREAMING(canonical.full)>`. One spelling for every pack that names it. */
/**
 * A cursor list the emitted mechanics tests can walk over two scripted pages: the cursor travels in the query,
 * and both the items and the next cursor sit at named paths. A loose cursor (next []) is read from shared key
 * tables at run time, so a scripted page cannot be built from the descriptor alone. One rule for all packs.
 */
export function walkableCursorList(descriptor: OperationDescriptorData): boolean {
  const page = descriptor.page;
  return page?.step.kind === "cursor" && page.step.param.in === "query" && page.items.length > 0 && page.step.next.length > 0;
}

export function descriptorConstName(canonicalFull: string): string {
  return `_OP_${screaming(words(canonicalFull))}`;
}
