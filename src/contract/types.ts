/**
 * The contract: what the spec says, as the check engine reads it. Types only.
 *
 * The raw SourceDocument decides every schema question; the ApiGraph is used to find
 * things (operations, parameters, security, pointers). Nothing here names the client
 * model: `contract` never imports `src/client`.
 */
import type { OperationKey } from "../match/key.js";
import type { RouteMatch } from "../match/route.js";
import type { ApiGraph, AuthSchemeDecl, GraphIndex, MediaKind, OperationNode, ParamDecl, ParamStyle, SchemeId, StatusKey } from "../graph/types.js";
import type { Dialect, Digest, SourceDocument } from "../source/document.js";
import type { JsonPointer } from "../source/pointers.js";
import type { JsonValue } from "../source/json.js";

export type Direction = "request" | "response";

/**
 * safe: GET, HEAD, OPTIONS without a side-effect word. idempotent: PUT. destructive: DELETE.
 * unsafe: everything else.
 * This is the wire-level class the admission function reads. PR 3 has a second, client-side
 * vocabulary (`Safety.class` in src/client/model.ts: read, write, destructive, money). The
 * side-effect word lists are the ones in src/client/safety.ts; they are not copied.
 */
export type SafetyClass = "safe" | "idempotent" | "unsafe" | "destructive";

export interface SchemaIssue {
  /** RFC 6901 pointer into the judged value, "" for the root. */
  instancePath: string;
  /** Where in the document the failing keyword is. */
  schemaPointer: JsonPointer;
  /** "required", "type", "enum", "additionalProperties", "format", ... */
  keyword: string;
  message: string;
  /** { missingProperty: "email" }, { allowedValues: [...] } */
  params?: Readonly<Record<string, JsonValue>>;
}

export interface SchemaHandle {
  /** The pointer of the schema itself: `Use.origin` of the graph fact, never the fact's pointer plus "/schema". */
  readonly pointer: JsonPointer;
  /** Compiled on first use, memoized per (pointer, direction). Never inlines a $ref. */
  validate(value: unknown, direction: Direction): SchemaIssue[];
  /** The raw node with a top-level $ref followed. For the generator and the serializer, never for judging. */
  node(): Readonly<Record<string, unknown>>;
}

export interface ContractParam {
  /** in, wire, required, style, pointer (PR 3). */
  readonly decl: ParamDecl;
  /**
   * A `{name}` in the path that the spec never declares gets a synthesized ParamDecl whose
   * pointer is the path item. Its handle validates as a plain string and has no raw schema.
   */
  readonly schema: SchemaHandle;
  /** Read from the raw parameter node: the graph does not carry it. */
  readonly allowReserved: boolean;
  /** Read from the raw parameter node: the graph does not carry it. */
  readonly allowEmptyValue: boolean;
  /** Set when the parameter uses `content` instead of `schema` (a JSON-encoded query value). */
  readonly contentMediaType?: string;
}

export interface PartEncoding {
  contentType?: string;
  style?: ParamStyle["style"];
  explode?: boolean;
}

export interface ContractMedia {
  readonly mediaType: string;
  readonly kind: MediaKind;
  /** Absent when the media object has no schema (`MediaBody.type` is undefined): nothing to judge. */
  readonly schema?: SchemaHandle;
  /** Read from the raw media object: the graph does not carry it. */
  readonly encoding?: Readonly<Record<string, PartEncoding>>;
  readonly examples: readonly JsonValue[];
  readonly pointer: JsonPointer;
}

/** Response links are not in the graph; they are read from the raw response node. */
export interface ContractLink {
  readonly name: string;
  readonly target: OperationKey;
  /** Target input name to runtime expression ("$response.body#/id", "$response.header.Location"). */
  readonly parameters: Readonly<Record<string, string>>;
  readonly requestBody?: string;
  readonly pointer: JsonPointer;
}

export interface ContractResponseHeader {
  wire: string;
  required: boolean;
  schema?: SchemaHandle;
}

