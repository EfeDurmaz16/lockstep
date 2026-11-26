export type HttpMethod = "get" | "post" | "put" | "patch" | "delete" | "query";

/** The methods the compiler models. Every scan of an OpenAPI path item reads this list, not its own copy. */
export const HTTP_METHODS: HttpMethod[] = ["get", "post", "put", "patch", "delete", "query"];

/** Methods that create nothing, so a generated client never sends an idempotency key on one. */
export const SAFE_METHODS = ["GET", "QUERY"] as const;

/** The one wire spelling a generated transport writes the key under, whatever casing the caller used. */
export const IDEMPOTENCY_HEADER = "idempotency-key";

/**
 * The one rule for a success answer that carries no body: a 204 or a 205, or a write whose success declares no
 * content. A GET whose success declares no content is a read the spec did not describe, so it carries a body of
 * unknown type. The planner, the reference server, the docs and the surface gate all read this rule.
 */
export function successAnswersNothing(method: string, status: number | undefined, declaresNoContent: boolean): boolean {
  if (status === 204 || status === 205) return true;
  return declaresNoContent && method.toLowerCase() !== "get";
}

/** `successAnswersNothing` for an IR operation. */
export function operationAnswersNothing(op: Pick<Operation, "method" | "successStatus" | "successEmpty">): boolean {
  return successAnswersNothing(op.method, op.successStatus, op.successEmpty === true);
}

/** How a request body is serialized on the wire. `json` is the default; `form` is application/x-www-form-urlencoded; `multipart` is multipart/form-data. */
export type BodyEncoding = "json" | "form" | "multipart";

/**
 * The one request-body decision every emitter and the reference server read.
 * Maps an OpenAPI content-type to the encoding a generated transport can send.
 * Anything absent here (application/octet-stream and friends) is refused
 * into `ir.omitted` rather than sent as JSON, because a silent wrong Content-Type
 * is the fidelity bug this table exists to stop.
 */
export function bodyEncodingForContentType(contentType: string): BodyEncoding | undefined {
  const base = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  if (base === "application/json" || base.endsWith("+json")) return "json";
  if (base === "application/x-www-form-urlencoded") return "form";
  if (base === "multipart/form-data") return "multipart";
  return undefined;
}

export type OperationKind =
  | "list"
  | "get"
  | "create"
  | "update"
  | "delete"
  | "action";

export interface Discriminator {
  property: string;
  mapping: Record<string, string>;
}

export type Schema =
  | {
      kind: "string";
      enum?: string[];
      format?: string;
      nullable: boolean;
    }
  | { kind: "number"; format?: string; nullable: boolean }
  | { kind: "integer"; nullable: boolean }
  | { kind: "boolean"; nullable: boolean }
  | { kind: "array"; items: Schema; nullable: boolean }
  | {
      kind: "object";
      name?: string;
      properties: Record<string, Schema>;
      /** Spec prose for a property, by property name. Emitted as the field's doc comment. */
      descriptions?: Record<string, string>;
      required: string[];
      additional: boolean;
      nullable: boolean;
      discriminator?: Discriminator;
    }
  | {
      kind: "union";
      variants: Schema[];
      nullable: boolean;
      discriminator?: Discriminator;
    }
  | { kind: "ref"; name: string; nullable?: boolean }
  | { kind: "any" };

export interface Param {
  name: string;
  schema: Schema;
  required: boolean;
  description?: string;
  example?: string | number | boolean;
  default?: string | number | boolean;
  /**
   * The declared array serialization when it is not one key per item. Recorded
   * so a transport can honor it; until one does, parse also names it in
   * `ApiIR.degraded`.
   */
  arrayFormat?: ArrayFormat;
}

export type PaginationStyle = "cursor" | "page" | "offset";

export interface Pagination {
  style: PaginationStyle;
  param: string;
  /** Where the declared continuation parameter is carried. Absent means query for older IR. */
  location?: "query" | "body";
  limitParam?: string;
  itemsPath?: string;
  cursorPath?: string;
  /** Exact response paths for a declared page-number terminal condition. Both are required. */
  currentPagePath?: string;
  totalPagesPath?: string;
}

/**
 * The one thing a GraphQL operation carries that REST does not: the request is a
 * document, not a route. The wire body is `{ query: document, variables }` where
 * `variables` is `Operation.body`, and the payload sits at `data[field]` while
 * `Operation.success` describes the payload alone. Absent on OpenAPI operations.
 */
export interface GraphqlTransport {
  document: string;
  field: string;
}

