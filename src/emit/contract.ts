/**
 * The runtime contract (design-pr6 4.1): runtime/contract.json is the one
 * place a retry count, a backoff bound, a header name or an error kind is
 * written. Lockstep reads it once, in loadRuntimePacks (impure, called from
 * resolveInputs), and renders it into each kit's constants module through
 * kitConstants (pure). A runtime never hard-codes one of these values.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ClientModel, CredentialPlacement } from "../client/model.js";
import { deepFreeze } from "../graph/schema.js";

export type SdkTarget = "ts" | "python" | "go";
export const SDK_TARGETS: readonly SdkTarget[] = Object.freeze(["ts", "python", "go"] as const);

/** Language-neutral error kinds. A vector expects a kind; each runtime maps a kind to its own class or predicate. */
export type ErrorKind =
  | "bad-request" | "authentication" | "permission-denied" | "not-found" | "conflict" | "unprocessable" | "rate-limit"
  | "server" | "api"
  | "connection" | "timeout" | "aborted" | "redirect-refused"
  | "missing-credential" | "decode" | "validation" | "stream";

export const ERROR_KINDS: readonly ErrorKind[] = Object.freeze([
  "bad-request", "authentication", "permission-denied", "not-found", "conflict", "unprocessable", "rate-limit",
  "server", "api",
  "connection", "timeout", "aborted", "redirect-refused",
  "missing-credential", "decode", "validation", "stream",
] as const);

export interface StreamDialect {
  /** A data payload that ends the stream without being yielded ("[DONE]"). */
  readonly sentinel?: string;
  /** Event names that are dropped ("ping"). */
  readonly skipEvents: readonly string[];
  /** Event name that becomes a thrown error ("error"). */
  readonly errorEvent?: string;
  /** Where the error code and message live in an error event's data. */
  readonly errorCodePath?: readonly string[];
  readonly errorMessagePath?: readonly string[];
}

export type StreamDialectName = "default" | "openai" | "anthropic";

export interface RuntimeContract {
  readonly schema: "lockstep.runtime-contract/v1";
  readonly retry: {
    readonly maxRetries: number;
    readonly initialDelayMs: number;
    readonly maxDelayMs: number;
    /** delay * (1 - random * jitter). */
    readonly jitter: number;
    readonly statuses: readonly number[];
    readonly minServerStatus: number;
    readonly retryAfterCapMs: number;
    readonly headers: { readonly retryAfter: string; readonly retryAfterMs: string; readonly shouldRetry: string };
    /** Absent on attempt 0. */
    readonly attemptHeader: string;
    /** Total sleep one call may spend in backoff. */
    readonly maxTotalDelayMs: number;
    /** Client-wide budget: retries allowed per rolling window, after which a retryable failure is returned at once. */
    readonly budget: { readonly windowMs: number; readonly maxRetries: number };
  };
  readonly timeouts: { readonly requestMs: number };
  /** keyPrefix holds the literal `<slug>`, which kitConstants resolves to the kit's slug. */
  readonly idempotency: { readonly keyPrefix: string; readonly unsafeMethods: readonly string[] };
  /** Lower case, first hit wins. */
  readonly requestIdHeaders: readonly string[];
  readonly platform: { readonly suffixes: { readonly lang: string; readonly packageVersion: string; readonly os: string;
    readonly arch: string; readonly runtime: string; readonly runtimeVersion: string } };
  readonly env: { readonly logSuffix: string };
  readonly deprecation: { readonly headers: readonly string[] };
  /** The two patterns are matched against the lower-cased name. */
  readonly redact: { readonly headers: readonly string[]; readonly queryNamePattern: string; readonly bodyKeyPattern: string };
  readonly streamDialects: Readonly<Record<StreamDialectName, StreamDialect>>;
  readonly errors: {
    /** Status to kind. Statuses not listed are "server" at or above minServerStatus, else "api". */
    readonly byStatus: Readonly<Record<string, ErrorKind>>;
    /** The class (TypeScript, Python) or predicate (Go) each kind has in each runtime. */
    readonly names: Readonly<Record<ErrorKind, Readonly<Record<SdkTarget, string>>>>;
  };
  readonly webhooks: { readonly toleranceS: number };
}

export const CONTRACT_FILE = "runtime/contract.json";
export const RUNTIME_VERSION_FILE = "runtime/VERSION";
const SCHEMA = "lockstep.runtime-contract/v1";

