import type { OperationKey } from "../match/key.js";
import type { Confidence } from "../findings/types.js";
import type { Digest, Dialect, SourceFile } from "../source/document.js";
import type { JsonPointer } from "../source/pointers.js";
import type { JsonValue } from "../source/json.js";
import type { NodeCursor } from "../source/cursor.js";
import type { HttpMethod, WebhookSignature, BodyEncoding } from "../ir.js";
import type { Diagnostic } from "./diagnostics.js";

/**
 * ApiGraph: what the spec says, with a pointer on every fact and a source on
 * every fact that was not written down. Refs are refs. Nothing in it is a name
 * a customer will type (design-pr3 2.2 and 3.2).
 *
 * The graph is keyed by the kernel `OperationKey` in PR 1's spelling, the one
 * `surfaceOperationKeys` (src/surface/manifest.ts) gives: `operationKey(method,
 * path)` with the path's query and fragment removed, and "#<operationId>"
 * appended only when two operations share that key. A literal query the spec
 * writes in a path (`/v1/messages?beta=true`) lives in `dispatch` and
 * `variant`, never in the key, and nothing builds a request from the key.
 */

export const GRAPH_FORMAT = "lockstep.graph/2" as const;

/** "c:Customer" for components. "i:<breadcrumb>" for inline shapes, see the breadcrumb grammar below. */
export type TypeId = string & { readonly __brand: "TypeId" };
/** "c:NotFound" for components/responses. "i:<OperationKey>#<status>" for inline responses. */
export type ResponseId = string & { readonly __brand: "ResponseId" };
/** The key in components.securitySchemes. "inferred:header" for the inferred header key. */
export type SchemeId = string;
/** A path into a JSON value: ["data", "items"]. Never a "$.a.b" string. */
export type ValuePath = readonly (string | number)[];

export type FactSource = "declared" | "owner-hint" | "inferred";
/** One thing the graph states that an emitter will act on. `pointer` is where it was read or what it was inferred from. */
export interface Fact<T> { readonly value: T; readonly source: FactSource; readonly confidence: Confidence; readonly pointer: JsonPointer; readonly why?: string }

export interface Doc { title?: string; summary?: string; description?: string; externalDocs?: string }
export interface Deprecation { message?: string; pointer: JsonPointer }

export interface StringConstraints { minLength?: number; maxLength?: number; pattern?: string }
export interface NumberConstraints { minimum?: number; maximum?: number; exclusiveMinimum?: number; exclusiveMaximum?: number; multipleOf?: number }
export interface ArrayConstraints { minItems?: number; maxItems?: number; uniqueItems?: true }

export type Scalar =
  | { kind: "string"; format?: string; constraints?: StringConstraints }
  | { kind: "integer"; format: "int32" | "int64" | "unix-time" | "unspecified"; constraints?: NumberConstraints }
  /** `format` as written: float, double and decimal, and also int32, int64 and others some specs write on a number (v1 kept them; example synthesis reads them). */
  | { kind: "number"; format?: string; constraints?: NumberConstraints }
  | { kind: "boolean" }
  | { kind: "literal"; value: string | number | boolean }
  | { kind: "binary"; media?: string }
  | { kind: "null" }
  | { kind: "unknown"; reason?: string };

/** A reference to a decl. Nullability is a fact of the use. `origin` is the pointer of the use site. */
export interface TypeRef { readonly id: TypeId; readonly nullable: boolean; readonly origin: JsonPointer }
/** A scalar written at the use site. Scalars are never interned. */
export interface ScalarUse { readonly scalar: Scalar; readonly nullable: boolean; readonly origin: JsonPointer;
  readonly default?: JsonValue; readonly examples?: readonly JsonValue[] }
export type Use = TypeRef | ScalarUse;
export function isTypeRef(use: Use): use is TypeRef {
  return "id" in use;
}

export interface Field {
  readonly wire: string;
  readonly type: Use;
  readonly required: boolean;
  readonly access: "readWrite" | "readOnly" | "writeOnly";
  readonly default?: JsonValue;
  readonly examples?: readonly JsonValue[];
  readonly doc?: Doc;
  readonly deprecated?: Deprecation;
  readonly pointer: JsonPointer;
}

