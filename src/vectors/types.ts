/**
 * The shared behavior vectors (design-pr6 4.8): one language-neutral case per file under runtime/vectors,
 * a call, a scripted server and the expected wire and result. Every socket vector runs on four targets
 * (TypeScript, Python sync, Python async, Go) and in both idempotency mint modes.
 *
 * runtime/vectors/schema.json is generated from this file by scripts/pr6/vectors-schema.mjs; edit the
 * types here, then regenerate it.
 */
import type { SdkConfig } from "../emit/config.js";
import type { ErrorKind, SdkTarget } from "../emit/contract.js";
import type { OperationKey } from "../match/key.js";
import type { CallArgs, CallMode, CallOptions, Script } from "../wirekit/index.js";

export type VectorArea = "auth" | "oauth" | "request" | "retry" | "idempotency" | "timeout" | "pagination" | "streaming"
  | "decode" | "errors" | "upload" | "security" | "options" | "compat";
export const VECTOR_AREAS: readonly VectorArea[] = Object.freeze([
  "auth", "oauth", "request", "retry", "idempotency", "timeout", "pagination", "streaming",
  "decode", "errors", "upload", "security", "options", "compat",
] as const);

export type VectorTarget = "ts" | "python" | "python-async" | "go";
export const VECTOR_TARGETS: readonly VectorTarget[] = Object.freeze(["ts", "python", "python-async", "go"] as const);

export type MintMode = "never" | "when-declared";
export const MINT_MODES: readonly MintMode[] = Object.freeze(["never", "when-declared"] as const);

/** The SDK target a vector target runs on: both Python targets are one runtime. */
export function sdkTargetOf(target: VectorTarget): SdkTarget {
  return target === "python-async" ? "python" : target;
}

export interface RequestExpect {
  method?: string;
  /** Exact, without query. */
  path?: string;
  /** Exact decoded query pairs, order ignored. `null` means the key must be absent. */
  query?: Record<string, string | string[] | null>;
  /** Lower-case header name to an exact value, a RegExp source in slashes with optional flags ("/^Bearer /", "/sdk/i"), or null for "must be absent". */
  headers?: Record<string, string | null>;
  /** JSON body compared deeply; or exact text; or a multipart summary. */
  body?: { json: unknown } | { text: string } | { form: Record<string, string | string[]> }
    | { multipart: Array<{ name: string; filename?: string; contentType?: string; text?: string; bytes?: number }> } | { empty: true };
}

export interface VectorExpect {
  /** Number of exchanges in the call's window. */
  attempts?: number;
  /** Compared in order with the first requests of the window; fewer entries than exchanges is allowed. */
  requests?: readonly RequestExpect[];
  result?: {
    /** Subset match: every key given must be equal; extra keys in the actual value are allowed. */
    value?: unknown;
    items?: unknown[];
    itemCount?: number;
    pages?: number;
    chunks?: unknown[];
    chunkCount?: number;
    bytesBase64?: string;
  };
  error?: {
    kind: ErrorKind;
    status?: number;
    code?: string;
    requestId?: string;
    retryable?: boolean;
    messageIncludes?: string[];
    messageExcludes?: string[];
  };
  /** Wall time of the call, for backoff and timeout cases. Bounds are wide (jitter, slow machines). */
  timing?: { minMs?: number; maxMs?: number };
  /** The named request header is present on every attempt and equal across attempts; `pattern` (RegExp source) when given must match it. */
  sameHeaderAcrossAttempts?: { name: string; pattern?: string };
  /** Requests of the window that reached the second recording server (cross-origin redirect cases). */
  secondOriginRequests?: number;
}

export interface Vector {
  /** "<area>/<slug>", unique. */
  id: string;
  area: VectorArea;
  /** One sentence a buyer can check. */
  title: string;
  /** File name under runtime/vectors/specs, without extension. */
  spec: string;
  opKey: OperationKey;
  call: { args?: Partial<CallArgs>; mode?: CallMode; limit?: number; options?: CallOptions };
  /**
   * Client construction. `credentials: {}` plus `env` tests env reading; `options` are constructor options in neutral
   * spelling (maxRetries, timeoutMs, defaultHeaders, defaultQuery, apiVersion, logLevel), mapped by each host.
   * Credential names are neutral camelCase (apiKey); the runner spells them for each target.
   */
  client?: { credentials?: Record<string, string>; env?: Record<string, string | null>; options?: Record<string, unknown> };
  /** Config of the fixture kit beyond the spec: the lockstep.yaml `sdk:` and `auth:` blocks for this vector's kit. */
  config?: { sdk?: SdkConfig; authFallback?: "bearer" | "none" };
  script: Script;
  /** A second server some vectors redirect to; its base URL is substituted for "{{second}}" in the script. */
  secondScript?: Script;
  expect: VectorExpect;
  /** Overrides `expect` in when-declared mode. Absent: the same expectation holds in both modes. */
  expectWhenMinting?: VectorExpect;
  /** Default: all four. */
  targets?: readonly VectorTarget[];
  /** Rubric rows and divergence rows this vector is the proof of ("ts-sdk/S1", "div/3"). */
  covers?: readonly string[];
}

export interface VectorResult {
  id: string;
  target: VectorTarget;
  subject: "kit" | "runtime";
  mint: MintMode;
  status: "pass" | "fail" | "skipped";
  why?: string;
  diffs: readonly string[];
  ms: number;
}

/** One case of runtime/vectors/pure/<kind>.json: no socket; each runtime checks it with its own test runner. */
export interface PureCase {
  id: string;
  kind: "webhook" | "redact" | "query" | "backoff" | "path";
  input: unknown;
  expect: unknown;
}

/** `lockstep vectors run --json`. */
export interface VectorRunJson {
  schema: "lockstep.vectors/v1";
  results: VectorResult[];
  totals: Record<VectorTarget, { pass: number; fail: number; skipped: number }>;
  wallMs: number;
}