class ContractError extends Error {
  constructor(message: string) {
    super(`${CONTRACT_FILE}: ${message}`);
    this.name = "ContractError";
  }
}

type Rec = Record<string, unknown>;
const KEY_SETS: Readonly<Record<string, readonly string[]>> = {
  "": ["schema", "retry", "timeouts", "idempotency", "requestIdHeaders", "platform", "env", "deprecation", "redact", "streamDialects", "errors", "webhooks"],
  retry: ["maxRetries", "initialDelayMs", "maxDelayMs", "jitter", "statuses", "minServerStatus", "retryAfterCapMs", "headers", "attemptHeader", "maxTotalDelayMs", "budget"],
  "retry.headers": ["retryAfter", "retryAfterMs", "shouldRetry"],
  "retry.budget": ["windowMs", "maxRetries"],
  timeouts: ["requestMs"],
  idempotency: ["keyPrefix", "unsafeMethods"],
  platform: ["suffixes"],
  "platform.suffixes": ["lang", "packageVersion", "os", "arch", "runtime", "runtimeVersion"],
  env: ["logSuffix"],
  deprecation: ["headers"],
  redact: ["headers", "queryNamePattern", "bodyKeyPattern"],
  errors: ["byStatus", "names"],
  webhooks: ["toleranceS"],
};

function record(value: unknown, at: string): Rec {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ContractError(`${at || "the file"} must be an object`);
  const rec = value as Rec;
  const keys = KEY_SETS[at];
  if (keys) {
    const missing = keys.filter((key) => !(key in rec));
    const extra = Object.keys(rec).filter((key) => !keys.includes(key));
    if (missing.length) throw new ContractError(`${at || "the file"} lacks ${missing.join(", ")}`);
    if (extra.length) throw new ContractError(`${at || "the file"} has unknown ${extra.join(", ")}`);
  }
  return rec;
}

function number(value: unknown, at: string): void {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new ContractError(`${at} must be a non-negative number`);
}

function text(value: unknown, at: string): void {
  if (typeof value !== "string" || !value) throw new ContractError(`${at} must be a non-empty string`);
}

function texts(value: unknown, at: string): void {
  if (!Array.isArray(value)) throw new ContractError(`${at} must be a list`);
  value.forEach((item, position) => text(item, `${at}[${position}]`));
}

function dialect(value: unknown, at: string): void {
  const rec = record(value, at);
  const allowed = ["sentinel", "skipEvents", "errorEvent", "errorCodePath", "errorMessagePath"];
  const extra = Object.keys(rec).filter((key) => !allowed.includes(key));
  if (extra.length) throw new ContractError(`${at} has unknown ${extra.join(", ")}`);
  texts(rec.skipEvents, `${at}.skipEvents`);
  if (rec.sentinel !== undefined) text(rec.sentinel, `${at}.sentinel`);
  if (rec.errorEvent !== undefined) text(rec.errorEvent, `${at}.errorEvent`);
  if (rec.errorCodePath !== undefined) texts(rec.errorCodePath, `${at}.errorCodePath`);
  if (rec.errorMessagePath !== undefined) texts(rec.errorMessagePath, `${at}.errorMessagePath`);
}