/** A discriminator: the tag property and the decl each tag value names. */
export interface TagMapping { readonly property: string; readonly mapping: Readonly<Record<string, TypeId>> }

export type Shape =
  | { kind: "object"; fields: readonly Field[]; extra: "closed" | "open" | { values: Use };
      /** `anyOf: [{required:[a]},{required:[b]}]` beside properties: at least one group must be present. */
      requiredOneOf?: readonly (readonly string[])[];
      /** Required names with no property beside them: on an open object, keys that must be present with any value. */
      requiredUndeclared?: readonly string[];
      /** A discriminator written on the object itself: a polymorphic base whose subtypes extend it with allOf. */
      discriminator?: TagMapping }
  | { kind: "map"; values: Use; keys?: { pattern?: string; enum?: readonly string[] } }
  | { kind: "array"; items: Use; constraints?: ArrayConstraints }
  | { kind: "tuple"; prefix: readonly Use[]; rest?: Use }
  | { kind: "enum"; base: "string" | "integer" | "number"; values: readonly (string | number)[];
      /** True when the spec says more values may appear (x-extensible-enum, anyOf [enum, string]). */
      open: boolean; deprecatedValues?: readonly (string | number)[];
      /** The format written beside a string or number enum (Box writes date-time on string enums). */
      format?: string }
  | { kind: "union"; variants: readonly Use[]; mode: "oneOf" | "anyOf" | "typeArray"; discriminator?: TagMapping }
  | { kind: "scalar"; scalar: Scalar }               // a component that is a scalar ("Email", "Money")
  | { kind: "alias"; target: Use };                  // a component that is only a ref to another component

export interface NameHint {
  /** Component name as authored, when the decl is a component. */
  readonly authored?: string;
  /** Inline shapes: the operation that owns the site, the role of the site and the property words under it. */
  readonly owner?: OperationKey;
  readonly role?: "request" | "response" | "error" | "param" | "event" | "component";
  readonly words: readonly string[];
}
export interface TypeHints { name?: Fact<string> }

export interface TypeDecl {
  readonly id: TypeId;
  readonly origin: "component" | "inline";
  readonly hint: NameHint;
  readonly shape: Shape;
  /** A component that is itself nullable (GitHub's nullable-* components). */
  readonly nullable: boolean;
  readonly doc?: Doc;
  readonly examples?: readonly JsonValue[];
  readonly default?: JsonValue;
  readonly deprecated?: Deprecation;
  readonly hints?: TypeHints;
  readonly pointer: JsonPointer;
  /** Hash of the shape with children named by id. Equal for two inline shapes that say the same thing. */
  readonly structural: Digest;
  /** Inline only: the first decl (by id order) with the same `structural` and the same last hint word. Absent on that decl itself. */
  readonly sameAs?: TypeId;
}

export type ParamLocation = "path" | "query" | "header" | "cookie";
export interface ParamStyle { style: "simple" | "form" | "spaceDelimited" | "pipeDelimited" | "deepObject" | "label" | "matrix" | "tsv"; explode: boolean }
export interface ParamDecl {
  readonly in: ParamLocation;
  readonly wire: string;
  readonly type: Use;
  readonly required: boolean;
  readonly style: ParamStyle;
  readonly doc?: Doc;
  readonly deprecated?: Deprecation;
  readonly default?: JsonValue;
  readonly examples?: readonly JsonValue[];
  readonly pointer: JsonPointer;
}

export type MediaKind = "json" | "form" | "multipart" | "bytes" | "text" | "sse" | "jsonl" | "other";
export interface MediaBody { readonly mediaType: string; readonly kind: MediaKind; readonly type?: Use;
  readonly examples?: readonly JsonValue[]; readonly pointer: JsonPointer }
export interface HeaderDecl { readonly wire: string; readonly type: Use; readonly required: boolean; readonly pointer: JsonPointer }
export interface ResponseDecl {
  readonly id: ResponseId;
  readonly description?: string;
  readonly headers: readonly HeaderDecl[];
  readonly content: readonly MediaBody[];
  readonly pointer: JsonPointer;
}
export type StatusKey = number | "1XX" | "2XX" | "3XX" | "4XX" | "5XX" | "default";
export interface ResponseUse { readonly status: StatusKey; readonly response: ResponseId; readonly pointer: JsonPointer }
export interface ResponseTable { readonly byId: ReadonlyMap<ResponseId, ResponseDecl> }