export interface Operation {
  id: string;
  /** False when parse invented the id because the spec omitted operationId. */
  idAuthored?: boolean;
  name: string;
  /**
   * `x-lockstep-name` from the spec: the surface name the API owner chose.
   * `emails.send` sets the resource path and the method; a bare `send` sets
   * the method only. Read by the naming engine, below a lockfile pin and
   * `names:` in lockstep.yaml.
   */
  nameOverride?: string;
  kind: OperationKind;
  method: HttpMethod;
  path: string;
  pathParams: Param[];
  queryParams: Param[];
  headerParams: Param[];
  cookieParams: Param[];
  /** Required params whose schema admits exactly one value. They identify the
   *  operation on the wire, so every surface sends them and no caller passes
   *  them. They are kept out of the param lists: a constant is not an input. */
  dispatch?: { query?: Record<string, string>; headers?: Record<string, string> };
  body?: Schema;
  /** Whether the caller must supply a request body. False when no body exists. */
  bodyRequired: boolean;
  /** Wire serialization for `body`. Absent means `json`. Read by every emitter and the reference server. */
  bodyEncoding?: BodyEncoding;
  success: Schema;
  successStatus: number;
  /**
   * The exact media type of the success response when the spec declares a versioned
   * vendor JSON type (e.g. `application/vnd.atlas.2023-01-01+json`) instead of plain
   * `application/json`. Emitted verbatim in the Accept header. Absent means bare JSON.
   */
  successMediaType?: string;
  /**
   * True when the success response declares no content under a status that could carry one
   * (a 200 with no `content`). Typed clients return nothing for it. A 204 needs no flag.
   */
  successEmpty?: boolean;
  destructive: boolean;
  idempotent: boolean;
  summary?: string;
  description?: string;
  successDescription?: string;
  deprecated?: boolean;
  errorStatuses: number[];
  /**
   * Declared error response bodies, keyed by the status code as the spec writes it
   * (`402`, `4XX`, `default`). Separate from `errorStatuses`, which is the status list a
   * reference server and the impact pass read; this is the shape a caller catches.
   */
  errorBodies?: Record<string, Schema>;
  pagination?: Pagination;
  stream?: boolean;
  /**
   * The schema of one event when a success response declares `text/event-stream` with a
   * schema. Kept apart from `success`: an operation that answers JSON or a stream (OpenAI
   * chat) has one schema for the JSON body and another for each event. Absent when the
   * stream declares no schema, so a typed client says `unknown` instead of guessing.
   */
  streamEvent?: Schema;
  /**
   * The success response declares a JSON body beside its event stream (OpenAI's chat
   * completions): the operation answers JSON unless the caller asks for the stream.
   * Set only together with `stream`.
   */
  streamJson?: boolean;
  graphql?: GraphqlTransport;
  /**
   * Effective security alternatives after applying OpenAPI operation override
   * or global inheritance. The outer array is OR; schemes inside one
   * alternative are AND. An empty array means this operation requires no auth.
   */
  authRequirements?: AuthRequirement[];
  /**
   * True when none of the operation's own security alternatives can be sent and
   * `authRequirements` is a fallback (the API default, or the first declared
   * scheme). The credential may be the wrong one; do not count this operation
   * as proof that the kit authenticates the way the spec says.
   */
  authDegraded?: true;
  /** Present when this operation is a named variant of another (a beta twin of a GA route). */
  variant?: OperationVariant;
}

export interface Resource {
  name: string;
  singular: string;
  operations: Operation[];
}

/**
 * One inbound delivery declared under the OpenAPI 3.1 root `webhooks` map.
 * The customer receives this. It is not an `Operation` because nothing the
 * compiler does with an operation is correct here: there is no client method
 * to call, no CLI verb to run, and no request to compare against the wire.
 */
export interface Webhook {
  name: string;
  method: HttpMethod;
  body: Schema;
  summary?: string;
  description?: string;
}

export type WebhookAlgorithm = "hmac-sha256" | "hmac-sha512";

/** How a delivery is signed. OpenAPI cannot say this, so `lockstep.yaml` does. */
export interface WebhookSignature {
  algorithm: WebhookAlgorithm;
  header: string;
  timestampHeader: string;
  /** Literal prefix the header value must carry, such as `sha256=`. */
  prefix?: string;
  /** Template over the signed bytes. Must name `{timestamp}` and `{body}`. */
  signedPayload: string;
  toleranceSeconds: number;
  /** Environment variable that holds the shared secret. Never the secret. */
  secretEnv: string;
}

export interface WebhookIR {
  events: Webhook[];
  signature?: WebhookSignature;
}

const WEBHOOK_ALGORITHMS: WebhookAlgorithm[] = ["hmac-sha256", "hmac-sha512"];

