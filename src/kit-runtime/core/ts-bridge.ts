/**
 * The generic SdkBridge over a kit's own TypeScript client (design-pr7 4.4; seam S6-1). PR 6's BaseClient
 * (runtime/ts/src/client.ts) has no call by key: it runs an operation from its descriptor, which the kit table carries
 * as OperationRow.sdk.descriptor. One kit runtime file serves every kit, so no per-kit bridge is generated.
 *
 * Per call the bridge makes a withOptions() copy of the client with the target's base URL and credential, the
 * caller's user agent, the deadline's signal, the remaining budget as the per-attempt timeout (seam S6-4: the runtime
 * has no total budget), and three observers: a hook that counts attempts, a fetch wrapper that records whether any
 * request reached the network, and a sleep that refuses a retry wait longer than the budget left. The client's own
 * hooks, fetch and sleep still run underneath. What it reports as sent is what it saw, never a guess.
 *
 * Errors are read by duck typing on the runtime's fields and its brand Symbol.for("lockstep.runtime.error")
 * (runtime/ts/src/errors.ts), so two copies of the runtime agree.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import { deadlineReasonOf } from "./deadline.js";
import { redact, untrusted, urlSecrets } from "./sanitize.js";
import type { OperationRow, OpKey, SdkDescriptorRow, TableSource } from "./row.js";
import type { AttemptInfo, SdkBridge, SdkCallInput, SdkCallOptions, SdkFailure, SdkNext, SdkPage, SdkResponseMeta } from "./sdk-bridge.js";
import { isPlainObject } from "./shapes.js";

/* ------------------------------------------------------------------------
 * The PR 6 client, structurally
 * --------------------------------------------------------------------- */

/** runtime/ts/src/descriptor.ts CallInput. */
export interface TsCallInput { path?: readonly unknown[]; params?: Readonly<Record<string, unknown>>; body?: unknown }
/** runtime/ts/src/descriptor.ts RequestOptions, the part the bridge sets. */
export interface TsRequestOptions {
  idempotencyKey?: string;
  maxRetries?: number;
  timeout?: number;
  headers?: Readonly<Record<string, string | null>>;
  signal?: AbortSignal;
  pageToken?: string;
}
interface TsHookContext { operationId: string; method: string; path: string; attempt: number }
/** runtime/ts/src/hooks.ts Hooks. */
export interface TsHooks {
  beforeRequest?(ctx: TsHookContext, request: Request): Request | void | Promise<Request | void>;
  afterResponse?(ctx: TsHookContext, response: Response): Response | void | Promise<Response | void>;
  onRetry?(ctx: TsHookContext, info: { attempt: number; delayMs: number; reason: string }): void;
  onError?(ctx: TsHookContext, error: unknown): void;
}
/** The ClientOptions fields the bridge reads or sets. */
export interface TsClientOptions {
  baseUrl?: string;
  apiKey?: string | (() => string | Promise<string>) | undefined;
  credentials?: Readonly<Record<string, string>>;
  maxRetries?: number;
  timeout?: number;
  fetch?: (request: Request) => Promise<Response>;
  hooks?: TsHooks;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  logLevel?: "off" | "error" | "warn" | "info" | "debug";
  logger?: { error(message: string): void; warn(message: string): void; info(message: string): void; debug(message: string): void };
}
/** runtime/ts/src/pagination.ts Page. */
export interface TsPage { readonly items: unknown[]; readonly body: unknown; readonly response: Response; readonly requestId: string | null; hasNextPage(): boolean; nextPageToken(): string | null }
/** runtime/ts/src/client.ts BaseClient, the methods the bridge calls. */
export interface TsClientLike {
  withOptions(options: TsClientOptions): TsClientLike;
  call(op: SdkDescriptorRow, input?: TsCallInput, options?: TsRequestOptions): { withResponse(): Promise<{ data: unknown; response: Response; requestId: string | null }> };
  list(op: SdkDescriptorRow, input?: TsCallInput, options?: TsRequestOptions): PromiseLike<TsPage>;
  stream(op: SdkDescriptorRow, input?: TsCallInput, options?: TsRequestOptions): PromiseLike<AsyncIterable<unknown>>;
}

