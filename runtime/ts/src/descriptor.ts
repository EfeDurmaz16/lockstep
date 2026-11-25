import type { AuthProvider } from "./auth.ts";
import type { RetryPolicy } from "./retry.ts";

// The types every runtime module shares: the kit constants shape, client and request options,
// and the request a generated method describes. Stage R.2 adds OperationDescriptor and CallInput.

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
  /**
   * The API's default security alternatives (OR of AND, scheme ids), used when an operation names none.
   * [] means no credential is needed. Not in design 4.1: today's transport needs it (DEFAULT_AUTH_REQUIREMENTS).
   */
  readonly defaultAuth: readonly (readonly string[])[];
  readonly authFallback?: { readonly placement: "bearer" | { readonly header: string }; readonly env: string };
  readonly authRequired: boolean;
  readonly oauth?: { readonly tokenUrl: string; readonly scopes: readonly string[]; readonly clientIdEnv: string; readonly clientSecretEnv: string };
  readonly streamDialect: StreamDialect;
  readonly errorDocUrl?: string;
  readonly contract: RuntimeContract;
}

export type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface TransportContext {
  /** Zero-based attempt number. A transport may use this for tracing, never for replay policy. */
  attempt: number;
}

export interface Transport {
  send(request: Request, context: TransportContext): Promise<Response>;
}

export type AuthSchemeSpec = { kind: "none" | "bearer" | "basic" | "apiKey"; in?: "header" | "query" | "cookie"; name?: string; scheme?: string };
export type AuthRequirementSpec = { schemes: Array<{ name: string; scopes: string[] }> };

export interface ClientOptions {
  /** Explicit override. Defaults to the kit's base URL environment variable, then the first server URL the API declares. */
  baseUrl?: string;
  /** The API credential. Defaults to the kit's credential environment variable. Sent the way the API's default auth scheme asks. */
  apiKey?: string;
  /** Same credential as apiKey, kept for callers that already pass token. */
  token?: string;
  /** One provider for a single-scheme API, or providers keyed by OpenAPI security scheme name. */
  auth?: AuthProvider | Record<string, AuthProvider>;
  maxRetries?: number;
  timeout?: number;
  validate?: boolean;
  /** Headers sent on every request. A per-request header of the same name wins. */
  headers?: Record<string, string>;
  /** Query parameters sent on every request. A per-request value of the same name wins. */
  defaultQuery?: Record<string, string | number | boolean | undefined>;
  fetch?: Fetch;
  transport?: Transport;
  retryPolicy?: RetryPolicy;
}

export interface RequestOptions {
  maxRetries?: number;
  /** Milliseconds for one attempt, body read included. */
  timeout?: number;
  signal?: AbortSignal;
  /** Sent as the idempotency key on an unsafe call, and reused on every retry of it. */
  idempotencyKey?: string;
  lastEventId?: string;
  maxElapsedTime?: number;
  /** Extra headers for this request. undefined removes a default header. */
  headers?: Record<string, string | undefined>;
  /** Extra query parameters for this request. */
  query?: Record<string, string | number | boolean | undefined>;
}

/** One request, as a generated resource method describes it. */
export interface RequestSpec {
  method: string;
  path: string;
  body?: unknown;
  query?: object | undefined;
  headers?: Record<string, string | number | boolean | undefined>;
  cookies?: Record<string, string | number | boolean | undefined>;
  /** The API says a repeat is safe, so a failure may be retried without an idempotency key. */
  idempotent?: boolean;
  bodyEncoding?: "form" | "multipart";
  accept?: string;
  /** Field of a 200 envelope that reports failure when false. */
  logicalError?: string;
  graphql?: { query: string; field: string };
  /** Security alternatives the operation accepts. Absent means the API's default; empty means no credential is needed. */
  auth?: AuthRequirementSpec[];
  /** Operation id whose response schema the decoded value is checked against when validate is on. */
  check?: string;
  /** Hand the Response to the caller untouched: binary bodies and event streams. */
  raw?: boolean;
  opts?: RequestOptions | undefined;
}