function requiredText(raw: Record<string, unknown>, key: string): string {
  const value = raw[key];
  if (typeof value !== "string" || !value.trim()) throw new Error(`webhooks.signature.${key} is required`);
  return value.trim();
}

/**
 * Reads a declared signature scheme. An unreadable field is an error, never a
 * default that would verify less than the customer asked for.
 */
export function webhookSignatureFrom(value: unknown): WebhookSignature | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("webhooks.signature must be a map");
  const raw = value as Record<string, unknown>;
  const algorithm = raw.algorithm === undefined ? "hmac-sha256" : raw.algorithm;
  if (typeof algorithm !== "string" || !WEBHOOK_ALGORITHMS.includes(algorithm as WebhookAlgorithm)) {
    throw new Error(`webhooks.signature.algorithm must be one of ${WEBHOOK_ALGORITHMS.join(", ")}`);
  }
  const header = requiredText(raw, "header");
  const timestampHeader = requiredText(raw, "timestampHeader");
  const secretEnv = requiredText(raw, "secretEnv");
  const signedPayload = raw.signedPayload === undefined ? "{timestamp}.{body}" : raw.signedPayload;
  if (typeof signedPayload !== "string" || !signedPayload.includes("{body}")) {
    throw new Error("webhooks.signature.signedPayload must name {body}");
  }
  if (!signedPayload.includes("{timestamp}")) {
    throw new Error(
      "webhooks.signature.signedPayload must name {timestamp}; a signature over the body alone replays forever",
    );
  }
  const tolerance = raw.toleranceSeconds === undefined ? 300 : raw.toleranceSeconds;
  if (typeof tolerance !== "number" || !Number.isInteger(tolerance) || tolerance <= 0) {
    throw new Error("webhooks.signature.toleranceSeconds must be a positive whole number of seconds");
  }
  const prefix = raw.prefix;
  if (prefix !== undefined && typeof prefix !== "string") throw new Error("webhooks.signature.prefix must be a string");
  return {
    algorithm: algorithm as WebhookAlgorithm,
    header,
    timestampHeader,
    ...(prefix ? { prefix } : {}),
    signedPayload,
    toleranceSeconds: tolerance,
    secretEnv,
  };
}

export type AuthKind = "none" | "bearer" | "basic" | "apiKey";

export type AuthIn = "header" | "query" | "cookie";

export interface AuthScheme {
  kind: AuthKind;
  in?: AuthIn;
  name?: string;
  scheme?: string;
}

/** One named security scheme inside an OpenAPI Security Requirement Object. */
export interface AuthRequirementScheme {
  /** The key in components.securitySchemes or Swagger securityDefinitions. */
  name: string;
  /** OAuth/OpenID scopes. Empty for apiKey, bearer, and basic schemes. */
  scopes: string[];
}

/**
 * One OpenAPI Security Requirement Object. Entries in `schemes` are ANDed.
 * Multiple `AuthRequirement` values are ORed. An empty `schemes` array is the
 * OpenAPI anonymous alternative (`{}`).
 */
export interface AuthRequirement {
  schemes: AuthRequirementScheme[];
}

/**
 * How much of the spec an omission costs.
 * `operation`: a declared operation or path item is not in the kit at all.
 * `degraded`: the operation or schema is in the kit, but part of what the spec
 *   says is not carried (a wider type, an auth scheme that is not sent, an
 *   array style the transport does not write).
 * `info`: a value constraint or a piece of metadata no generated surface reads.
 */
export type OmissionSeverity = "operation" | "degraded" | "info";

/**
 * One thing the spec declares that the compiler does not model. Parse records
 * every one so nothing is dropped in silence. `ApiIR.omitted` holds the
 * `operation` rows; `ApiIR.degraded` holds the rest.
 */
export interface Omission {
  /** The spec path the row belongs to, or the JSON pointer when it sits outside `paths`. */
  path: string;
  method?: string;
  reason: string;
  /** JSON pointer (RFC 6901, `#/...`) to the construct in the source document, after local `$ref` files are inlined. */
  pointer?: string;
  /** Stable machine name of the construct, such as `schema.prefixItems` or `auth.unknownScheme`. */
  construct?: string;
  /** Absent on rows written before severities existed; read as `operation`. */
  severity?: OmissionSeverity;
  /** Set on an aggregated row: how many times the construct occurs. `pointer` names the first. */
  count?: number;
}

/** A named variant of another operation: same method and wire path, told apart by a constant in the path's own query string. */
export interface OperationVariant {
  /** The id of the operation this one is a variant of. */
  of: string;
  /** The variant's name, read from the constant that selects it (`beta` for `?beta=true`). */
  name: string;
}