export interface TsBridgeOptions {
  /** The fetch the client uses underneath; default: the client's own fetch option, else globalThis.fetch. */
  fetch?: (request: Request) => Promise<Response>;
  /** The client's own hooks, run under the bridge's; default: read from the client. */
  hooks?: TsHooks;
  /**
   * The SDK's own log lines (a front's --debug). Default: off, because the core reports deprecation and retries itself
   * and a raw log line can carry a hostile header value; each line given here has been through untrusted().
   */
  log?: { level: "error" | "warn" | "info" | "debug"; write(line: string): void };
}

/* ------------------------------------------------------------------------
 * What one call did
 * --------------------------------------------------------------------- */

const SENT_ORDER = { none: 0, maybe: 1, yes: 2 } as const;
type Sent = keyof typeof SENT_ORDER;

/** Error codes of a connection that failed before any request byte was written. */
const NOT_SENT_CODES = new Set([
  "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EAI_NONAME", "EAI_FAIL", "ENETUNREACH", "EHOSTUNREACH", "EADDRNOTAVAIL",
  "UND_ERR_CONNECT_TIMEOUT", "ERR_INVALID_URL", "CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "ERR_TLS_CERT_ALTNAME_INVALID",
]);

function codesOf(error: unknown): string[] {
  const out: string[] = [];
  for (let at = error, hops = 0; at !== null && typeof at === "object" && hops < 6; hops += 1) {
    const code = (at as { code?: unknown }).code;
    if (typeof code === "string") out.push(code);
    const errors = (at as { errors?: unknown }).errors;
    if (Array.isArray(errors)) for (const inner of errors) out.push(...codesOf(inner));
    at = (at as { cause?: unknown }).cause;
  }
  return out;
}

/** "none" when the failure happened before a connection carried any byte of the request, else "maybe". */
function sentOfFetchError(error: unknown): Sent {
  const codes = codesOf(error);
  return codes.length && codes.every((code) => NOT_SENT_CODES.has(code)) ? "none" : "maybe";
}

class Track {
  readonly start = performance.now();
  attempts = 0;
  sent: Sent = "none";
  armed = false;
  waitedMs = 0;
  lastStatus: number | undefined;
  lastHeaders: Record<string, string> | undefined;
  mark(value: Sent): void {
    if (SENT_ORDER[value] > SENT_ORDER[this.sent]) this.sent = value;
  }
  elapsed(): number {
    return performance.now() - this.start;
  }
}

/** A retry wait the budget cannot hold: refused before waiting. */
class BudgetError extends Error {
  constructor(readonly waitMs: number, readonly leftMs: number) {
    super(`the next try would wait ${Math.round(waitMs)} ms, more than the ${Math.max(0, Math.round(leftMs))} ms left`);
    this.name = "BudgetError";
  }
}

/** A failure of one bridge call, with what the bridge saw. Only classify() reads it. */
class TsBridgeError extends Error {
  constructor(readonly cause: unknown, readonly track: Track) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = "TsBridgeError";
  }
}

/** A bridge refusal before any request (a key the table does not have). */
class BridgeConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BridgeConfigError";
  }
}

function headersOf(headers: Headers | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  headers?.forEach((value, name) => {
    out[name.toLowerCase()] = value;
  });
  return out;
}

function sleepFor(ms: number, signal: AbortSignal | undefined): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, Math.max(0, ms));
    const abort = (): void => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
}

/* ------------------------------------------------------------------------
 * Input mapping
 * --------------------------------------------------------------------- */

/**
 * A multipart body with each file field given as text made a file: the SDK refuses text for a file part, and JSON
 * (an MCP tool's arguments, the CLI's --data) carries no bytes. The part holds the text as UTF-8 under the field's
 * name, typed application/octet-stream, the part lockstep check expects of the CLI and the MCP server.
 */