export interface ContractResponse {
  /** From `ResponseUse.status`: a PR 3 ResponseDecl has no status, one decl serves every use of a component response. */
  readonly status: StatusKey;
  readonly headers: readonly ContractResponseHeader[];
  readonly media: readonly ContractMedia[];
  readonly links: readonly ContractLink[];
  /** `ResponseDecl.pointer`: the response object with a $ref followed. Read the response here. */
  readonly pointer: JsonPointer;
  /**
   * `ResponseUse.pointer`: the entry under the operation (".../responses/404"), which may be a raw $ref.
   * Added to DESIGN 3.1: it is where the operation declares the status.
   */
  readonly usePointer: JsonPointer;
}

/**
 * One AND group. An operation's security is an OR of these; [] means no credential is required.
 * `id` is `AuthRequirementUse.schemes[].scheme` in the graph.
 */
export interface SecurityAlternative {
  readonly schemes: readonly { id: SchemeId; decl: AuthSchemeDecl; scopes: readonly string[] }[];
}

export interface ContractBody {
  readonly required: boolean;
  readonly media: readonly ContractMedia[];
}

export interface ContractOperation {
  readonly key: OperationKey;
  readonly node: OperationNode;
  readonly safety: SafetyClass;
  /** Only what `OperationNode.params` holds: a declared Accept, Content-Type or Authorization header is not in it. */
  readonly params: readonly ContractParam[];
  readonly body?: ContractBody;
  readonly responses: readonly ContractResponse[];
  readonly security: readonly SecurityAlternative[];
}

export interface ContractStats {
  operationsBuilt: number;
  validatorsCompiled: number;
  compileMs: number;
}

export interface Contract {
  /** SourceDocument.digest */
  readonly digest: Digest;
  readonly dialect: Dialect;
  readonly doc: SourceDocument;
  readonly graph: ApiGraph;
  readonly index: GraphIndex;
  /** Path prefixes of the declared servers ("/v1", "/api/v2"). The rule is the one behind `specView(graph).basePaths`. */
  readonly basePaths: readonly string[];
  /** Document order. */
  keys(): readonly OperationKey[];
  /** Built on first access, memoized. */
  operation(key: OperationKey): ContractOperation | undefined;
  /** compileRoutes over (route.method, route.path) with basePaths. The value is the OperationKey. */
  route(method: string, rawPath: string): RouteMatch<OperationKey>;
  stats(): ContractStats;
}

export interface ContractOptions {
  /** "assert": a value that breaks a known format is an issue. "annotate": formats are not checked. Default "assert". */
  formats?: "assert" | "annotate";
  /** Operation ids or keys whose GET has a side effect (config: lockstep.yaml safety). */
  sideEffectGets?: readonly string[];
}

/** Why `openContract` refuses a document. PR 3 `openApi` does not refuse GraphQL, so the contract checks the dialect itself. */
export type ContractRefusedReason = "graphql" | "not-openapi" | "no-operations";

/* ------------------------------------------------------------ validators */

export interface ValidatorPool {
  handle(pointer: JsonPointer): SchemaHandle;
  compiled(): number;
}

/* ---------------------------------------------------------------- params */

export interface EncodedParam {
  pathSegment?: string;
  query?: Array<[name: string, value: string]>;
  header?: string;
  cookie?: string;
}

export type DecodedParam =
  | { ok: true; present: boolean; value: unknown }
  | { ok: false; reason: "style" | "malformed"; detail: string };

export interface EncodedBody {
  contentType: string;
  bytes: Uint8Array;
}

export interface DecodedPart {
  name: string;
  filename?: string;
  contentType?: string;
  bytes: number;
}

export type DecodedBody =
  | { ok: true; media: ContractMedia; value: unknown; parts?: DecodedPart[] }
  | { ok: false; reason: "no-content-type" | "undeclared-media" | "malformed"; detail: string };

/* -------------------------------------------------------------- security */

export interface CredentialPlacement {
  in: "header" | "query" | "cookie";
  name: string;
  scheme?: "bearer" | "basic";
}

export type SecurityReading =
  | { satisfied: true; alternative: SecurityAlternative; found: CredentialPlacement[] }
  | { satisfied: false; missing: CredentialPlacement[]; misplaced: Array<{ expected: CredentialPlacement; found: CredentialPlacement }> };

/* ------------------------------------------------------------- responses */

export interface PickedResponse {
  response?: ContractResponse;
  via: "exact" | "range" | "default" | "none";
}

/* ----------------------------------------------------------------- links */

export type ExpressionValue = { ok: true; value: JsonValue } | { ok: false; reason: string };
