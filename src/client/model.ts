/**
 * ClientModel: what the kit will be (design-pr3 2.3 and 3.8). Identity, the
 * resource tree, one OperationContract per operation with names on six
 * targets, and the ledger of what each target keeps, degrades or omits.
 *
 * Data only. No methods and no emitter logic. `planClient` (src/client/plan.ts)
 * is the only function that fills it. A field belongs here only when at least
 * two targets read it (design-pr3 11, risk 7); what one target needs alone
 * stays in that target's emitter.
 */
import type { OperationKey } from "../match/key.js";
import type { Confidence } from "../findings/types.js";
import type { Digest } from "../source/document.js";
import type { JsonValue } from "../source/json.js";
import type { BodyEncoding, HttpMethod } from "../ir.js";
import type { McpMode } from "../kit/options.js";
import type {
  ErrorTypeId,
  FactSource,
  OperationKind,
  OperationNode,
  PaginationScheme,
  ParamSlot,
  ParamStyle,
  SchemeId,
  StatusKey,
  TypeId,
  Use,
  ValuePath,
} from "../graph/types.js";
import type { NameRule } from "./names/solve.js";
import type { TargetId } from "./targets/registry.js";
import type { LedgerRow } from "./ledger.js";
import type { TransportPlan } from "./transport.js";
import type { ContextParam } from "./context.js";
import type { OperationLinks } from "./links.js";

export const CLIENT_FORMAT = "lockstep.client/1" as const;

export interface KitIdentity {
  /** "Hetzner Cloud": the spec title without trailing noise words. */
  readonly product: string;
  /** "hetzner-cloud": MCP server name, skill prefix, user agent token. */
  readonly slug: string;
  /** "HETZNER_CLOUD". The prefix of every env name the kit reads. */
  readonly envPrefix: string;
  /** Exactly one. Every surface reads this name and no other for the primary credential. */
  readonly credentialEnv: string;
  /** Only for schemes that must be sent together with the primary one (an AND requirement). Keyed by scheme id. */
  readonly extraCredentialEnv: Readonly<Record<SchemeId, string>>;
  readonly baseUrlEnv: string;
  readonly cliEnv: { readonly profile: string; readonly configDir: string; readonly debug: string };
  readonly packages: { readonly npm: string; readonly pypi: string; readonly pyImport: string; readonly goModule: string; readonly goPackage: string };
  readonly bins: { readonly cli: string; readonly mcp: string };
  readonly clientClass: { readonly ts: string; readonly python: string; readonly pythonAsync: string; readonly go: string };
  /** One user agent string per target, all built from one product token and one version. */
  readonly userAgent: Readonly<Record<Exclude<TargetId, "docs">, string>>;
  readonly version: string;
}

export interface TargetSymbol {
  /** The identifier as that target spells it: "listThreads", "list_threads", "ListThreads", "list-threads", "inboxes_list_threads", "inboxes-list-threads". */
  readonly name: string;
  /** The chain to reach it from the client or the bin: ["inboxes", "threads", "list"]. */
  readonly path: readonly string[];
  /** Why this spelling: the rule that produced the canonical name and any collision step. */
  readonly rule: NameRule;
  readonly pinned: boolean;
  /** Older spellings that still resolve (deprecated accessors, hidden CLI aliases). */
  readonly aliases?: readonly (readonly string[])[];
  /**
   * TypeScript and Python operation symbols: the flat namespace identifier the SDK keys the resource class and
   * its collision space on ("terminalReaders", "terminal_readers"), whatever the nesting. Equal to path[0] when flat.
   */
  readonly namespace?: string;
}
export type Symbols = Readonly<Record<TargetId, TargetSymbol>>;
/** Per target, absent when the ledger says the target omits the construct. */
export type PartialSymbols = Readonly<Partial<Record<TargetId, TargetSymbol>>>;

/** The class names a resource node is emitted under. The root's are the client classes. */
export interface ResourceClasses { readonly ts: string; readonly python: string; readonly pythonAsync: string; readonly go: string }

export interface ResourceNode {
  /** Canonical camelCase chain from the client: ["inboxes", "threads"]. [] is the root. */
  readonly path: readonly string[];
  readonly segment: string;
  /** Accessor per target. */
  readonly symbols: PartialSymbols;
  readonly classes: ResourceClasses;
  readonly operations: readonly OperationKey[];
  readonly children: readonly ResourceNode[];
  readonly doc?: string;
}

export interface WireField {
  /** "path:id", "query:per_page", "header:X-Version", "cookie:sid", "body:amount", "body" (the whole body as one value). */
  readonly id: string;
  readonly in: "path" | "query" | "header" | "cookie" | "body";
  readonly wire: string;
  readonly type: Use;
  readonly required: boolean;
  /** Absent on body fields. */
  readonly style?: ParamStyle;
  readonly role?: "identity" | "page-size" | "cursor" | "page" | "offset" | "idempotency-key";
  readonly default?: JsonValue;
  readonly doc?: string;
  readonly deprecated?: string;
  /** The parameter, keyword, flag or tool property name. */
  readonly symbols: PartialSymbols;
}

export type ResponseShape =
  | { kind: "json"; type: Use }
  | { kind: "empty" }
  | { kind: "bytes"; media?: string }
  | { kind: "text" }
  | { kind: "sse"; event?: Use }
  | { kind: "jsonOrSse"; type: Use; event?: Use; flag: { in: "body" | "query"; name: string } };

export interface PageStrategy {
  readonly scheme: PaginationScheme;
  readonly itemsPath: ValuePath;
  readonly item?: Use;
  readonly limit?: ParamSlot;
  readonly source: FactSource | "config";
  readonly confidence: Confidence;
  /** Names of the pager entry points per target ("paginate", "iter", "ListAutoPaging", "--all"). */
  readonly symbols: PartialSymbols;
}