function withFileParts(descriptor: SdkDescriptorRow, body: unknown): unknown {
  const files = descriptor.body?.encoding === "multipart" ? descriptor.body.files : undefined;
  if (!files?.length || !isPlainObject(body)) return body;
  const asFile = (name: string, value: unknown): unknown => (typeof value === "string" ? new File([new TextEncoder().encode(value)], name) : value);
  let out: Record<string, unknown> | undefined;
  for (const name of files) {
    const value = body[name];
    if (!(typeof value === "string" || (Array.isArray(value) && value.some((item) => typeof item === "string")))) continue;
    out ??= { ...body };
    out[name] = Array.isArray(value) ? value.map((item) => asFile(name, item)) : asFile(name, value);
  }
  return out ?? body;
}

/** The neutral input as the runtime's CallInput: path values in descriptor path-field order, params by wire name. */
const SLOT_PLACES = new Set(["query", "body", "header"]);

/**
 * The edit an SDK page token stands for. The token is base64url JSON of the page step's edit (encodePageToken in
 * runtime/ts/src/pagination.ts); the SDK runtime and this runtime ship in the same kit, so this reads our own format.
 * Undefined for anything else.
 */
export function nextOf(token: string): SdkNext | undefined {
  let edit: unknown;
  try {
    edit = JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
  if (!isPlainObject(edit)) return undefined;
  if (edit.kind === "url") return typeof edit.url === "string" ? { kind: "url", url: edit.url } : undefined;
  const slot = edit.slot;
  if (edit.kind !== "set" || !isPlainObject(slot) || typeof slot.name !== "string" || typeof slot.in !== "string" || !SLOT_PLACES.has(slot.in)) return undefined;
  return { kind: "set", in: slot.in as "query" | "body" | "header", name: slot.name, value: edit.value };
}

export function toCallInput(descriptor: SdkDescriptorRow, input: SdkCallInput, pageSize?: number): TsCallInput {
  const path = descriptor.fields.filter((field) => field.in === "path").map((field) => input.path[field.wire]);
  const params: Record<string, unknown> = {};
  for (const field of descriptor.fields) {
    if (field.in === "path") continue;
    const from = field.in === "query" ? input.query : field.in === "header" ? input.headers : input.cookies;
    const value = from[field.wire];
    if (value !== undefined) params[field.wire] = value;
  }
  let body = withFileParts(descriptor, input.body);
  const limit = descriptor.page?.limit;
  if (pageSize !== undefined && limit) {
    if (limit.in === "body") body = { ...(isPlainObject(body) ? body : {}), [limit.name]: pageSize };
    else params[limit.name] = limit.in === "header" ? String(pageSize) : pageSize;
  }
  return { path, params, ...(body !== undefined ? { body } : {}) };
}

/* ------------------------------------------------------------------------
 * The bridge
 * --------------------------------------------------------------------- */

const BRAND = Symbol.for("lockstep.runtime.error");

interface RuntimeErrorLike { kind?: string; status?: number; code?: string; requestId?: string | null; retryable?: boolean; body?: unknown; headers?: Headers; message?: string; cause?: unknown }

function isRuntimeError(error: unknown): error is RuntimeErrorLike {
  return error !== null && typeof error === "object" && Array.isArray((error as Record<symbol, unknown>)[BRAND]);
}

function failureOf(cause: unknown, track: Track | undefined): SdkFailure {
  const sent = track?.sent ?? "maybe";
  const attempts = track?.attempts ?? 1;
  if (cause instanceof BridgeConfigError) return { kind: "config", code: "bridge", message: cause.message, retryable: false, sent: "none", attempts: 0 };
  if (cause instanceof BudgetError) {
    const status = track?.lastStatus;
    if (status !== undefined) {
      return {
        kind: "api",
        status,
        message: `the API answered ${status}${status === 429 ? " and asked to wait" : ""}; ${cause.message}`,
        retryable: true,
        ...(track?.lastHeaders ? { headers: track.lastHeaders } : {}),
        sent,
        attempts,
      };
    }
    return { kind: "timeout", message: cause.message, retryable: true, sent, attempts };
  }
  const why = deadlineReasonOf(cause);
  if (why !== undefined && !isRuntimeError(cause)) {
    return { kind: why === "timeout" ? "timeout" : "aborted", message: why === "timeout" ? "the time budget ran out" : `the call was ${why}`, retryable: why === "timeout", sent, attempts };
  }
  if (isRuntimeError(cause)) {
    const base = {
      message: typeof cause.message === "string" ? cause.message : "the SDK failed",
      ...(typeof cause.status === "number" ? { status: cause.status } : {}),
      ...(typeof cause.code === "string" ? { code: cause.code } : {}),
      ...(typeof cause.requestId === "string" ? { requestId: cause.requestId } : {}),
      retryable: cause.retryable === true,
      ...(cause.body !== undefined ? { body: cause.body } : {}),
      ...(cause.headers ? { headers: headersOf(cause.headers) } : {}),
      sent,
      attempts,
    };
    switch (cause.kind) {
      case "connection":
        return { ...base, kind: "network" };
      case "timeout":
        return { ...base, kind: "timeout" };
      case "aborted":
        return { ...base, kind: deadlineReasonOf(cause.cause) === "timeout" ? "timeout" : "aborted" };
      case "missing-credential":
        return { ...base, kind: "config", code: "missing-credential", sent: "none" };
      case "validation":
        // The runtime refuses before sending (a path value that would change the route, a bad page token).
        return { ...base, kind: "config", code: "validation", sent: track && track.attempts > 0 ? sent : "none" };
      default:
        return { ...base, kind: "api" };
    }
  }
  return { kind: "api", message: cause instanceof Error ? cause.message : String(cause), retryable: false, sent, attempts };
}

/** An SdkBridge over a PR 6 TypeScript client. `table` gives each key's descriptor. */
export function createTsBridge(client: TsClientLike, table: Pick<TableSource, "operation">, options: TsBridgeOptions = {}): SdkBridge {
  const own = (client as unknown as { options?: TsClientOptions }).options;
  const log = options.log;
  // One logger per call: the SDK's own lines can carry the URL or an error that quotes it, so each line is redacted
  // with the secrets of the call it belongs to.
  const loggerFor = (call: SdkCallOptions): TsClientOptions["logger"] => {
    if (!log) return undefined;
    const secrets = [...(call.credential ? [call.credential.value] : []), ...Object.values(call.extraCredentials ?? {}), ...urlSecrets(call.baseUrl)];
    const line = (message: string, ...rest: unknown[]): void => {
      const extra = rest.length ? ` ${rest.map((item) => (typeof item === "string" ? item : JSON.stringify(item))).join(" ")}` : "";
      log.write(untrusted(redact(`${message}${extra}`, secrets), "terminal", { maxChars: 2000 }));
    };
    return { error: line, warn: line, info: line, debug: line };
  };
  const baseFetch = options.fetch ?? own?.fetch ?? ((request: Request) => globalThis.fetch(request));
  const baseHooks = options.hooks ?? own?.hooks;

  const descriptorOf = async (key: OpKey): Promise<SdkDescriptorRow> => {
    let row: OperationRow | undefined;
    try {
      row = await table.operation(key);
    } catch (error) {
      throw new BridgeConfigError(`the kit table could not be read for ${key}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!row) throw new BridgeConfigError(`the kit table has no operation ${key}`);
    return row.sdk.descriptor;
  };

  const clientFor = (call: SdkCallOptions, track: Track): TsClientLike => {
    const fetch = async (request: Request): Promise<Response> => {
      if (!track.armed) return baseFetch(request);
      try {
        const response = await baseFetch(request);
        track.mark("yes");
        return response;
      } catch (error) {
        track.mark(sentOfFetchError(error));
        throw error;
      }
    };
    const hooks: TsHooks = {
      beforeRequest: (ctx, request) => {
        track.attempts += 1;
        track.armed = true;
        return baseHooks?.beforeRequest?.(ctx, request);
      },
      afterResponse: (ctx, response) => {
        track.lastStatus = response.status;
        track.lastHeaders = headersOf(response.headers);
        return baseHooks?.afterResponse?.(ctx, response);
      },
      onRetry: (ctx, info) => {
        track.armed = false;
        const status = /^status (\d+)$/.exec(info.reason);
        const attempt: AttemptInfo = {
          attempt: info.attempt,
          waitMs: info.delayMs,
          ...(status ? { status: Number(status[1]), reason: "status" as const } : info.reason === "timeout" ? { reason: "timeout" as const } : { reason: "network" as const }),
        };
        call.onAttempt?.(attempt);
        baseHooks?.onRetry?.(ctx, info);
      },
      onError: (ctx, error) => baseHooks?.onError?.(ctx, error),
    };
    const sleep = async (ms: number, signal?: AbortSignal): Promise<void> => {
      const left = call.totalTimeoutMs - track.elapsed();
      if (ms > left) throw new BudgetError(ms, left);
      await sleepFor(ms, signal ?? call.signal);
      track.waitedMs += ms;
    };
    // The target's credential replaces whatever the client was built with, an absent one included: the SDK then reads
    // only its own environment variables, the same ones resolveTarget read.
    return client.withOptions({
      baseUrl: call.baseUrl,
      apiKey: call.credential?.value,
      credentials: { ...(call.extraCredentials ?? {}) },
      ...(call.maxRetries !== undefined ? { maxRetries: call.maxRetries } : {}),
      timeout: Math.max(1, Math.floor(call.totalTimeoutMs)),
      fetch,
      hooks,
      sleep,
      logLevel: options.log?.level ?? "off",
      ...(log ? { logger: loggerFor(call) } : {}),
    });
  };

  const requestOptions = (call: SdkCallOptions, extra: { pageToken?: string } = {}): TsRequestOptions => ({
    signal: call.signal,
    timeout: Math.max(1, Math.floor(call.totalTimeoutMs)),
    ...(call.maxRetries !== undefined ? { maxRetries: call.maxRetries } : {}),
    ...(call.idempotencyKey !== undefined ? { idempotencyKey: call.idempotencyKey } : {}),
    headers: { "user-agent": call.userAgent },
    ...extra,
  });

  const metaOf = (response: Response, requestId: string | null, track: Track): SdkResponseMeta => ({
    status: response.status,
    headers: headersOf(response.headers),
    ...(requestId ? { requestId } : {}),
    attempts: track.attempts,
    waitedMs: track.waitedMs,
  });

  return {
    async call(key, input, call) {
      const track = new Track();
      try {
        const descriptor = await descriptorOf(key);
        const answer = await clientFor(call, track).call(descriptor, toCallInput(descriptor, input), requestOptions(call)).withResponse();
        let value = answer.data;
        if (descriptor.response.kind === "bytes" && value instanceof Response) value = new Uint8Array(await value.arrayBuffer());
        return { value, meta: metaOf(answer.response, answer.requestId, track) };
      } catch (error) {
        throw new TsBridgeError(error, track);
      }
    },
    async page(key, input, call): Promise<SdkPage> {
      const track = new Track();
      try {
        const descriptor = await descriptorOf(key);
        const page = await clientFor(call, track).list(descriptor, toCallInput(descriptor, input, call.pageSize), requestOptions(call, call.token !== undefined ? { pageToken: call.token } : {}));
        const token = page.nextPageToken();
        const next = token !== null ? nextOf(token) : undefined;
        return { items: [...page.items], body: page.body, meta: metaOf(page.response, page.requestId, track), hasNext: page.hasNextPage(), ...(token !== null ? { token } : {}), ...(next ? { next } : {}) };
      } catch (error) {
        throw new TsBridgeError(error, track);
      }
    },
    stream(key, input, call) {
      const track = new Track();
      return {
        [Symbol.asyncIterator]: () => {
          let inner: AsyncIterator<unknown> | undefined;
          return {
            next: async () => {
              try {
                if (!inner) {
                  const descriptor = await descriptorOf(key);
                  const events = await clientFor(call, track).stream(descriptor, toCallInput(descriptor, input), requestOptions(call));
                  inner = events[Symbol.asyncIterator]();
                }
                return await inner.next();
              } catch (error) {
                throw new TsBridgeError(error, track);
              }
            },
            return: async (value?: unknown) => {
              await inner?.return?.(value);
              return { done: true as const, value: undefined };
            },
          };
        },
      };
    },
    classify(error) {
      if (error instanceof TsBridgeError) return failureOf(error.cause, error.track);
      if (isRuntimeError(error)) return failureOf(error, undefined);
      return undefined;
    },
  };
}