/** Validates a parsed contract. Throws on any schema mismatch, an unknown error kind, or a name used twice in one target. */
export function parseContract(raw: unknown): RuntimeContract {
  const root = record(raw, "");
  if (root.schema !== SCHEMA) throw new ContractError(`schema must be ${SCHEMA}`);
  const retry = record(root.retry, "retry");
  for (const key of ["maxRetries", "initialDelayMs", "maxDelayMs", "jitter", "minServerStatus", "retryAfterCapMs", "maxTotalDelayMs"]) number(retry[key], `retry.${key}`);
  if (!Array.isArray(retry.statuses)) throw new ContractError("retry.statuses must be a list");
  retry.statuses.forEach((status, position) => number(status, `retry.statuses[${position}]`));
  const headers = record(retry.headers, "retry.headers");
  for (const key of KEY_SETS["retry.headers"]!) text(headers[key], `retry.headers.${key}`);
  text(retry.attemptHeader, "retry.attemptHeader");
  const budget = record(retry.budget, "retry.budget");
  number(budget.windowMs, "retry.budget.windowMs");
  number(budget.maxRetries, "retry.budget.maxRetries");
  number(record(root.timeouts, "timeouts").requestMs, "timeouts.requestMs");
  const idempotency = record(root.idempotency, "idempotency");
  text(idempotency.keyPrefix, "idempotency.keyPrefix");
  texts(idempotency.unsafeMethods, "idempotency.unsafeMethods");
  texts(root.requestIdHeaders, "requestIdHeaders");
  const suffixes = record(record(root.platform, "platform").suffixes, "platform.suffixes");
  for (const key of KEY_SETS["platform.suffixes"]!) text(suffixes[key], `platform.suffixes.${key}`);
  text(record(root.env, "env").logSuffix, "env.logSuffix");
  texts(record(root.deprecation, "deprecation").headers, "deprecation.headers");
  const redact = record(root.redact, "redact");
  texts(redact.headers, "redact.headers");
  // Each runtime compiles the two patterns; test/contract.test.ts checks they are valid in JavaScript.
  for (const key of ["queryNamePattern", "bodyKeyPattern"]) text(redact[key], `redact.${key}`);
  const dialects = record(root.streamDialects, "streamDialects");
  for (const name of ["default", "openai", "anthropic"]) dialect(dialects[name], `streamDialects.${name}`);
  const errors = record(root.errors, "errors");
  const byStatus = record(errors.byStatus, "errors.byStatus");
  const kinds = new Set<string>(ERROR_KINDS);
  const seenKinds = new Set<string>();
  for (const [status, kind] of Object.entries(byStatus)) {
    if (!/^[1-5]\d\d$/.test(status)) throw new ContractError(`errors.byStatus key ${status} is not an HTTP status`);
    if (typeof kind !== "string" || !kinds.has(kind)) throw new ContractError(`errors.byStatus.${status} is not an error kind`);
    if (seenKinds.has(kind)) throw new ContractError(`errors.byStatus maps two statuses to ${kind}`);
    seenKinds.add(kind);
  }
  const names = record(errors.names, "errors.names");
  for (const kind of Object.keys(names)) if (!kinds.has(kind)) throw new ContractError(`errors.names.${kind} is not an error kind`);
  for (const target of SDK_TARGETS) {
    const used = new Map<string, string>();
    for (const kind of ERROR_KINDS) {
      const row = record(names[kind], `errors.names.${kind}`);
      const name = row[target];
      text(name, `errors.names.${kind}.${target}`);
      const first = used.get(name as string);
      if (first) throw new ContractError(`errors.names: ${target} names ${first} and ${kind} both ${String(name)}`);
      used.set(name as string, kind);
    }
  }
  number(record(root.webhooks, "webhooks").toleranceS, "webhooks.toleranceS");
  return deepFreeze(raw as RuntimeContract);
}

/** Reads runtime/contract.json. Called from loadRuntimePacks (impure); never from generateKit. Throws on a schema mismatch. */
export function loadContract(packageRootDir: string): RuntimeContract {
  const path = join(packageRootDir, CONTRACT_FILE);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new ContractError(`cannot be read (${error instanceof Error ? error.message : String(error)})`);
  }
  return parseContract(raw);
}

/** Reads runtime/VERSION: one exact semver line. */
export function loadRuntimeVersion(packageRootDir: string): string {
  const value = readFileSync(join(packageRootDir, RUNTIME_VERSION_FILE), "utf8").trim();
  if (!/^\d+\.\d+\.\d+$/.test(value)) throw new Error(`${RUNTIME_VERSION_FILE} must hold one version like 1.0.0, got ${JSON.stringify(value)}`);
  return value;
}

/** The kind a status maps to by the contract's rule. */
export function errorKindOfStatus(contract: RuntimeContract, status: number): ErrorKind {
  return contract.errors.byStatus[String(status)] ?? (status >= contract.retry.minServerStatus ? "server" : "api");
}