/** Where a credential goes on the wire. */
export type CredentialPlacement = "bearer" | "basic" | { header: string } | { query: string } | { cookie: string };

export interface AuthPlan {
  readonly required: boolean;
  /** OR of AND, already filtered to what a client can send; each entry says where the credential goes and which env name holds it. */
  readonly alternatives: readonly (readonly { scheme: SchemeId; env: string; placement: CredentialPlacement }[])[];
  /** Decided once, here. Used when the spec declares no scheme (or none a client can send). */
  readonly fallback?: { readonly placement: "bearer" | { header: string }; readonly env: string; readonly source: "config" | "default" };
  readonly degraded?: string;
}

export interface RetryPolicy {
  readonly class: "safe" | "idempotent" | "with-key" | "never";
  readonly statuses: readonly number[];
  readonly respectRetryAfter: boolean;
}
export interface IdempotencyPolicy {
  readonly header?: string;
  /** "never": the key is the caller's (DECISIONS 2026-08-25). "when-declared": the client mints one when the operation declares the header. */
  readonly mint: "never" | "when-declared";
}
export interface Safety { readonly class: "read" | "write" | "destructive" | "money"; readonly reason: string }

export interface ExampleValues {
  readonly source: "spec-example" | "spec-default" | "synth";
  readonly path: Readonly<Record<string, string | number | boolean>>;
  readonly query: Readonly<Record<string, JsonValue>>;
  readonly headers: Readonly<Record<string, string>>;
  /** WireField ids of the path, query and header values the spec gave none for, so the kit made them up. Absent: none. */
  readonly synthesized?: readonly string[];
  readonly body?: JsonValue;
  /** A response body the reference server can answer with, when the spec gives one. */
  readonly response?: JsonValue;
}

/** How a body is sent: the structured encodings, or a raw body sent as it is (text as a string, bytes as given). */
export type ContractBodyEncoding = BodyEncoding | "bytes" | "text";

export interface OperationContract {
  readonly key: OperationKey;
  readonly operationId?: string;
  readonly route: { readonly method: HttpMethod; readonly path: string };
  readonly kind: OperationKind;
  /** ResourceNode.path. */
  readonly resource: readonly string[];
  /** Canonical name before any target spells it: { verb: ["list"], full: "inboxes.threads.list" }. */
  readonly canonical: { readonly verb: readonly string[]; readonly full: string; readonly rule: NameRule; readonly why: readonly string[] };
  readonly names: Symbols | PartialSymbols;
  /** Path fields first, in URL order. */
  readonly fields: readonly WireField[];
  readonly dispatch?: OperationNode["dispatch"];
  readonly body?: { readonly encoding: ContractBodyEncoding; readonly required: boolean; readonly type: Use; readonly mode: "fields" | "value" };
  readonly response: ResponseShape;
  readonly successStatus?: number;
  readonly page?: PageStrategy;
  readonly auth: AuthPlan;
  readonly retry: RetryPolicy;
  readonly idempotency: IdempotencyPolicy;
  readonly safety: Safety;
  readonly errors: readonly { status: StatusKey; errorType?: ErrorTypeId; type?: Use }[];
  readonly deprecation?: { readonly message?: string };
  readonly cli: {
    readonly group: readonly string[];
    readonly command: string;
    /** WireField ids, flag order. */
    readonly flags: readonly string[];
    /** WireField ids taken as positionals. */
    readonly subject: readonly string[];
  };
  readonly mcp: {
    /** The MCP server's tool (`<slug>_<namespace>_<verb>`), the name a client calls. */
    readonly tool: string;
    /** The tool name classic mode's mcp.ts writes (`<namespace>_<verb>`); docs examples name it too. */
    readonly classicTool: string;
    readonly access: "read" | "write" | "destructive";
  };
  readonly docs: { readonly anchor: string; readonly page: readonly string[] };
  readonly examples: ExampleValues;
  readonly prose: { readonly summary?: string; readonly description?: string; readonly returns?: string };
  readonly variant?: { readonly of: OperationKey; readonly name: string };
  readonly graphql?: OperationNode["graphql"];
}

export interface TypeSymbol {
  readonly id: TypeId;
  readonly names: PartialSymbols;
  readonly usage: readonly ("input" | "output" | "error" | "event")[];
  /** Another TypeSymbol this one is emitted as (inline shapes with the same structure and the same last hint word). */
  readonly sameAs?: TypeId;
  /** The input variant's name per target, when the type is used both ways and has readOnly or writeOnly fields (src/client/names/inputs.ts). */
  readonly inputNames?: PartialSymbols;
}

export interface ClientModel {
  readonly format: typeof CLIENT_FORMAT;
  /** graphDigest of the input. */
  readonly graph: Digest;
  readonly identity: KitIdentity;
  /** The root. */
  readonly resources: ResourceNode;
  readonly operations: ReadonlyMap<OperationKey, OperationContract>;
  readonly types: ReadonlyMap<TypeId, TypeSymbol>;
  /** [0] is the quickstart operation. */
  readonly goldenPath: readonly OperationKey[];
  readonly ledger: readonly LedgerRow[];
  readonly style: { readonly nesting: "flat" | "nested"; readonly maxDepth: number; readonly mcpMode: McpMode };
  /** The API-dependent transport decisions every SDK runtime shares (src/client/transport.ts). */
  readonly transport: TransportPlan;
  /** Inputs most operations take with one value per user, most shared first (src/client/context.ts). */
  readonly context: readonly ContextParam[];
  /** Per operation: its list, its get, its parent and where its path inputs' values come from (src/client/links.ts). */
  readonly links: ReadonlyMap<OperationKey, OperationLinks>;
}