/** An error body shape shared by many operations: decided once, referenced by id. */
export type ErrorTypeId = string & { readonly __brand: "ErrorTypeId" };
export interface ErrorTypeDecl { readonly id: ErrorTypeId; readonly body: Use;
  /** Where the code, message and param live in the body, when they can be found. */
  readonly code?: Fact<ValuePath>; readonly message?: Fact<ValuePath>; readonly param?: Fact<ValuePath> }
export interface ErrorCase { readonly status: StatusKey; readonly response: ResponseId; readonly errorType?: ErrorTypeId }

export interface ParamSlot { readonly in: "query" | "body" | "header" | "graphqlVariable"; readonly name: string }
export type PaginationScheme =
  /** Done when nextPath is null or empty, or donePath says so. `nextPath: []` means the response names no
   *  cursor field: the runtime looks the next cursor up by key (v1 paged these; confidence is low). */
  | { kind: "cursor"; in: ParamSlot; nextPath: ValuePath; donePath?: ValuePath }
  | { kind: "afterId"; in: ParamSlot; idPath: ValuePath; hasMorePath: ValuePath }      // Stripe starting_after + has_more
  | { kind: "page"; in: ParamSlot; start: 0 | 1;
      terminal: { currentPath: ValuePath; totalPagesPath: ValuePath } | { totalPagesPath: ValuePath } | "emptyPage";
      /** The response field that names the next page number: null, absent or the page just sent ends the list,
       *  and the first request sends `start` (the legacy pager did). Absent: the number counts up from `start`. */
      nextPath?: ValuePath }
  | { kind: "offset"; in: ParamSlot; totalPath?: ValuePath }
  | { kind: "linkHeader"; rel: "next" }                                                // RFC 8288, GitHub
  | { kind: "nextUrl"; nextPath: ValuePath; sameOrigin: true };                        // a client refuses a next URL on another origin
export interface PaginationFact {
  readonly scheme: PaginationScheme;
  readonly itemsPath: ValuePath;                       // [] means the body is the array
  readonly limit?: ParamSlot;
}

export type AuthSchemeDecl =
  | { kind: "bearer"; format?: string }
  | { kind: "basic" }
  | { kind: "apiKey"; in: "header" | "query" | "cookie"; name: string }
  | { kind: "oauth2"; flows: Readonly<Record<string, { tokenUrl?: string; authorizationUrl?: string; scopes: Readonly<Record<string, string>> }>> }
  | { kind: "openIdConnect"; url: string }
  | { kind: "inferredHeaderKey"; name: string }        // today's __lockstep_inferred_header, now a kind
  | { kind: "unsupported"; raw: string };
export interface AuthRequirementUse { readonly schemes: readonly { scheme: SchemeId; scopes: readonly string[] }[] }   // AND
export interface AuthModel {
  readonly schemes: ReadonlyMap<SchemeId, AuthSchemeDecl & { pointer: JsonPointer }>;
  /** OR of AND. [] means the API declares no requirement. */
  readonly default: readonly AuthRequirementUse[];
  /** How `default` was reached: the root `security`, the first usable declared scheme, or the inferred header. */
  readonly defaultSource: FactSource;
}
export interface OperationAuth { readonly requirements: readonly AuthRequirementUse[]; readonly inherited: boolean;
  /** Set when none of the operation's own alternatives can be sent and `requirements` is a fallback. */
  readonly degraded?: string }

export interface StreamSpec { readonly framing: "sse" | "jsonl"; readonly event?: Use; readonly alsoJson: boolean; readonly terminator?: string }
/** A status class written as a range. */
export type StatusRange = Exclude<Extract<StatusKey, string>, "default">;
/** The retry statuses an owner declared for one operation (`x-speakeasy-retries`). */
export interface RetryHint {
  /** Exact status codes. */
  readonly statuses: number[];
  /** Status classes written as ranges (`5XX`). */
  readonly ranges: StatusRange[];
  readonly connectionErrors?: boolean;
}
export interface RetryFacts {
  readonly safe: boolean;                              // GET, HEAD, QUERY
  readonly idempotent: boolean;                        // safe, PUT, DELETE
  /** A header parameter the spec declares for idempotency, with where it was declared. */
  readonly idempotencyHeader?: Fact<string>;
  readonly retryAfter?: Fact<"header">;                // a declared Retry-After response header
  /** The retries the owner declared for another SDK generator. Input to the retry policy, not a policy. */
  readonly ownerHint?: Fact<RetryHint>;
}
export type OperationKind = import("../ir.js").OperationKind;

