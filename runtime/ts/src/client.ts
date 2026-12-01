import { APIPromise, parseJson, type CallHandle } from "./api-promise.ts";
import { Credentials, type Placed } from "./auth.ts";
import { JSON_NULL, type CallInput, type ClientOptions, type KitConstants, type OperationDescriptor, type RequestOptions } from "./descriptor.ts";
import { ApiConnectionError, ApiError, LogicalError, RedirectRefusedError, RequestAbortedError, ResponseDecodeError, TimeoutError, ValidationError, errorOfResponse, requestIdOf, retryableStatus, transportError, type ApiErrorClass } from "./errors.ts";
import type { HookContext } from "./hooks.ts";
import { LevelLogger, consoleLogger, logLevelOf } from "./log.ts";
import { TokenSource } from "./oauth.ts";
import { endSpan, startSpan } from "./otel.ts";
import { PagePromise, applyEdit, decodePageToken, fetchPage, firstRequest, type PageFetch, type PageRequest } from "./pagination.ts";
import { envValue, isBrowser, platformHeaders } from "./platform.ts";
import { redactHeaders, redactUrl } from "./redact.ts";
import { acceptOf, encodeBody, encodeQuery, fillPath, queryPairs, splitInput, type SplitInput } from "./request.ts";
import { IDEMPOTENCY_HEADER, RetryBudget, isSafeMethod, mintIdempotencyKey, retryDelay, sleep } from "./retry.ts";
import { Stream } from "./streaming.ts";
import type { EncodedBody } from "./multipart.ts";

// BaseClient (design 4.12 and 5.1 to 5.6): the descriptor entry points a generated method calls, one call each.
// It owns transport, auth, retries, redirects, decode, errors, hooks, logging and spans. No state of one call is
// kept on the client: the request id travels on the result and on errors.

/** What a generated client adds when it builds its BaseClient. */
export interface BaseClientExtras {
  /** Per-code error subclasses (TransportPlan.errorCodes), keyed by error code. */
  readonly errorCodes?: Readonly<Record<string, ApiErrorClass>>;
}

/** State a client shares with its withOptions copies. */
interface Shared {
  readonly budget: RetryBudget;
  readonly warned: Set<string>;
  tokens: TokenSource | undefined;
  tokenKey: string;
}

/** Methods keep working when pulled off a resource, as in const { list } = client.items. */
export function bindMethods(target: object): void {
  const proto = Object.getPrototypeOf(target) as Record<string, unknown>;
  for (const name of Object.getOwnPropertyNames(proto)) {
    const member = proto[name];
    if (name !== "constructor" && typeof member === "function") {
      Object.defineProperty(target, name, { value: (member as (...args: unknown[]) => unknown).bind(target), writable: true, configurable: true });
    }
  }
}

interface Prepared extends SplitInput {
  /** Replaces the path and query: a link or next URL page. */
  readonly url?: string | undefined;
  /** A literal path (the request() escape hatch), joined to the base URL with the usual query. */
  readonly rawPath?: string | undefined;
}

interface Sent {
  readonly response: Response;
  /** The body, read inside the attempt for buffered kinds; undefined for a stream or a download. */
  readonly bytes: Uint8Array<ArrayBuffer> | undefined;
  readonly url: URL;
  readonly requestId: string | null;
  readonly abort: () => void;
  readonly placed: Placed;
  readonly signal: AbortSignal | undefined;
  /** The per-attempt timeout, also the idle limit of one stream read. */
  readonly timeout: number;
}

type Outcome = { readonly response: Response; readonly bytes: Uint8Array<ArrayBuffer> | undefined; readonly url: URL; readonly placed: Placed } | { readonly error: ApiError; readonly candidate: boolean };

const BUFFERED = new Set(["json", "empty", "text", "jsonOrSse"]);
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;

function joinUrl(baseUrl: string, path: string): URL {
  return new URL(baseUrl.replace(/\/+$/, "") + (path.startsWith("/") ? path : `/${path}`));
}