/** How a Swagger 2 `collectionFormat` or an OpenAPI 3 `style`/`explode` pair asks an array parameter to be written. Absent means one key per item. */
export type ArrayFormat = "csv" | "ssv" | "tsv" | "pipes";

export interface ApiIR {
  name: string;
  version: string;
  baseUrl: string;
  description?: string;
  auth: AuthKind;
  authScheme?: AuthScheme;
  /** Declared security schemes, keyed by their authored OpenAPI name. Operation requirements name these, so a probe can match a requirement to its token transport. */
  authSchemes?: Record<string, AuthScheme>;
  /** Global OpenAPI security alternatives. An empty array means no global auth requirement. */
  authRequirements?: AuthRequirement[];
  resources: Resource[];
  /** Inbound deliveries. Absent when the spec declares none. */
  webhooks?: WebhookIR;
  schemas: Record<string, Schema>;
  /** Declared operations and path items that are not in the kit. Present only when there are any. */
  omitted?: Omission[];
  /**
   * Constructs the spec declares that the kit carries with less fidelity, or
   * not at all, while the operation itself is kept. Severity `degraded` or
   * `info`. Present only when there are any.
   */
  degraded?: Omission[];
  source: {
    openapi: string;
    pathCount: number;
    operationCount: number;
  };
}

export function operationRouteRef(op: Operation): string {
  return `${op.method.toUpperCase()} ${op.path}`;
}

interface OperationIndex {
  operations: Operation[];
  canonical: Map<Operation, string>;
  byRef: Map<string, Operation[]>;
}

const OPERATION_INDEX = new WeakMap<ApiIR, OperationIndex>();

function addOperationRef(map: Map<string, Operation[]>, ref: string, op: Operation): void {
  const matches = map.get(ref) ?? [];
  if (!matches.includes(op)) matches.push(op);
  map.set(ref, matches);
}

function operationIndex(api: ApiIR): OperationIndex {
  const cached = OPERATION_INDEX.get(api);
  if (cached) return cached;
  const operations = api.resources.flatMap((resource) => resource.operations);
  const ids = new Map<string, Operation[]>();
  const routes = new Map<string, Operation[]>();
  for (const op of operations) {
    addOperationRef(ids, op.id, op);
    addOperationRef(routes, operationRouteRef(op), op);
  }
  const canonical = new Map<Operation, string>();
  const byRef = new Map<string, Operation[]>();
  const usedCanonical = new Set<string>();
  for (const op of operations) {
    const route = operationRouteRef(op);
    const idConflicts = (ids.get(op.id)?.length ?? 0) > 1 || (routes.get(op.id) ?? []).some((item) => item !== op);
    const routeConflicts =
      (routes.get(route)?.length ?? 0) > 1 || (ids.get(route) ?? []).some((item) => item !== op);
    let ref = !idConflicts ? op.id : !routeConflicts ? route : `route:${route}`;
    while (
      usedCanonical.has(ref) ||
      (ids.get(ref) ?? []).some((item) => item !== op) ||
      (routes.get(ref) ?? []).some((item) => item !== op)
    ) {
      ref = `route:${ref}`;
    }
    canonical.set(op, ref);
    usedCanonical.add(ref);
    addOperationRef(byRef, op.id, op);
    addOperationRef(byRef, route, op);
    addOperationRef(byRef, ref, op);
  }
  const index = { operations, canonical, byRef };
  OPERATION_INDEX.set(api, index);
  return index;
}

export function operationsOf(api: ApiIR): Operation[] {
  return operationIndex(api).operations;
}

export function operationRef(api: ApiIR, op: Operation): string {
  return operationIndex(api).canonical.get(op) ?? operationRouteRef(op);
}

export function operationForRef(api: ApiIR, ref: string): Operation {
  const matches = operationIndex(api).byRef.get(ref) ?? [];
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) throw new Error(`ambiguous operation ${ref}; use the canonical operation reference`);
  throw new Error(`unknown operation ${ref}`);
}

export function operationMatchesRef(api: ApiIR, op: Operation, ref: string): boolean {
  try {
    return operationForRef(api, ref) === op;
  } catch {
    return false;
  }
}

export function pathParamNames(op: Operation): string[] {
  return [...op.path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]!).filter(Boolean);
}

export function identityPathParam(op: Operation): string | undefined {
  return pathParamNames(op).at(-1);
}

export function schemaNullable(schema: Schema): boolean {
  if (schema.kind === "any") return false;
  if (schema.kind === "ref") return Boolean(schema.nullable);
  return schema.nullable;
}