export interface OperationHints {
  /** Resource chain and method the owner declared, already normalized to words. */
  readonly group?: Fact<readonly string[]>;
  readonly method?: Fact<string>;
  /** `x-lockstep-name` as written ("emails.send" or "send"). Kept apart: it outranks vendor hints. */
  readonly lockstepName?: Fact<string>;
  readonly codeSamples?: readonly { lang: string; label?: string; source: string; pointer: JsonPointer }[];
  readonly vendor?: "fern" | "speakeasy" | "stainless";
  /**
   * The legacy IR's singular for `group` (graphFromLegacyIr only, beside the declared group): its front end
   * derived it from the entity, so it cannot be read back from the plural ("search", not "searche").
   */
  readonly singular?: Fact<string>;
}

export interface OperationNode {
  /** PR 1's key: method and path without query or fragment, "#<operationId>" only when two operations share it. */
  readonly key: OperationKey;
  readonly operationId?: { readonly value: string; readonly authored: boolean };
  /** What goes on the wire. `path` has no query string and no fragment. */
  readonly route: { readonly method: HttpMethod; readonly path: string };
  readonly kind: Fact<OperationKind>;
  readonly params: readonly ParamDecl[];
  /** Constants every surface sends and no caller passes (one-value required params, `?beta=true` in the path string). */
  readonly dispatch?: { readonly query?: Readonly<Record<string, string>>; readonly headers?: Readonly<Record<string, string>> };
  readonly body?: { readonly required: boolean; readonly media: readonly MediaBody[];
    /** Index into `media` of the one generated clients send. Absent when no declared media type can be sent. */
    readonly chosen?: number; readonly encoding?: BodyEncoding };
  readonly responses: readonly ResponseUse[];
  readonly success?: { readonly status: number; readonly response: ResponseId; readonly media?: MediaKind;
    /** The exact media type when it is a versioned vendor JSON type. */
    readonly mediaType?: string; readonly empty: boolean };
  readonly errors: readonly ErrorCase[];
  readonly stream?: StreamSpec;
  readonly pagination?: Fact<PaginationFact>;
  readonly auth: OperationAuth;
  readonly retry: RetryFacts;
  /** Input to naming. Not a name. */
  readonly grouping: { readonly tags: readonly string[]; readonly hints?: OperationHints };
  /** A twin selected by a literal query in its path string (`?beta=true`): the operation it is a variant of, and the variant's name. */
  readonly variant?: { readonly of: OperationKey; readonly name: string };
  readonly graphql?: { readonly document: string; readonly field: string };
  readonly doc?: Doc;
  readonly successDescription?: string;
  readonly deprecated?: Deprecation;
  readonly pointer: JsonPointer;
}

export interface EventDelivery { readonly name: string; readonly method: HttpMethod; readonly body: Use;
  readonly source: "webhooks" | "callback"; readonly doc?: Doc; readonly pointer: JsonPointer }
export interface EventCatalog { readonly deliveries: readonly EventDelivery[];
  /** From lockstep.yaml through LowerOptions. Never guessed. */
  readonly signature?: WebhookSignature }

export interface ServerDecl { readonly url: string; readonly description?: string;
  readonly variables?: Readonly<Record<string, { default: string; enum?: readonly string[] }>>; readonly pointer: JsonPointer }

