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
 * vocabulary (`Safety.class` in src/client/model.ts: read, write, destructive, money) with its own
 * word lists (destructive verbs, money words) in src/client/safety.ts. The contract never imports
 * src/client; the side-effect words that make a GET unsafe are SIDE_EFFECT_WORDS in doc.ts.
 */
export type WireSafety = "safe" | "idempotent" | "unsafe" | "destructive";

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
  /**
   * Added to DESIGN 3.1. A subschema node read out of `node()` (a property, `items`) with its
   * `$ref` chain followed; {} when it is not an object or a reference does not resolve. The
   * serializer and the generator need it to read the type of a nested value.
   */
  deref(node: unknown): Readonly<Record<string, unknown>>;
  /**
   * Added to DESIGN 3.1 (rule of 4.1). What this schema and everything it references holds that
   * is not asserted: unevaluatedProperties, unevaluatedItems, $dynamicRef, contentSchema, a `$ref`
   * that does not resolve, and keyword "compile" when the validator refused the schema (then
   * `validate` returns no issue at all). Default direction "response".
   */
  notJudged(direction?: Direction): readonly NotJudged[];
}

export interface NotJudged {
  keyword: string;
  /** Where the keyword is in the document. */
  pointer: JsonPointer;
  detail?: string;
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
  /** Added to DESIGN 3.1. `decl.examples` without the ones that fail the parameter's own schema. */
  readonly examples: readonly JsonValue[];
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
  /** The declared examples that pass this media type's own schema. A failing one is in `Contract.exampleIssues`. */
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
  readonly safety: WireSafety;
  /** Only what `OperationNode.params` holds: a declared Accept, Content-Type or Authorization header is not in it. */
  readonly params: readonly ContractParam[];
  readonly body?: ContractBody;
  readonly responses: readonly ContractResponse[];
  readonly security: readonly SecurityAlternative[];
}

/**
 * A declared example that fails the schema it sits under (DESIGN 4.1). The judge raises
 * LS-SPEC-EXAMPLE-INVALID from it; the example is never used as an input.
 */
export interface ExampleIssue {
  readonly operation: OperationKey;
  readonly where: "param" | "request-body" | "response";
  /** The parameter object or the media type object that declares the example. */
  readonly pointer: JsonPointer;
  /** Parameter wire name, or the media type. */
  readonly name: string;
  readonly status?: StatusKey;
  readonly example: JsonValue;
  readonly issues: readonly SchemaIssue[];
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
  /** Added to DESIGN 3.1. The declared examples of one operation that fail their own schema. Compiles what it checks. */
  exampleIssues(key: OperationKey): readonly ExampleIssue[];
  /**
   * Added to DESIGN 3.1. The keywords the validators did not assert in the schemas used so far
   * (and schemas the validator refused, keyword "compile"). A run reports them: a value judged
   * under one of them was judged without it.
   */
  notJudged(): readonly NotJudged[];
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
  /** How many (pointer, direction) validators were asked for and compiled. */
  compiled(): number;
  /** Added to DESIGN 3.2: milliseconds spent compiling, for `Contract.stats`. */
  compileMs(): number;
  /** Added to DESIGN 3.2: every keyword left unasserted in a schema that was compiled so far. */
  notJudgedAll(): readonly NotJudged[];
}

/* ---------------------------------------------------------------- params */

/**
 * One parameter as it goes on the wire. Every string is wire text, already percent-encoded where
 * its location needs it: `pathSegment` is the text that replaces `{name}`, a query row is written
 * `name=value` (a row with an undefined-free empty value is `name=`), `header` is the header value,
 * `cookie` is one or more `name=value` joined with "; ". An absent value gives {}.
 */
export interface EncodedParam {
  pathSegment?: string;
  query?: Array<[name: string, value: string]>;
  header?: string;
  cookie?: string;
}

export type DecodedParam =
  | { ok: true; present: boolean; value: unknown; spellings?: string[] }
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
  /** spellings: wire spellings OpenAPI leaves open that were read (see Spellings in contract/params.ts). */
  | { ok: true; media: ContractMedia; value: unknown; parts?: DecodedPart[]; spellings?: string[] }
  | { ok: false; reason: "no-content-type" | "undeclared-media" | "malformed"; detail: string };

/* -------------------------------------------------------------- security */

export interface WirePlacement {
  in: "header" | "query" | "cookie";
  name: string;
  scheme?: "bearer" | "basic";
}

export type SecurityReading =
  | { satisfied: true; alternative: SecurityAlternative; found: WirePlacement[] }
  | { satisfied: false; missing: WirePlacement[]; misplaced: Array<{ expected: WirePlacement; found: WirePlacement }> };

/* ------------------------------------------------------------- responses */

export interface PickedResponse {
  response?: ContractResponse;
  via: "exact" | "range" | "default" | "none";
}

/* ----------------------------------------------------------------- links */

export type ExpressionValue = { ok: true; value: JsonValue } | { ok: false; reason: string };
