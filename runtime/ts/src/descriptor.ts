import type { Hooks } from "./hooks.ts";
import type { LogLevel, Logger } from "./log.ts";
import type { TracerLike } from "./otel.ts";

// The types every runtime module shares: the kit constants shape (design 4.1), the operation descriptor
// (the TypeScript rendering of OperationDescriptorData, design 4.4), and the client, call and request
// options (design 4.12). No runtime code lives here.

/** Language-neutral error kinds (design 4.1). A vector expects a kind; each runtime maps it to a class. */
export type ErrorKind =
  | "bad-request" | "authentication" | "permission-denied" | "not-found" | "conflict" | "unprocessable" | "rate-limit"
  | "server" | "api"
  | "connection" | "timeout" | "aborted" | "redirect-refused"
  | "missing-credential" | "decode" | "validation" | "stream";

export type SdkTarget = "ts" | "python" | "go";

export interface StreamDialect {
  /** A data payload that ends the stream without being yielded ("[DONE]"). */
  readonly sentinel?: string;
  /** Event names that are dropped ("ping"). */
  readonly skipEvents: readonly string[];
  /** Event name that becomes a thrown error ("error"). */
  readonly errorEvent?: string;
  readonly errorCodePath?: readonly string[];
  readonly errorMessagePath?: readonly string[];
}

/** The policy file runtime/contract.json, rendered whole into each kit's constants module. */
export interface RuntimeContract {
  readonly schema: "lockstep.runtime-contract/v1";
  readonly retry: {
    readonly maxRetries: number;
    readonly initialDelayMs: number;
    readonly maxDelayMs: number;
    readonly jitter: number;
    readonly statuses: readonly number[];
    readonly minServerStatus: number;
    readonly retryAfterCapMs: number;
    readonly headers: { readonly retryAfter: string; readonly retryAfterMs: string; readonly shouldRetry: string };
    readonly attemptHeader: string;
    readonly maxTotalDelayMs: number;
    readonly budget: { readonly windowMs: number; readonly maxRetries: number };
  };
  readonly timeouts: { readonly requestMs: number };
  readonly idempotency: { readonly keyPrefix: string; readonly unsafeMethods: readonly string[] };
  readonly requestIdHeaders: readonly string[];
  readonly platform: {
    readonly suffixes: {
      readonly lang: string; readonly packageVersion: string; readonly os: string;
      readonly arch: string; readonly runtime: string; readonly runtimeVersion: string;
    };
  };
  readonly env: { readonly logSuffix: string };
  readonly deprecation: { readonly headers: readonly string[] };
  readonly redact: { readonly headers: readonly string[]; readonly queryNamePattern: string; readonly bodyKeyPattern: string };
  readonly streamDialects: Readonly<Record<"default" | "openai" | "anthropic", StreamDialect>>;
  readonly errors: {
    readonly byStatus: Readonly<Record<string, ErrorKind>>;
    readonly names: Readonly<Record<ErrorKind, Readonly<Record<SdkTarget, string>>>>;
  };
  readonly webhooks: { readonly toleranceS: number };
}

/** Where one credential goes on the wire. */
export type AuthPlacement = "bearer" | "basic" | { readonly header: string } | { readonly query: string } | { readonly cookie: string };

/** The values of one kit's constants module (design 4.1). The only generated runtime input. */
export interface KitConstants {
  readonly product: string;
  readonly slug: string;
  readonly version: string;
  readonly runtimeVersion: string;
  readonly baseUrl: string;
  readonly baseUrlEnv: string;
  readonly credentialEnv: string;
  readonly extraCredentialEnv: Readonly<Record<string, string>>;
  readonly logEnv: string;
  readonly userAgent: string;
  readonly platformHeaderPrefix?: string;
  readonly requestIdHeaders: readonly string[];
  readonly apiVersion?: { readonly header: string; readonly value: string };
  readonly authSchemes: readonly { readonly id: string; readonly placement: AuthPlacement; readonly env: string }[];
  /** The API's default security alternatives (OR of AND, scheme ids) for an operation whose descriptor names none. */
  readonly defaultAuth: readonly (readonly string[])[];
  readonly authFallback?: { readonly placement: "bearer" | { readonly header: string }; readonly env: string };
  readonly authRequired: boolean;
  readonly oauth?: { readonly tokenUrl: string; readonly scopes: readonly string[]; readonly clientIdEnv: string; readonly clientSecretEnv: string };
  readonly streamDialect: StreamDialect;
  readonly errorDocUrl?: string;
  readonly contract: RuntimeContract;
}

// ---- The operation descriptor: one static value per generated method (design 4.4). ----

export type HttpMethod = "get" | "post" | "put" | "patch" | "delete" | "query";
/** A path into a JSON value. An array met before the path ends is read at its last element (afterId ids). */
export type ValuePath = readonly (string | number)[];
export type StatusKey = number | "1XX" | "2XX" | "3XX" | "4XX" | "5XX" | "default";
export type ParamStyleName = "simple" | "form" | "spaceDelimited" | "pipeDelimited" | "deepObject" | "label" | "matrix" | "tsv";

