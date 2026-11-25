import { CONSTANTS } from "./constants.ts";
import { redactBody, redactHeaders } from "./redact.ts";
import { parseRetryAfter } from "./retry.ts";

// The error tree: one class per status family and per transport failure, a brand that works across
// copies of the package, and the message and request id every error carries. Bodies and headers are
// redacted before they are stored.

/** Response headers that carry a request id, in the order they are tried. */
export const REQUEST_ID_HEADERS = ["x-request-id", "request-id", "x-amzn-requestid", "x-amz-request-id", "x-correlation-id", "cf-ray"];

export function requestIdFrom(headers: Headers): string | undefined {
  for (const name of REQUEST_ID_HEADERS) {
    const value = headers.get(name);
    if (value) return value;
  }
  return undefined;
}

/** Shared by every copy of this package, so an error from the CJS build is still recognised by the ESM one. */
export const ERROR_BRAND = Symbol.for(`${CONSTANTS.slug}.error`);

export function errorCode(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const rec = body as Record<string, unknown>;
  const nested = rec.error && typeof rec.error === "object" ? rec.error as Record<string, unknown> : rec;
  const value = nested.code ?? rec.code;
  return typeof value === "string" ? value : undefined;
}

export function errorParam(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const rec = body as Record<string, unknown>;
  const nested = rec.error && typeof rec.error === "object" ? rec.error as Record<string, unknown> : rec;
  const value = nested.param ?? rec.param;
  return typeof value === "string" ? value : undefined;
}

export function apiErrorMessage(status: number, body: unknown, requestId?: string): string {
  const record = body && typeof body === "object" ? body as Record<string, unknown> : undefined;
  const nested = record?.error && typeof record.error === "object" ? record.error as Record<string, unknown> : undefined;
  const candidate = nested?.message ?? record?.message ?? (typeof record?.error === "string" ? record.error : undefined);
  const detail = typeof candidate === "string" ? candidate.replace(/\s+/g, " ").trim().slice(0, 512) : undefined;
  return [String(status), requestId, detail].filter(Boolean).join(" ");
}

export class ApiError extends Error {
  readonly status!: number;
  readonly body: unknown;
  readonly headers!: Record<string, string>;
  readonly code?: string;
  readonly type?: string;
  readonly requestId?: string;
  constructor(status: number, body: unknown, headers: Record<string, string> = {}, requestId?: string, code?: string, type?: string, cause?: unknown) {
    super(apiErrorMessage(status, redactBody(body), requestId));
    Object.assign(this, { name: "ApiError", status, body: redactBody(body), headers: redactHeaders(headers), requestId, code: code ?? errorCode(body), type });
    if (cause !== undefined) (this as Error & { cause?: unknown }).cause = cause;
    const lineage: string[] = [];
    for (let proto = Object.getPrototypeOf(this) as { constructor: { name: string } } | null; proto && proto !== Error.prototype; proto = Object.getPrototypeOf(proto) as typeof proto) lineage.push(proto.constructor.name);
    Object.defineProperty(this, ERROR_BRAND, { value: lineage });
  }
  /**
   * True when sending the same call again could succeed: connection failure, timeout, 408,
   * 409, 429 or 5xx. A server that answered `x-should-retry` decides, as it did for the retry.
   */
  get retryable(): boolean {
    const advice = this.headers?.["x-should-retry"];
    if (advice === "true") return true;
    if (advice === "false") return false;
    if (this.status === 0) return this.type === "timeout" || this.type === "connection_error";
    return this.status === 408 || this.status === 409 || this.status === 429 || this.status >= 500;
  }
  /**
   * Like instanceof, but also true for an error thrown by another copy of this package
   * (the CJS build next to the ESM one, or two installed versions).
   */
  static isInstance<T>(this: { readonly prototype: T; readonly name: string }, value: unknown): value is T {
    if (value instanceof (this as unknown as abstract new () => object)) return true;
    const lineage = value && typeof value === "object" ? (value as Record<symbol, unknown>)[ERROR_BRAND] : undefined;
    return Array.isArray(lineage) && lineage.includes(this.name);
  }
  toJSON(): { name: string; message: string; status: number; code?: string | undefined; type?: string | undefined; requestId?: string | undefined; retryable: boolean; body: unknown } {
    return { name: this.name, message: this.message, status: this.status, code: this.code, type: this.type, requestId: this.requestId, retryable: this.retryable, body: this.body };
  }
}

export class AuthenticationError extends ApiError {
  readonly type = "authentication_error";
}

export class AuthProviderError extends ApiError {
  readonly type = "auth_provider_error";
  constructor(message: string, cause?: unknown) {
    super(0, { error: message }, {}, undefined, undefined, "auth_provider_error", cause);
    this.name = "AuthProviderError";
    this.message = message;
  }
}