function isJsonType(type: string): boolean {
  const media = type.split(";")[0]!.trim().toLowerCase();
  return media === "application/json" || media.endsWith("+json");
}

function boundary(): string {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  return `lockstep-${[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

function setHeaders(headers: Headers, values: Readonly<Record<string, string | null>> | undefined): void {
  for (const [name, value] of Object.entries(values ?? {})) {
    if (value === null) headers.delete(name);
    else headers.set(name, value);
  }
}

/** The parsed GraphQL envelope, or the text when it is not JSON (then it carries no data and fails). */
function graphqlEnvelope(text: string): unknown {
  try {
    return parseJson(text);
  } catch {
    return text;
  }
}

export abstract class BaseClient {
  readonly baseUrl!: string;
  protected readonly options!: ClientOptions;
  protected readonly constants!: KitConstants;
  private extras!: BaseClientExtras;
  private shared!: Shared;
  private credentials!: Credentials;
  private logger!: LevelLogger;

  /** Throws MissingCredentialError when the API needs a credential and none resolves (design 5.3). */
  protected constructor(options: ClientOptions | undefined, constants: KitConstants, extras: BaseClientExtras = {}) {
    this.init(options ?? {}, constants, extras, undefined);
  }

  private init(options: ClientOptions, constants: KitConstants, extras: BaseClientExtras, shared: Shared | undefined): void {
    if (isBrowser() && !options.dangerouslyAllowBrowser) {
      throw new ValidationError({ message: `${constants.product}: this client is running in a browser, where its credential would be visible to every visitor. Pass dangerouslyAllowBrowser: true if that is intended.` });
    }
    const self = this as unknown as { baseUrl: string; options: ClientOptions; constants: KitConstants };
    self.options = options;
    self.constants = constants;
    self.baseUrl = options.baseUrl ?? envValue(constants.baseUrlEnv) ?? constants.baseUrl;
    this.extras = extras;
    const clientId = options.clientId ?? (constants.oauth ? envValue(constants.oauth.clientIdEnv) : undefined);
    const clientSecret = options.clientSecret ?? (constants.oauth ? envValue(constants.oauth.clientSecretEnv) : undefined);
    const tokenKey = `${self.baseUrl}\0${clientId ?? ""}\0${clientSecret ?? ""}`;
    this.shared = shared ?? { budget: new RetryBudget(constants.contract), warned: new Set(), tokens: undefined, tokenKey: "" };
    if (this.shared.tokenKey !== tokenKey || !this.shared.tokens) {
      this.shared.tokens = constants.oauth && clientId && clientSecret
        ? new TokenSource(constants, constants.oauth, clientId, clientSecret, () => this.baseUrl, (request) => this.fetchOnce(request))
        : undefined;
      this.shared.tokenKey = tokenKey;
    }
    this.credentials = new Credentials(constants, options, this.shared.tokens);
    this.credentials.check();
    this.logger = new LevelLogger(logLevelOf(constants, options.logLevel), options.logger ?? consoleLogger(), constants.product);
  }

  /** A copy with some options changed. The original is not touched; the retry budget and OAuth token are shared. */
  withOptions(options: Partial<ClientOptions>): this {
    const copy = Object.create(Object.getPrototypeOf(this)) as this;
    const merged: ClientOptions = { ...this.options, ...options, defaultHeaders: { ...this.options.defaultHeaders, ...options.defaultHeaders }, defaultQuery: { ...this.options.defaultQuery, ...options.defaultQuery } };
    (copy as unknown as BaseClient).init(merged, this.constants, this.extras, this.shared);
    return copy;
  }

  /** One JSON (or text, bytes, empty) operation. */
  call<T>(op: OperationDescriptor, input: CallInput = {}, options: RequestOptions = {}): APIPromise<T> {
    return new APIPromise<T>(() => this.handle<T>(op, this.prepare(op, input), options, this.flagOn(op, input)));
  }

  /** An event stream operation (sse, or jsonOrSse with its flag set for you). */
  stream<Event>(op: OperationDescriptor, input: CallInput = {}, options: RequestOptions = {}): APIPromise<Stream<Event>> {
    let prepared = this.prepare(op, input);
    if (op.response.kind === "jsonOrSse") {
      const flag = op.response.flag;
      if (flag.in === "body") prepared = { ...prepared, body: { ...(prepared.body as Record<string, unknown> | undefined), [flag.name]: true } };
      else prepared = { ...prepared, query: [...prepared.query.filter(([name]) => name !== flag.name), [flag.name, "true"]] };
    }
    return new APIPromise<Stream<Event>>(() => this.handle<Stream<Event>>(op, prepared, options, true));
  }

  /** The dual-mode operation (design 5.5): the caller's flag decides between a value and a stream. */
  callOrStream<T, Event>(op: OperationDescriptor, input: CallInput = {}, options: RequestOptions = {}): APIPromise<T> | APIPromise<Stream<Event>> {
    return this.flagOn(op, input) ? this.stream<Event>(op, input, options) : this.call<T>(op, input, options);
  }

  /** A list operation: lazy, a Page per request, every item across pages when iterated. */
  list<Item, Body = unknown>(op: OperationDescriptor, input: CallInput = {}, options: RequestOptions = {}): PagePromise<Item, Body> {
    return new PagePromise<Item, Body>(async () => {
      if (!op.page) throw new ValidationError({ message: `${op.id} is not a list operation` });
      const context: PageFetch = {
        op,
        fetch: async (request) => {
          const prepared: Prepared = { ...this.prepare(op, { ...input, params: request.params, body: request.body }), url: request.url };
          const sent = await this.send(op, prepared, options, false);
          return { handle: this.handleOf<unknown>(op, sent, false), url: sent.url };
        },
        warn: (message) => this.logger.log("warn", `${op.id}: ${message}`),
      };
      let first: PageRequest = { params: input.params ?? {}, body: input.body };
      first = options.pageToken ? applyEdit(first, decodePageToken(options.pageToken)) : firstRequest(op.page.step, first);
      const page = await fetchPage<Item, Body>(context, first);
      return { requestId: page.requestId, response: () => page.response, parse: () => Promise.resolve(page) };
    });
  }

  /** The untyped escape hatch: any method and path, with the same auth, retries and errors. */
  request<T = unknown>(method: string, path: string, input: { query?: Readonly<Record<string, unknown>>; body?: unknown; headers?: Readonly<Record<string, string>> } = {}, options: RequestOptions = {}): APIPromise<T> {
    const lower = method.toLowerCase() as OperationDescriptor["method"];
    const op: OperationDescriptor = { id: "request", key: `${method.toUpperCase()} ${path}`, method: lower, path, fields: [], response: { kind: "json" }, retry: isSafeMethod(method) ? "safe" : "never" };
    const query: Array<[string, string]> = [];
    for (const [name, value] of Object.entries(input.query ?? {})) query.push(...queryPairs(name, value));
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(input.headers ?? {})) headers[name.toLowerCase()] = value;
    // JSON_NULL is the JSON null body here too, as in the body option.
    const prepared: Prepared = { pathValues: {}, query, joined: {}, headers, cookies: [], body: input.body === JSON_NULL ? null : input.body, rawPath: path };
    return new APIPromise<T>(() => this.handle<T>(op, prepared, options, false));
  }

  /** Generated alias methods and deprecated operations warn once per client through this. */
  protected warnOnce(key: string, message: string): void {
    if (this.shared.warned.has(key)) return;
    this.shared.warned.add(key);
    this.logger.log("warn", message);
  }

  private flagOn(op: OperationDescriptor, input: CallInput): boolean {
    if (op.response.kind === "sse") return true;
    if (op.response.kind !== "jsonOrSse") return false;
    const flag = op.response.flag;
    const has = (from: unknown): from is Record<string, unknown> => from !== null && typeof from === "object" && flag.name in from;
    if (flag.in !== "body") return has(input.params) && input.params[flag.name] === true;
    // The body is built from params' body fields and the body (splitInput, the body winning): the flag is read the same way.
    if (has(input.body)) return input.body[flag.name] === true;
    return has(input.params) && input.params[flag.name] === true;
  }

  private prepare(op: OperationDescriptor, input: CallInput): Prepared {
    return splitInput(op, input.path, input.params, input.body);
  }

  private async handle<T>(op: OperationDescriptor, prepared: Prepared, options: RequestOptions, streaming: boolean): Promise<CallHandle<T>> {
    const sent = await this.send(op, prepared, options, streaming);
    return this.handleOf<T>(op, sent, streaming);
  }

  private handleOf<T>(op: OperationDescriptor, sent: Sent, streaming: boolean): CallHandle<T> {
    let parsed: Promise<T> | undefined;
    const response = (): Response => (sent.bytes === undefined ? sent.response : new Response(sent.bytes.byteLength ? sent.bytes.slice() : null, { status: sent.response.status, statusText: sent.response.statusText, headers: sent.response.headers }));
    return {
      requestId: sent.requestId,
      response,
      parse: () => (parsed ??= this.decode<T>(op, sent, streaming)),
    };
  }

  private async decode<T>(op: OperationDescriptor, sent: Sent, streaming: boolean): Promise<T> {
    const { response, bytes } = sent;
    const kind = op.response.kind;
    if (streaming || kind === "sse") {
      // A stream needs an event stream; any other answer is refused at open, as in Python and Go.
      const media = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
      if (media !== "text/event-stream") {
        sent.abort();
        throw new ResponseDecodeError({ message: `${this.constants.product}: ${op.id}: expected text/event-stream, got ${media || "no content type"}`, status: response.status, requestId: sent.requestId, headers: response.headers });
      }
      const reconnect = op.retry === "safe" || op.retry === "idempotent" ? (lastEventId: string) => this.reopen(op, sent, lastEventId) : undefined;
      return new Stream({ response, requestId: sent.requestId, dialect: this.constants.streamDialect, abort: sent.abort, signal: sent.signal, idleTimeoutMs: sent.timeout, reconnect, secrets: sent.placed.secrets }) as T;
    }
    if (kind === "bytes") return response as T;
    // A GraphQL answer is the envelope whatever its content type; an empty one carries no data and fails.
    if (op.graphql && kind !== "text") return this.graphqlData(op, op.graphql.field, bytes?.byteLength ? graphqlEnvelope(new TextDecoder().decode(bytes)) : undefined, sent) as T;
    if (kind === "empty" || bytes === undefined || bytes.byteLength === 0) return undefined as T;
    const text = new TextDecoder().decode(bytes);
    if (kind === "text") return text as T;
    const type = response.headers.get("content-type") ?? "";
    if (isJsonType(type) || (!type && /^\s*[[{"]/.test(text))) {
      let value: unknown;
      try {
        value = parseJson(text);
      } catch (cause) {
        throw new ResponseDecodeError({ message: `${this.constants.product}: the ${op.id} response is not valid JSON`, status: response.status, requestId: sent.requestId, headers: response.headers, cause });
      }
      if (op.graphql) return this.graphqlData(op, op.graphql.field, value, sent) as T;
      if (op.logicalError !== undefined && value !== null && typeof value === "object" && !Array.isArray(value) && (value as Record<string, unknown>)[op.logicalError] === false) {
        const reason = (value as Record<string, unknown>)["error"];
        throw new LogicalError({ message: `${this.constants.product}: ${op.id}: the answer has ${op.logicalError}: false${typeof reason === "string" ? ` (${reason})` : ""}`, status: response.status, code: typeof reason === "string" ? reason : undefined, requestId: sent.requestId, headers: response.headers, body: value });
      }
      return value as T;
    }
    if (type.toLowerCase().startsWith("text/") || !type) return text as T;
    // An undeclared binary body is returned as bytes, never decoded as text (design 5.5).
    return bytes as T;
  }

  /** A GraphQL answer: `data[field]`, or an ApiError carrying the first message when `errors` is not empty. */
  private graphqlData(op: OperationDescriptor, field: string, value: unknown, sent: Sent): unknown {
    const envelope = value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    const errors = Array.isArray(envelope["errors"]) ? (envelope["errors"] as unknown[]) : [];
    if (errors.length) {
      const first = errors[0];
      const message = first !== null && typeof first === "object" && typeof (first as Record<string, unknown>)["message"] === "string" ? String((first as Record<string, unknown>)["message"]) : "the GraphQL answer carries errors";
      throw new ApiError({ message: `${this.constants.product}: ${op.id}: ${message}`, status: sent.response.status, requestId: sent.requestId, headers: sent.response.headers, body: value });
    }
    const data = envelope["data"];
    // A field that never arrived is a failure, not undefined (DECISIONS 2026-08-25).
    if (data === null || typeof data !== "object" || Array.isArray(data) || !(field in data)) {
      throw new ResponseDecodeError({ message: `${this.constants.product}: ${op.id}: the GraphQL answer carried neither data for "${field}" nor an error`, status: sent.response.status, requestId: sent.requestId, headers: sent.response.headers, body: value });
    }
    return (data as Record<string, unknown>)[field];
  }

  private async reopen(op: OperationDescriptor, sent: Sent, lastEventId: string): Promise<Response> {
    const headers = new Headers({ "last-event-id": lastEventId, accept: "text/event-stream", "user-agent": this.constants.userAgent });
    await this.credentials.place(op, new URL(sent.url), headers, sent.signal);
    const response = await this.fetchOnce(new Request(sent.url, { method: "GET", headers, redirect: "manual", ...(sent.signal ? { signal: sent.signal } : {}) }));
    if (!response.ok) throw errorOfResponse({ constants: this.constants, status: response.status, statusText: response.statusText, headers: response.headers, body: await response.text().catch(() => ""), secrets: sent.placed.secrets });
    return response;
  }

  private timeoutOf(options: RequestOptions): number {
    return options.timeout ?? this.options.timeout ?? this.constants.contract.timeouts.requestMs;
  }

  private fetchOnce(request: Request): Promise<Response> {
    const fetcher = this.options.fetch ?? ((value: Request) => globalThis.fetch(value));
    return fetcher(request);
  }

  private buildUrl(op: OperationDescriptor, prepared: Prepared, options: RequestOptions): URL {
    if (prepared.url !== undefined) return new URL(prepared.url);
    const url = joinUrl(this.baseUrl, prepared.rawPath ?? fillPath(op.path, prepared.pathValues));
    // forEach, not the iterator: the runtime compiles under a consumer lib without DOM.Iterable.
    let params: Array<[string, string]> = [];
    url.searchParams.forEach((value, name) => params.push([name, value]));
    const set = (pairs: Array<[string, string]>, replace: boolean): void => {
      if (replace) {
        const names = new Set(pairs.map(([key]) => key));
        params = params.filter(([name]) => !names.has(name));
      }
      params.push(...pairs);
    };
    set(Object.entries(this.options.defaultQuery ?? {}), false);
    set(prepared.query, true);
    // After the caller's params: a loose object that names a dispatch key cannot turn this call into another operation.
    set(Object.entries(op.dispatch?.query ?? {}), true);
    const extra: Array<[string, string]> = [];
    for (const [name, value] of Object.entries(options.query ?? {})) extra.push(...queryPairs(name, value));
    set(extra, true);
    // Written by hand, not through searchParams: the commas between a form array's items stay literal.
    url.search = encodeQuery(params, prepared.joined);
    return url;
  }

  private baseHeaders(op: OperationDescriptor, prepared: Prepared, streaming: boolean, encoded: EncodedBody | undefined): Headers {
    const headers = new Headers();
    headers.set("user-agent", this.constants.userAgent);
    if (this.constants.platformHeaderPrefix) {
      for (const [name, value] of Object.entries(platformHeaders(this.constants.platformHeaderPrefix, this.constants.contract.platform.suffixes, this.constants.version))) headers.set(name, value);
    }
    headers.set("accept", acceptOf(op, streaming));
    if (this.constants.apiVersion) headers.set(this.constants.apiVersion.header, this.options.apiVersion ?? this.constants.apiVersion.value);
    setHeaders(headers, this.options.defaultHeaders);
    for (const [name, value] of Object.entries(prepared.headers)) headers.set(name, value);
    for (const [name, value] of Object.entries(op.dispatch?.headers ?? {})) headers.set(name, value);
    if (prepared.cookies.length) headers.set("cookie", prepared.cookies.map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`).join("; "));
    if (encoded) headers.set("content-type", encoded.contentType);
    return headers;
  }

  /**
   * The headers the caller set: default headers, declared header parameters and per-call headers. A credential does
   * not replace them; it does replace the runtime's own (a key sent as User-Agent), as in Python and Go.
   */
  private heldHeaders(prepared: Prepared, options: RequestOptions): ReadonlySet<string> {
    const held = new Set<string>();
    for (const values of [this.options.defaultHeaders, prepared.headers, options.headers]) {
      for (const [name, value] of Object.entries(values ?? {})) {
        if (value === null) held.delete(name.toLowerCase());
        else held.add(name.toLowerCase());
      }
    }
    return held;
  }

  /** 5.1 and 5.2: build the request once, send it with retries, the redirect rule and the per-attempt timeout. */
  private async send(op: OperationDescriptor, prepared: Prepared, options: RequestOptions, streaming: boolean): Promise<Sent> {
    const contract = this.constants.contract;
    const method = op.method.toUpperCase();
    const url = this.buildUrl(op, prepared, options);
    // The body option is the whole body: it replaces the body fields, and JSON_NULL is the JSON null value.
    const payload = options.body === undefined ? prepared.body : options.body === JSON_NULL ? null : options.body;
    const encoded = method === "GET" || method === "HEAD" ? undefined : encodeBody(op, payload, boundary);
    const base = this.baseHeaders(op, prepared, streaming, encoded);
    const held = this.heldHeaders(prepared, options);
    const keyHeader = op.idempotency?.header ?? IDEMPOTENCY_HEADER;
    const key = options.idempotencyKey ?? base.get(keyHeader) ?? (op.idempotency?.mint ? (this.options.idempotencyKey?.() ?? mintIdempotencyKey(contract)) : undefined);
    const maxRetries = options.maxRetries ?? this.options.maxRetries ?? contract.retry.maxRetries;
    const timeout = this.timeoutOf(options);
    const span = startSpan(this.options.tracer, `${this.constants.slug}.${op.id}`, { "http.request.method": method, "url.template": op.path, "lockstep.operation": op.id });
    let retries = 0;
    let slept = 0;
    let oauthRetried = false;
    for (let attempt = 0; ; attempt += 1) {
      const context: HookContext = { operationId: op.id, method, path: op.path, attempt };
      const attemptSpan = startSpan(this.options.tracer, `${this.constants.slug}.${op.id} attempt`, { "lockstep.attempt": attempt });
      const outcome = await this.attempt(op, url, base, held, encoded, options, key, keyHeader, attempt, timeout, streaming, context);
      if ("response" in outcome) {
        endSpan(attemptSpan, { "http.response.status_code": outcome.response.status });
        endSpan(span, { "http.response.status_code": outcome.response.status, "lockstep.attempts": attempt + 1 });
        this.noticeDeprecation(op, outcome.response.headers);
        const controller = (outcome as { abort?: () => void }).abort;
        return { response: outcome.response, bytes: outcome.bytes, url: outcome.url, requestId: requestIdOf(this.constants, outcome.response.headers), abort: controller ?? (() => undefined), placed: outcome.placed, signal: options.signal, timeout };
      }
      const { error } = outcome;
      endSpan(attemptSpan, { "http.response.status_code": error.status }, error);
      // A 401 on an OAuth token: drop it and send once more, whatever the retry class.
      if (error.status === 401 && this.shared.tokens && !oauthRetried && (error as ApiError & { oauth?: boolean }).oauth) {
        oauthRetried = true;
        this.shared.tokens.invalidate();
        continue;
      }
      const delay = retryDelay(contract, retries, error.headers);
      const allowed = outcome.candidate && retries < maxRetries && (encoded?.replayable ?? true)
        && (op.retry === "safe" || op.retry === "idempotent" || key !== undefined)
        && slept + delay <= contract.retry.maxTotalDelayMs && this.shared.budget.take();
      if (!allowed) {
        endSpan(span, { "http.response.status_code": error.status, "lockstep.attempts": attempt + 1 }, error);
        this.options.hooks?.onError?.(context, error);
        this.logger.log("debug", `${op.id} failed: ${error.message}`);
        throw error;
      }
      retries += 1;
      slept += delay;
      const reason = error.status !== undefined ? `status ${error.status}` : error.kind;
      this.options.hooks?.onRetry?.(context, { attempt: retries, delayMs: Math.round(delay), reason });
      this.logger.log("info", `${op.id}: retrying after ${reason} in ${Math.round(delay)} ms (retry ${retries} of ${maxRetries})`);
      await (this.options.sleep ?? sleep)(delay, options.signal);
    }
  }

  private noticeDeprecation(op: OperationDescriptor, headers: Headers): void {
    if (op.deprecated !== undefined) {
      this.warnOnce(`operation:${op.id}`, `${op.id} is deprecated${typeof op.deprecated === "string" ? `: ${op.deprecated}` : ""}`);
    }
    const notes = this.constants.contract.deprecation.headers.map((name) => [name, headers.get(name)] as const).filter(([, value]) => value);
    if (notes.length) this.warnOnce(`header:${op.id}`, `the server reports ${op.id} as deprecated (${notes.map(([name, value]) => `${name}: ${value}`).join(", ")})`);
  }

  private async attempt(op: OperationDescriptor, url: URL, base: Headers, held: ReadonlySet<string>, encoded: EncodedBody | undefined, options: RequestOptions, key: string | undefined, keyHeader: string, attempt: number, timeout: number, streaming: boolean, context: HookContext): Promise<Outcome & { abort?: () => void }> {
    const controller = new AbortController();
    const caller = options.signal;
    const onCallerAbort = (): void => controller.abort(caller?.reason);
    if (caller?.aborted) return { error: new RequestAbortedError({ message: "the request was aborted before it was sent", cause: caller.reason }), candidate: false };
    caller?.addEventListener("abort", onCallerAbort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeout);
    const release = (): void => {
      clearTimeout(timer);
    };
    const sentUrl = new URL(url);
    const headers = new Headers(base);
    let placed: Placed = { secrets: [], oauth: false };
    try {
      placed = await this.credentials.place(op, sentUrl, headers, controller.signal, held);
      setHeaders(headers, options.headers);
      if (key !== undefined) headers.set(keyHeader, key);
      if (attempt > 0) headers.set(this.constants.contract.retry.attemptHeader, String(attempt));
      let request = new Request(sentUrl, {
        ...this.options.fetchOptions,
        method: op.method.toUpperCase(),
        headers,
        redirect: "manual",
        signal: controller.signal,
        ...(encoded ? { body: encoded.body, ...(encoded.replayable ? {} : { duplex: "half" }) } : {}),
      } as RequestInit);
      const replaced = await this.options.hooks?.beforeRequest?.(context, request);
      if (replaced) request = replaced;
      if (this.logger.enabled("debug")) this.logger.log("debug", `${request.method} ${redactUrl(request.url, this.constants)}`, { headers: redactHeaders(request.headers, this.constants) });
      let response = await this.follow(op, request, placed, encoded);
      const after = await this.options.hooks?.afterResponse?.(context, response);
      if (after) response = after;
      this.logger.log("debug", `${request.method} ${redactUrl(request.url, this.constants)} -> ${response.status}`);
      const final = new URL(response.url || request.url);
      if (response.status >= 400) {
        const text = await response.text();
        release();
        let body: unknown = text;
        if (text) {
          try {
            body = parseJson(text);
          } catch {
            /* the error body stays text */
          }
        }
        const error = errorOfResponse({ constants: this.constants, status: response.status, statusText: response.statusText, headers: response.headers, body, secrets: placed.secrets, codeClasses: this.extras.errorCodes });
        if (placed.oauth) Object.defineProperty(error, "oauth", { value: true });
        return { error, candidate: retryableStatus(this.constants, response.status, response.headers) };
      }
      if (!streaming && BUFFERED.has(op.response.kind)) {
        const bytes = new Uint8Array(await response.arrayBuffer());
        release();
        caller?.removeEventListener("abort", onCallerAbort);
        return { response, bytes, url: final, placed };
      }
      release();
      return { response, bytes: undefined, url: final, placed, abort: () => controller.abort() };
    } catch (cause) {
      release();
      caller?.removeEventListener("abort", onCallerAbort);
      if (cause instanceof ApiError && !(cause instanceof ApiConnectionError)) return { error: cause, candidate: false };
      if (caller?.aborted) return { error: new RequestAbortedError({ message: "the request was aborted", cause: caller.reason }), candidate: false };
      if (timedOut) return { error: transportError(TimeoutError, `the request timed out after ${timeout} ms`, undefined, placed.secrets), candidate: true };
      return { error: transportError(ApiConnectionError, "the connection failed", cause, placed.secrets), candidate: true };
    }
  }

  /** The redirect rule (design 5.3): same origin followed, at most 5; another origin only for a GET or HEAD download, with no credential. */
  private async follow(op: OperationDescriptor, first: Request, placed: Placed, encoded: EncodedBody | undefined): Promise<Response> {
    let request = first;
    for (let hops = 0; ; hops += 1) {
      const response = await this.fetchOnce(request);
      const location = response.headers.get("location");
      if (!REDIRECTS.has(response.status) || !location) return response;
      await response.body?.cancel().catch(() => undefined);
      if (hops >= MAX_REDIRECTS) throw new RedirectRefusedError({ message: `${op.id}: more than ${MAX_REDIRECTS} redirects`, status: response.status });
      const from = new URL(request.url);
      const next = new URL(location, from);
      let method = request.method;
      let body: EncodedBody["body"] | undefined;
      if (response.status === 303 || ((response.status === 301 || response.status === 302) && method !== "GET" && method !== "HEAD")) method = "GET";
      else if (method !== "GET" && method !== "HEAD" && encoded) {
        if (!encoded.replayable) throw new RedirectRefusedError({ message: `${op.id}: a streamed body cannot be sent again to ${next.origin}`, status: response.status });
        body = encoded.body;
      }
      const headers = new Headers(request.headers);
      if (next.origin !== from.origin) {
        const download = op.response.kind === "bytes" || op.response.kind === "text";
        if ((method !== "GET" && method !== "HEAD") || !download) {
          throw new RedirectRefusedError({ message: `${op.id}: the server redirected to another origin (${next.origin}); the request was not followed`, status: response.status });
        }
        const names = this.credentials.credentialNames();
        for (const name of names.headers) headers.delete(name);
        if (this.constants.apiVersion) headers.delete(this.constants.apiVersion.header);
        for (const name of names.query) next.searchParams.delete(name);
      } else {
        for (const name of this.credentials.credentialNames().query) {
          const value = from.searchParams.get(name);
          if (value !== null && placed.secrets.includes(value) && !next.searchParams.has(name)) next.searchParams.set(name, value);
        }
      }
      if (method === "GET" || method === "HEAD") headers.delete("content-type");
      request = new Request(next, { method, headers, redirect: "manual", signal: request.signal, ...(body ? { body } : {}) });
    }
  }
}