export interface DescriptorField {
  readonly wire: string;
  readonly in: "path" | "query" | "header" | "cookie";
  /** Absent: form, explode true for query and cookie; simple, explode false for path and header. */
  readonly style?: ParamStyleName;
  readonly explode?: boolean;
}
export interface DescriptorSlot { readonly in: "query" | "body" | "header"; readonly name: string }
export type DescriptorPage =
  | { readonly kind: "cursor"; readonly param: DescriptorSlot; readonly next: ValuePath; readonly done?: ValuePath }
  | { readonly kind: "afterId"; readonly param: DescriptorSlot; readonly id: ValuePath; readonly hasMore: ValuePath }
  | { readonly kind: "page"; readonly param: DescriptorSlot; readonly start: 0 | 1; readonly current?: ValuePath; readonly totalPages?: ValuePath;
      /** The next page number is the value here: null, absent or the page just sent ends; the first request sends start. */
      readonly next?: ValuePath }
  | { readonly kind: "offset"; readonly param: DescriptorSlot; readonly total?: ValuePath }
  | { readonly kind: "linkHeader" }
  | { readonly kind: "nextUrl"; readonly next: ValuePath };
export type BodyEncoding = "json" | "form" | "multipart" | "bytes" | "text";
export type ResponseSpec =
  | { readonly kind: "json" | "empty" | "bytes" | "text" | "sse" }
  | { readonly kind: "jsonOrSse"; readonly flag: { readonly in: "body" | "query"; readonly name: string } };

/** The TypeScript rendering of OperationDescriptorData. Generated code writes `{ ... } as const satisfies OperationDescriptor`. */
export interface OperationDescriptor {
  readonly id: string;
  readonly key: string;
  readonly method: HttpMethod;
  readonly path: string;
  readonly fields: readonly DescriptorField[];
  readonly body?: { readonly encoding: BodyEncoding; readonly contentType: string; readonly files?: readonly string[] };
  readonly response: ResponseSpec;
  readonly accept?: string;
  readonly page?: { readonly step: DescriptorPage; readonly items: ValuePath; readonly limit?: DescriptorSlot };
  readonly retry: "safe" | "idempotent" | "with-key" | "never";
  readonly idempotency?: { readonly header: string; readonly mint: boolean };
  readonly auth?: readonly (readonly string[])[] | "none";
  readonly dispatch?: { readonly query?: Readonly<Record<string, string>>; readonly headers?: Readonly<Record<string, string>> };
  readonly errorStatuses?: readonly StatusKey[];
  readonly deprecated?: string | true;
  readonly renamedFrom?: readonly string[];
  /** A GraphQL operation: the body fields are the variables of `document`, and the answer is `data[field]`. */
  readonly graphql?: { readonly document: string; readonly field: string };
  /** A required boolean success field (`ok`, `success`): a 2xx JSON body with it set to false is a LogicalError. */
  readonly logicalError?: string;
}

/**
 * What one generated method hands the runtime. `path` holds the path values in the order of the descriptor's
 * path fields. `params` holds query, header and cookie values keyed by wire name; a key no field names goes into
 * the JSON body (one params object, design A1), or into the query when the operation has no body.
 */
export interface CallInput {
  readonly path?: readonly unknown[];
  readonly params?: Readonly<Record<string, unknown>>;
  readonly body?: unknown;
}

export type Fetch = (input: Request) => Promise<Response>;
/** A credential option: a value, or a function asked on every attempt (a rotating token). */
export type CredentialValue = string | (() => string | Promise<string>);

export interface ClientOptions {
  /** Defaults to the kit's base URL environment variable, then the API's first server. */
  baseUrl?: string | undefined;
  /** The primary credential. Defaults to the kit's credential environment variable. */
  apiKey?: CredentialValue | undefined;
  username?: string | undefined;
  password?: string | undefined;
  clientId?: string | undefined;
  clientSecret?: string | undefined;
  maxRetries?: number | undefined;
  /** Milliseconds for one attempt, the body read included. */
  timeout?: number | undefined;
  /** Sent on every request. null removes a header the runtime would send. */
  defaultHeaders?: Readonly<Record<string, string | null>> | undefined;
  defaultQuery?: Readonly<Record<string, string>> | undefined;
  /** Overrides the API version the kit pins (KitConstants.apiVersion). */
  apiVersion?: string | undefined;
  fetch?: Fetch | undefined;
  /** Extra RequestInit fields for every request (an agent, a cache mode). */
  fetchOptions?: RequestInit | undefined;
  logLevel?: LogLevel | undefined;
  logger?: Logger | undefined;
  hooks?: Hooks | undefined;
  tracer?: TracerLike | undefined;
  /** The key source in when-declared mode. Default: contract keyPrefix plus a random UUID. */
  idempotencyKey?: (() => string) | undefined;
  dangerouslyAllowBrowser?: boolean | undefined;
  /** Retry sleeps go through this; tests pass one that does not wait. */
  sleep?: ((ms: number, signal?: AbortSignal) => Promise<void>) | undefined;
  /** A credential per scheme id the kit names (headerKey, tenantKey, ...). A generated client spells them as options. */
  credentials?: Readonly<Record<string, CredentialValue>> | undefined;
}

/**
 * A request body that is JSON null. A body option of JSON_NULL sends the bytes `null` with the JSON content type, which
 * an omitted body (no body, no content type) and `{}` do not. Symbol.for keeps two copies of the runtime in agreement.
 */
export const JSON_NULL: unique symbol = Symbol.for("lockstep.json-null");
export type JsonNull = typeof JSON_NULL;

export interface RequestOptions {
  idempotencyKey?: string | undefined;
  maxRetries?: number | undefined;
  timeout?: number | undefined;
  /** Extra headers for this request. null removes a header the client would send. */
  headers?: Readonly<Record<string, string | null>> | undefined;
  query?: Readonly<Record<string, unknown>> | undefined;
  signal?: AbortSignal | undefined;
  /** Resume a list from Page.nextPageToken(). */
  pageToken?: string | undefined;
  /** The whole request body, sent as given in place of the method's body fields: `{}` sends `{}`, JSON_NULL sends `null`. */
  body?: Readonly<Record<string, unknown>> | JsonNull | undefined;
}