export class ForbiddenError extends ApiError {
  readonly type = "permission_error";
}

export class RateLimitError extends ApiError {
  readonly type = "rate_limit_error";
  retryAfter?: number | undefined;
}

export class BadRequestError extends ApiError {
  readonly type: string = "invalid_request";
  param?: string | undefined;
}

export class UnprocessableEntityError extends BadRequestError {
  readonly type = "unprocessable_entity";
}

export class TimeoutError extends ApiError {
  readonly type = "timeout";
  readonly aborted = false;
  constructor(cause?: unknown) {
    super(0, { error: "timeout" }, {}, undefined, undefined, "timeout", cause);
    this.name = "TimeoutError";
  }
}

export class RequestAbortedError extends ApiError {
  readonly type = "request_aborted";
  readonly aborted = true;
  constructor(cause?: unknown) {
    super(0, { error: "request aborted" }, {}, undefined, undefined, "request_aborted", cause);
    this.name = "RequestAbortedError";
  }
}

export class ApiConnectionError extends ApiError {
  readonly type = "connection_error";
  constructor(cause?: unknown) {
    super(0, { error: "connection failed" }, {}, undefined, undefined, "connection_error", cause);
    this.name = "ApiConnectionError";
  }
}

export class InternalServerError extends ApiError {
  readonly type = "server_error";
}

export class ResponseDecodeError extends ApiError {
  readonly type = "response_decode_error";
  constructor(status: number, body: unknown, headers: Record<string, string>, requestId?: string, cause?: unknown) {
    super(status, body, headers, requestId, undefined, "response_decode_error", cause);
    this.name = "ResponseDecodeError";
  }
}

export class NotFoundError extends ApiError {
  readonly type = "not_found";
}

export class ConflictError extends ApiError {
  readonly type = "conflict";
}

/** HTTP was 200 but the declared response envelope reported failure (e.g. { ok: false }). */
export class LogicalError extends ApiError {
  readonly type = "logical_error";
  constructor(status: number, body: unknown, headers: Record<string, string> = {}, requestId?: string) {
    super(status, body, headers, requestId, errorCode(body), "logical_error");
    this.name = "LogicalError";
  }
}

export class GraphqlError extends ApiError {
  readonly type = "graphql_error";
  readonly errors: unknown[];
  readonly partialData: unknown;
  constructor(status: number, errors: unknown[], partialData: unknown, headers: Record<string, string> = {}, requestId?: string) {
    super(status, { errors }, headers, requestId, undefined, "graphql_error");
    this.name = "GraphqlError";
    this.errors = redactBody(errors) as unknown[];
    this.partialData = redactBody(partialData);
  }
}

export function errorFromStatus(status: number, body: unknown, requestId?: string, headers: Record<string, string> = {}): ApiError {
  if (status === 401) {
    const err = new AuthenticationError(status, body, headers, requestId, errorCode(body), "authentication_error");
    err.name = "AuthenticationError";
    return err;
  }
  // 403 is authenticated-but-forbidden. Kept distinct so a retry policy that refreshes the
  // token on 401 does not loop forever on a permission error re-auth cannot fix.
  if (status === 403) {
    const err = new ForbiddenError(status, body, headers, requestId, errorCode(body), "permission_error");
    err.name = "ForbiddenError";
    return err;
  }
  if (status === 429) {
    const err = new RateLimitError(status, body, headers, requestId, errorCode(body), "rate_limit_error");
    err.name = "RateLimitError";
    err.retryAfter = parseRetryAfter(headers);
    return err;
  }
  if (status === 400) {
    const err = new BadRequestError(status, body, headers, requestId, errorCode(body), "invalid_request");
    err.name = "BadRequestError";
    err.param = errorParam(body);
    return err;
  }
  if (status === 422) {
    const err = new UnprocessableEntityError(status, body, headers, requestId, errorCode(body), "unprocessable_entity");
    err.name = "UnprocessableEntityError";
    err.param = errorParam(body);
    return err;
  }
  if (status === 404) {
    const err = new NotFoundError(status, body, headers, requestId, errorCode(body), "not_found");
    err.name = "NotFoundError";
    return err;
  }
  if (status === 409) {
    const err = new ConflictError(status, body, headers, requestId, errorCode(body), "conflict");
    err.name = "ConflictError";
    return err;
  }
  if (status >= 500) {
    const err = new InternalServerError(status, body, headers, requestId, errorCode(body), "server_error");
    err.name = "InternalServerError";
    return err;
  }
  return new ApiError(status, body, headers, requestId);
}