/** The values of one kit's constants module. The only generated runtime input. Pure. */
export interface KitConstants {
  readonly product: string; readonly slug: string; readonly version: string; readonly runtimeVersion: string;
  readonly baseUrl: string;
  readonly baseUrlEnv: string; readonly credentialEnv: string; readonly extraCredentialEnv: Readonly<Record<string, string>>;
  readonly logEnv: string;
  /** KitIdentity.userAgent[target]. */
  readonly userAgent: string;
  /** "x-<slug>-client-"; absent when sdk.platformHeaders is false. */
  readonly platformHeaderPrefix?: string;
  readonly requestIdHeaders: readonly string[];
  readonly apiVersion?: { readonly header: string; readonly value: string };
  readonly authSchemes: readonly { readonly id: string; readonly placement: CredentialPlacement; readonly env: string }[];
  readonly authFallback?: { readonly placement: "bearer" | { header: string }; readonly env: string };
  /** TransportPlan.defaultAuth: the alternatives an operation whose descriptor has no `auth` sends. */
  readonly defaultAuth: readonly (readonly string[])[];
  /** True when every operation needs a credential: construct-time error. */
  readonly authRequired: boolean;
  readonly oauth?: { readonly tokenUrl: string; readonly scopes: readonly string[]; readonly clientIdEnv: string; readonly clientSecretEnv: string };
  readonly streamDialect: StreamDialect;
  /** "https://docs.example.com/errors/{code}". */
  readonly errorDocUrl?: string;
  /** Rendered whole, with idempotency.keyPrefix resolved; the runtime reads retry, timeouts and redact from it. */
  readonly contract: RuntimeContract;
}

const SLUG_MARK = "<slug>";

/** The contract with `<slug>` in idempotency.keyPrefix resolved. */
function contractFor(contract: RuntimeContract, slug: string): RuntimeContract {
  const prefix = contract.idempotency.keyPrefix;
  if (!prefix.startsWith(SLUG_MARK)) return contract;
  return { ...contract, idempotency: { ...contract.idempotency, keyPrefix: `${slug}${prefix.slice(SLUG_MARK.length)}` } };
}

export function kitConstants(model: ClientModel, contract: RuntimeContract, target: SdkTarget, runtimeVersion: string): KitConstants {
  const identity = model.identity;
  const transport = model.transport;
  const schemes = new Map<string, { id: string; placement: CredentialPlacement; env: string }>();
  let fallback: KitConstants["authFallback"];
  let required = model.operations.size > 0;
  for (const contractOp of model.operations.values()) {
    if (!contractOp.auth.required) required = false;
    for (const alternative of contractOp.auth.alternatives) {
      for (const entry of alternative) {
        if (!schemes.has(entry.scheme)) schemes.set(entry.scheme, { id: entry.scheme, placement: entry.placement, env: entry.env });
      }
    }
    if (!fallback && contractOp.auth.fallback) fallback = { placement: contractOp.auth.fallback.placement, env: contractOp.auth.fallback.env };
  }
  const named = typeof transport.streamDialect === "string" ? contract.streamDialects[transport.streamDialect] : transport.streamDialect;
  // A declared event that carries the dialect's error field as data: no in-data error is read (the error event still is).
  const shadowed = (path: readonly string[] | undefined): boolean => path !== undefined && (transport.eventFieldsShadowingErrors ?? []).includes(path[0]!);
  const { errorCodePath, errorMessagePath, ...rest } = named;
  const dialect: StreamDialect = shadowed(errorCodePath) ? rest : named;
  void errorMessagePath;
  return {
    product: identity.product,
    slug: identity.slug,
    version: identity.version,
    runtimeVersion,
    baseUrl: transport.baseUrl,
    baseUrlEnv: identity.baseUrlEnv,
    credentialEnv: identity.credentialEnv,
    extraCredentialEnv: { ...identity.extraCredentialEnv },
    logEnv: transport.logEnv,
    userAgent: identity.userAgent[target],
    ...(transport.platformHeaders ? { platformHeaderPrefix: `x-${identity.slug}-client-` } : {}),
    requestIdHeaders: [...new Set([...contract.requestIdHeaders, ...transport.requestIdHeaders])],
    ...(transport.apiVersion ? { apiVersion: { header: transport.apiVersion.header, value: transport.apiVersion.value } } : {}),
    authSchemes: [...schemes.values()],
    ...(fallback ? { authFallback: fallback } : {}),
    defaultAuth: transport.defaultAuth.map((group) => [...group]),
    authRequired: required,
    ...(transport.oauth
      ? { oauth: { tokenUrl: transport.oauth.tokenUrl, scopes: [...transport.oauth.scopes], clientIdEnv: transport.oauth.clientIdEnv, clientSecretEnv: transport.oauth.clientSecretEnv } }
      : {}),
    streamDialect: dialect,
    ...(transport.errorDocUrl ? { errorDocUrl: transport.errorDocUrl } : {}),
    contract: contractFor(contract, identity.slug),
  };
}