export interface ApiGraph {
  readonly format: typeof GRAPH_FORMAT;
  readonly api: { readonly title: string; readonly version: string; readonly description?: string;
    readonly servers: readonly ServerDecl[]; /** The base URL generated clients default to (today's baseUrlFromDoc). */ readonly baseUrl: string };
  readonly source: { readonly digest: Digest; readonly dialect: Dialect; readonly specVersion: string;
    readonly inputBytes: number; readonly paths: number; readonly declaredOperations: number; readonly files: readonly SourceFile[] };
  readonly types: ReadonlyMap<TypeId, TypeDecl>;
  readonly operations: ReadonlyMap<OperationKey, OperationNode>;       // in document order
  readonly responses: ResponseTable;
  readonly errorTypes: ReadonlyMap<ErrorTypeId, ErrorTypeDecl>;
  readonly auth: AuthModel;
  readonly events: EventCatalog;
  readonly diagnostics: readonly Diagnostic[];
}

/*
 * Breadcrumb grammar for inline ids. `i:` then the owner, then the path of
 * property and structural steps from the owner's site to the shape:
 *
 *   inline id   := "i:" owner "/" step ("/" step)*
 *   owner       := OperationKey | "c:" componentName | "r:" responseComponentName | "p:" parameterComponentName | "e:" eventName
 *   first step  := "body" | "body@" mediaType          (request body; the media type only when it is not the chosen one)
 *                | "res." status | "res." status "@" mediaType
 *                | "param." location "." wireName | "header." status "." wireName | "event"
 *   later step  := "p." propertyName | "items" | "values" | "prefix." n | "oneOf." n | "anyOf." n | "allOf"
 *
 * "/", "~" and "." inside a name are escaped the JSON pointer way plus "." as
 * "~2". The id depends only on where the shape sits, so adding an operation or
 * reordering the file never renames an existing inline shape.
 */

/* ------------------------------------------------------------------------
 * Declared here ahead of their implementations (design-pr3 3.3 and 3.5), so
 * the lowering, semantics and index stages can be built against one contract.
 * `schema.ts` implements TypeTable (createTypeTable) and `index.ts` implements
 * GraphIndex (indexGraph); both re-export these types.
 * --------------------------------------------------------------------- */

/** Where a schema is used, as the type table names inline shapes from it. */
export interface TypeSite { owner: string; steps: readonly string[]; role: NameHint["role"]; words: readonly string[] }

export interface TypeTable {
  /** Registers every component id before any shape is lowered, so cycles need no `seen` set. */
  declareComponents(): void;
  /** Lowers the schema at `cursor` used at `site`. Returns a TypeRef for composites, a ScalarUse for scalars. */
  use(cursor: NodeCursor, site: TypeSite): Use;
  /** After all uses: fills `structural` and `sameAs`, then freezes. */
  finish(): ReadonlyMap<TypeId, TypeDecl>;
  readonly diagnostics: Diagnostic[];
}

export interface UseSite { operation?: OperationKey; component?: TypeId; location: "request" | "response" | "error" | "param" | "event" | "type"; pointer: JsonPointer }

/**
 * A use with its aliases followed. `decl` is the decl reached (absent for a
 * scalar written at the use, or a ref to no decl); `scalar` is set when what is
 * reached is a scalar (a ScalarUse, an alias to one, or a decl of shape scalar);
 * `nullable` is true when the use or any alias on the way is.
 */
export interface Resolved { decl?: TypeDecl; scalar?: Scalar; nullable: boolean }

export interface GraphIndex {
  readonly graph: ApiGraph;
  op(key: OperationKey): OperationNode;                       // throws on an unknown key
  type(id: TypeId): TypeDecl;
  /** Follows alias decls. The one resolver. */
  resolve(use: Use): Resolved;
  response(id: ResponseId): ResponseDecl;
  /** Reverse edges. Replaces the substring attribution at impact.ts:209-210. */
  usesOf(id: TypeId): readonly UseSite[];
  /** Every decl reachable from `id`, itself included. Tarjan once, memoized per strongly connected component. */
  closure(id: TypeId): ReadonlySet<TypeId>;
  requestClosure(key: OperationKey): ReadonlySet<TypeId>;
  responseClosure(key: OperationKey): ReadonlySet<TypeId>;
  /** Operations whose request or response closure holds `id`. */
  operationsUsing(id: TypeId): readonly OperationKey[];
  /** Decls that sit on a cycle (Go needs pointers there). */
  recursive(id: TypeId): boolean;
  byOperationId(id: string): OperationNode | undefined;
}
