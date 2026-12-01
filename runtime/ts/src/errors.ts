import type { ErrorKind, KitConstants } from "./descriptor.ts";
import { redactBody, redactHeaders, redactText } from "./redact.ts";

// The error tree (design 5.6): one class per error kind, named as runtime/contract.json names them for
// TypeScript, a brand that makes isInstance work across two copies of the package, and the safe message
// every error carries. A generated kit adds one subclass per declared error code; it extends the class of
// the kind its status maps to and is found through the code table the client is built with.

/** Shared by every copy of this runtime, so an error from the CJS build is recognised by the ESM one. */
export const ERROR_BRAND = Symbol.for("lockstep.runtime.error");

export interface ApiErrorInit {
  readonly message: string;
  readonly status?: number | undefined;
  readonly code?: string | undefined;
  readonly requestId?: string | null | undefined;
  readonly retryable?: boolean | undefined;
  readonly body?: unknown;
  readonly headers?: Headers | undefined;
  readonly docUrl?: string | undefined;
  readonly cause?: unknown;
}

/**
 * Body is the error body's type: unknown in the runtime, the API's declared error schema in a kit that declares one
 * (ApiErrorClassOf). The body is the response decoded like a success body (JSON, else text), redacted.
 */
export class ApiError<Body = unknown> extends Error {
  readonly status: number | undefined;
  readonly code: string | undefined;
  readonly requestId: string | null;
  readonly retryable: boolean;
  readonly body: Body;
  readonly headers: Headers | undefined;
  readonly docUrl: string | undefined;
  /** The kind of this class; a subclass sets it. */
  get kind(): ErrorKind {
    return "api";
  }
  constructor(init: ApiErrorInit) {
    super(init.message, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = new.target.name;
    this.status = init.status;
    this.code = init.code;
    this.requestId = init.requestId ?? null;
    this.retryable = init.retryable ?? false;
    this.body = init.body as Body;
    this.headers = init.headers;
    this.docUrl = init.docUrl;
    const lineage: string[] = [];
    for (let proto = Object.getPrototypeOf(this) as { constructor: { name: string } } | null; proto && proto !== Error.prototype; proto = Object.getPrototypeOf(proto) as typeof proto) lineage.push(proto.constructor.name);
    Object.defineProperty(this, ERROR_BRAND, { value: lineage });
  }
  /** Like instanceof, but also true for an error thrown by another copy of this runtime. */
  static isInstance<T>(this: { readonly prototype: T; readonly name: string }, value: unknown): value is T {
    if (value instanceof (this as unknown as abstract new (...args: never[]) => object)) return true;
    const lineage = value !== null && typeof value === "object" ? (value as Record<symbol, unknown>)[ERROR_BRAND] : undefined;
    return Array.isArray(lineage) && lineage.includes(this.name);
  }
  toJSON(): Record<string, unknown> {
    return { name: this.name, kind: this.kind, message: this.message, status: this.status, code: this.code, requestId: this.requestId, retryable: this.retryable, docUrl: this.docUrl };
  }
}

export class BadRequestError<Body = unknown> extends ApiError<Body> { override get kind(): ErrorKind { return "bad-request"; } }
export class AuthenticationError<Body = unknown> extends ApiError<Body> { override get kind(): ErrorKind { return "authentication"; } }
export class ForbiddenError<Body = unknown> extends ApiError<Body> { override get kind(): ErrorKind { return "permission-denied"; } }
export class NotFoundError<Body = unknown> extends ApiError<Body> { override get kind(): ErrorKind { return "not-found"; } }
export class ConflictError<Body = unknown> extends ApiError<Body> { override get kind(): ErrorKind { return "conflict"; } }
export class UnprocessableEntityError<Body = unknown> extends ApiError<Body> { override get kind(): ErrorKind { return "unprocessable"; } }
export class RateLimitError<Body = unknown> extends ApiError<Body> { override get kind(): ErrorKind { return "rate-limit"; } }
export class InternalServerError<Body = unknown> extends ApiError<Body> { override get kind(): ErrorKind { return "server"; } }
export class ApiConnectionError extends ApiError { override get kind(): ErrorKind { return "connection"; } }
export class TimeoutError extends ApiConnectionError { override get kind(): ErrorKind { return "timeout"; } }
export class RequestAbortedError extends ApiError { override get kind(): ErrorKind { return "aborted"; } }
export class RedirectRefusedError extends ApiError { override get kind(): ErrorKind { return "redirect-refused"; } }
export class MissingCredentialError extends ApiError { override get kind(): ErrorKind { return "missing-credential"; } }
export class ResponseDecodeError extends ApiError { override get kind(): ErrorKind { return "decode"; } }
export class ValidationError extends ApiError { override get kind(): ErrorKind { return "validation"; } }
export class StreamError extends ApiError { override get kind(): ErrorKind { return "stream"; } }
/**
 * A 2xx whose body reports failure through the success field the spec declares (`{ "ok": false }`, DECISIONS.md S5).
 * Its kind is "api", the kind of a failure the contract gives no class of its own.
 */
export class LogicalError extends ApiError {}

export type ApiErrorClass = new (init: ApiErrorInit) => ApiError;

/**
 * An error class as a kit with a declared error schema exports it: the runtime's own class, so instanceof and
 * isInstance behave as before, typed so that narrowing gives Instance (ApiError<Body> or a status class of it) and
 * `body` reads as the declared schema.
 */
export interface ApiErrorClassOf<Body, Instance extends ApiError<Body> = ApiError<Body>> {
  new (init: ApiErrorInit): Instance;
  readonly prototype: Instance;
  isInstance(value: unknown): value is Instance;
}

/** A runtime error class (ApiError by default) typed with a kit's declared error body; generated code calls it. */
export function typedApiError<Body, Instance extends ApiError<Body> = ApiError<Body>>(cls: ApiErrorClass = ApiError): ApiErrorClassOf<Body, Instance> {
  return cls as unknown as ApiErrorClassOf<Body, Instance>;
}

/** The class of each kind (the contract's errors.names[kind].ts; a test holds the two together). */
export const KIND_CLASSES: Readonly<Record<ErrorKind, ApiErrorClass>> = {
  "bad-request": BadRequestError,
  authentication: AuthenticationError,
  "permission-denied": ForbiddenError,
  "not-found": NotFoundError,
  conflict: ConflictError,
  unprocessable: UnprocessableEntityError,
  "rate-limit": RateLimitError,
  server: InternalServerError,
  api: ApiError,
  connection: ApiConnectionError,
  timeout: TimeoutError,
  aborted: RequestAbortedError,
  "redirect-refused": RedirectRefusedError,
  "missing-credential": MissingCredentialError,
  decode: ResponseDecodeError,
  validation: ValidationError,
  stream: StreamError,
};

export function kindOfStatus(constants: KitConstants, status: number): ErrorKind {
  return constants.contract.errors.byStatus[String(status)] ?? (status >= constants.contract.retry.minServerStatus ? "server" : "api");
}

/** The first response header of constants.requestIdHeaders that is present. */
export function requestIdOf(constants: KitConstants, headers: Headers): string | null {
  for (const name of constants.requestIdHeaders) {
    const value = headers.get(name);
    if (value) return value;
  }
  return null;
}

/** A value at a path of plain objects, or undefined. */
export function valueAt(value: unknown, path: readonly (string | number)[]): unknown {
  let at = value;
  for (const key of path) {
    if (at === null || typeof at !== "object") return undefined;
    at = (at as Record<string | number, unknown>)[key];
  }
  return at;
}

const CODE_PATHS: readonly (readonly string[])[] = [["error", "code"], ["error", "type"], ["code"], ["type"], ["error_code"], ["errorCode"], ["name"]];
const MESSAGE_PATHS: readonly (readonly string[])[] = [["error", "message"], ["message"], ["detail"], ["error_message"], ["errorMessage"], ["error_description"], ["title"], ["error"]];

function firstString(body: unknown, paths: readonly (readonly string[])[]): string | undefined {
  for (const path of paths) {
    const value = valueAt(body, path);
    if (typeof value === "string" && value) return value;
  }
  return undefined;
}

/** Whether a server answer may be sent again: x-should-retry decides, else the contract's status table. */
export function retryableStatus(constants: KitConstants, status: number, headers: Headers): boolean {
  const advice = headers.get(constants.contract.retry.headers.shouldRetry)?.toLowerCase();
  if (advice === "true") return true;
  if (advice === "false") return false;
  return constants.contract.retry.statuses.includes(status) || status >= constants.contract.retry.minServerStatus;
}

export interface ErrorOfResponse {
  readonly constants: KitConstants;
  readonly status: number;
  readonly statusText?: string;
  readonly headers: Headers;
  readonly body: unknown;
  /** Credential values the request carried: removed from the message and the stored body. */
  readonly secrets: readonly string[];
  /** Generated per-code subclasses, keyed by error code. */
  readonly codeClasses?: Readonly<Record<string, ApiErrorClass>> | undefined;
}

/** The error a non-2xx response becomes (design 5.6). */
export function errorOfResponse(input: ErrorOfResponse): ApiError {
  const { constants, status, headers, secrets } = input;
  const body = redactBody(input.body, constants, secrets);
  const code = firstString(body, CODE_PATHS);
  const detail = firstString(body, MESSAGE_PATHS) ?? (typeof body === "string" && body.trim() ? body.trim().slice(0, 512) : undefined) ?? input.statusText ?? "";
  const requestId = requestIdOf(constants, headers);
  const docUrl = code && constants.errorDocUrl ? constants.errorDocUrl.split("{code}").join(encodeURIComponent(code)) : undefined;
  const head = code ? `${status} ${code}` : String(status);
  const text = [`${head}: ${detail.replace(/\s+/g, " ").trim()}`, requestId ? ` (request id ${requestId})` : "", docUrl ? ` See ${docUrl}` : ""].join("");
  const kind = kindOfStatus(constants, status);
  const Class = (code ? input.codeClasses?.[code] : undefined) ?? KIND_CLASSES[kind];
  // The headers the error keeps are redacted like its body, as in Python: an error is safe to log.
  return new Class({ message: redactText(text, secrets), status, code, requestId, retryable: retryableStatus(constants, status, headers), body, headers: new Headers(redactHeaders(headers, constants)), docUrl });
}

/** A transport failure: the message of the cause with every credential value removed. */
export function transportError(Class: ApiErrorClass, what: string, cause: unknown, secrets: readonly string[]): ApiError {
  const reason = cause instanceof Error ? (cause.cause instanceof Error ? `${cause.message}: ${cause.cause.message}` : cause.message) : String(cause ?? "");
  const retryable = Class === ApiConnectionError || Class === TimeoutError;
  return new Class({ message: redactText(reason ? `${what}: ${reason}` : what, secrets), retryable, cause });
}
