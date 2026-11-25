import { APIPromise, type APIResponseHandle } from "./api-promise.ts";
import { AUTH_QUERY_NAMES, DEFAULT_AUTH_REQUIREMENTS, applyAuth } from "./auth.ts";
import { CONSTANTS } from "./constants.ts";
import type { AuthRequirementSpec, ClientOptions, RequestOptions, RequestSpec } from "./descriptor.ts";
import { ApiConnectionError, ApiError, GraphqlError, LogicalError, RequestAbortedError, ResponseDecodeError, TimeoutError, errorFromStatus, requestIdFrom } from "./errors.ts";
import { envValue } from "./platform.ts";
import { redactBody, redactHeaders, redactUrl } from "./redact.ts";
import { type BodyEncoding, type HeaderBag, defaultBaseUrl, prepareRequest } from "./request.ts";
import { RETRY_DEFAULTS, applyIdempotencyKey, backoffDelay, isUnsafe, parseRetryAfter, responseDelay, retryLimit, retryableStatus, sleep } from "./retry.ts";

/** Milliseconds one attempt may take, body read included, when neither the client nor the call sets timeout. */
const DEFAULT_TIMEOUT_MS = 80_000;

/** Methods keep working when pulled off the resource, as in const { list } = client.items. */
export function bindMethods(target: object): void {
  const proto = Object.getPrototypeOf(target) as Record<string, unknown>;
  for (const name of Object.getOwnPropertyNames(proto)) {
    const member = proto[name];
    if (name !== "constructor" && typeof member === "function") {
      Object.defineProperty(target, name, { value: (member as (...args: unknown[]) => unknown).bind(target), writable: true, configurable: true });
    }
  }
}

/**
 * The transport every resource sends through: auth, retries, timeouts and errors.
 * It knows no operation, so a bundle that imports one resource carries only this and that resource.
 */
export class BaseClient {
  lastRequest?: { method: string; url: string; headers: Record<string, string>; body?: unknown };
  lastResponse?: { status: number; headers: Record<string, string>; requestId?: string | undefined; graphqlErrors?: unknown[] | undefined };
  /** Id of the last SSE event yielded. Pass it back as Last-Event-ID to resume. */
  lastEventId?: string;
  readonly options: ClientOptions & { baseUrl: string };
  /**
   * Checks a decoded response against the API's schemas. The full client sets it. A core
   * used on its own leaves it unset, so a bundle of one resource does not carry every schema.
   */
  responseValidator?: ((operationId: string, value: unknown) => void) | undefined;
  constructor(options: ClientOptions = {}) {
    if (options.maxRetries !== undefined && (!Number.isInteger(options.maxRetries) || options.maxRetries < 0)) throw new TypeError("maxRetries must be a non-negative integer");
    if (options.timeout !== undefined && (!Number.isFinite(options.timeout) || options.timeout <= 0)) throw new TypeError("timeout must be a positive number");
    if (options.fetch && options.transport) throw new TypeError("provide fetch or transport, not both");
    // An explicit credential always wins. The environment is read only when the caller passed none.
    const token = options.token ?? options.apiKey ?? (options.auth === undefined ? envValue(CONSTANTS.credentialEnv) : undefined);
    this.options = { ...options, ...(token === undefined ? {} : { token }), baseUrl: options.baseUrl ?? defaultBaseUrl() };
  }

  /** Release client-owned resources. The fetch transport owns no persistent handle. */
  close(): void {}

  /** Run response validation for one operation when the validate option is on. */
  checkResponse(operationId: string, value: unknown): void {
    if (!this.options.validate) return;
    if (!this.responseValidator) throw new TypeError("validate is on but no response schemas are loaded: use the full client, or set responseValidator");
    this.responseValidator(operationId, value);
  }

  /**
   * A copy of this client with some options replaced. The original is not changed.
   *
   * @example
   * const result = await client.withOptions({ timeout: 10_000 }).call("GET", "/");
   */
  withOptions(options: ClientOptions): this {
    const Self = this.constructor as new (options: ClientOptions) => this;
    const merged: ClientOptions = { ...this.options, ...options };
    // The stored token is the resolved credential, so a new apiKey must replace it.
    if (options.apiKey !== undefined && options.token === undefined) merged.token = options.apiKey;
    // Headers add to the client's own; a header set to undefined is dropped.
    if (options.headers) merged.headers = { ...this.options.headers, ...options.headers };
    // fetch and transport are one choice: setting one replaces the other.
    if (options.transport) delete merged.fetch;
    if (options.fetch) delete merged.transport;
    const next = new Self(merged);
    next.responseValidator ??= this.responseValidator;
    return next;
  }

  /**
   * Call a path the SDK has no method for yet. Auth, retries, timeouts and typed errors all apply.
   *
   * @example
   * const result = await client.call<{ id: string }>("POST", "/v1/new-thing", { body: { name: "a" } });
   */
  call<T = unknown>(method: string, path: string, params: RequestOptions & { body?: unknown } = {}): APIPromise<T> {
    const { body, ...opts } = params;
    const verb = method.toUpperCase();
    return this.request<T>(verb, path, body, undefined, verb === "GET" || verb === "HEAD", undefined, undefined, opts, "", undefined, undefined, undefined, DEFAULT_AUTH_REQUIREMENTS);
  }

  /** Send one request described by name. The generated resources call this. */
  execute<T>(spec: RequestSpec): APIPromise<T> {
    const sent = this.request<T>(spec.method, spec.path, spec.body, spec.query, spec.idempotent ?? false, spec.headers, spec.cookies, spec.opts, spec.bodyEncoding ?? "", spec.accept, spec.logicalError, spec.graphql, spec.auth ?? DEFAULT_AUTH_REQUIREMENTS, spec.raw ?? false);
    const operationId = spec.check;
    if (operationId === undefined) return sent;
    return sent.map((value) => {
      this.checkResponse(operationId, value);
      return value;
    });
  }

  /** The positional request primitive under execute(). Prefer a resource method, or call() for an undeclared path. */
  request<T>(method: string, path: string, body?: unknown, query?: object, retry = false, extraHeaders?: HeaderBag, extraCookies?: HeaderBag, opts?: RequestOptions, bodyEncoding: BodyEncoding = "", accept?: string, logicalError?: string, graphql?: { query: string; field: string }, authRequirements: AuthRequirementSpec[] = [], ownedStream = false): APIPromise<T> {
    return new APIPromise(this.requestResult<T>(method, path, body, query, retry, extraHeaders, extraCookies, opts, bodyEncoding, accept, logicalError, graphql, authRequirements, ownedStream));
  }

  private async send(url: URL, init: RequestInit, attempt: number): Promise<Response> {
    let current = new URL(url);
    let currentInit = init;
    for (let redirects = 0; redirects <= 5; redirects += 1) {
      const request = new Request(current, { ...currentInit, redirect: "manual" });
      const response = await this.settleOnAbort(this.options.transport
        ? this.options.transport.send(request, { attempt })
        : (this.options.fetch ?? globalThis.fetch)(request), currentInit.signal);
      if (![301, 302, 303, 307, 308].includes(response.status)) return response;
      const location = response.headers.get("location");
      if (!location) return response;
      if (redirects === 5) throw new ApiConnectionError(new Error("too many redirects"));
      const next = new URL(location, current);
      if (next.origin !== current.origin) {
        await response.body?.cancel().catch(() => {});
        throw new ApiConnectionError(new Error("refused cross-origin redirect from authenticated SDK request"));
      }
      for (const name of AUTH_QUERY_NAMES) {
        if (next.searchParams.has(name)) continue;
        for (const value of current.searchParams.getAll(name)) next.searchParams.append(name, value);
      }
      await response.body?.cancel().catch(() => {});
      if (response.status === 303 || ((response.status === 301 || response.status === 302) && currentInit.method === "POST")) {
        currentInit = { ...currentInit, method: "GET", body: null };
      }
      current = next;
    }
    throw new ApiConnectionError(new Error("too many redirects"));
  }

  /**
   * Settles when the signal aborts, whatever the fetch or transport does. A Request follows
   * the SDK's signal only through a weak reference, so after a garbage collection a custom
   * fetch that waits on request.signal never hears the timeout, and a transport may ignore
   * the signal outright. A response that arrives after the abort has its body cancelled.
   */
  private settleOnAbort(pending: Promise<Response>, signal: AbortSignal | null | undefined): Promise<Response> {
    if (!signal) return pending;
    return new Promise<Response>((resolve, reject) => {
      const abort = () => {
        reject(signal.reason ?? new Error("request aborted"));
        void pending.then((late) => late.body?.cancel().catch(() => {}), () => {});
      };
      if (signal.aborted) {
        abort();
        return;
      }
      signal.addEventListener("abort", abort, { once: true });
      pending.then(
        (response) => { signal.removeEventListener("abort", abort); resolve(response); },
        (error: unknown) => { signal.removeEventListener("abort", abort); reject(error); },
      );
    });
  }

  private async requestResult<T>(method: string, path: string, body?: unknown, query?: object, retry = false, extraHeaders?: HeaderBag, extraCookies?: HeaderBag, opts?: RequestOptions, bodyEncoding: BodyEncoding = "", accept?: string, logicalError?: string, graphql?: { query: string; field: string }, authRequirements: AuthRequirementSpec[] = [], ownedStream = false): Promise<APIResponseHandle<T>> {
    const prepared = prepareRequest(this.options, { method, path, body, query, extraHeaders, extraCookies, opts, bodyEncoding, accept, graphql });
    const { url: baseUrl, headers: baseHeaders, dropped: droppedHeaders, payload, formBody } = prepared;
    const unsafe = isUnsafe(method);
    const hasKey = applyIdempotencyKey(baseHeaders, unsafe, opts?.idempotencyKey) !== undefined;
    const maxRetries = retryLimit({ unsafe, idempotent: retry, hasKey, requestMaxRetries: opts?.maxRetries, clientMaxRetries: this.options.maxRetries });
    const timeoutMs = opts?.timeout ?? this.options.timeout ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new TypeError("timeout must be a positive number");
    const maxElapsedTime = opts?.maxElapsedTime ?? this.options.retryPolicy?.maxElapsedTime ?? Number.POSITIVE_INFINITY;
    if (Number.isNaN(maxElapsedTime) || maxElapsedTime <= 0) throw new TypeError("maxElapsedTime must be a positive number");
    const replayable = retry || !unsafe || hasKey;
    const started = Date.now();
    let last: ApiError | undefined;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const url = new URL(baseUrl);
      const headers = { ...baseHeaders };
      // Lets the API owner tell a retry from new traffic.
      if (attempt > 0) headers[RETRY_DEFAULTS.attemptHeader] = String(attempt);
      const controller = new AbortController();
      let timedOut = false;
      const attemptDeadline = Date.now() + timeoutMs;
      const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
      const onAbort = () => controller.abort();
      if (opts?.signal) {
        if (opts.signal.aborted) {
          clearTimeout(timer);
          throw new RequestAbortedError(opts.signal.reason);
        }
        opts.signal.addEventListener("abort", onAbort, { once: true });
      }
      try {
        await applyAuth(this.options, url, headers, authRequirements, { attempt, signal: controller.signal }, () => timedOut);
        for (const key of Object.keys(headers)) if (droppedHeaders.has(key.toLowerCase())) delete headers[key];
      } catch (cause) {
        clearTimeout(timer);
        opts?.signal?.removeEventListener("abort", onAbort);
        throw cause;
      }
      this.lastRequest = { method, url: redactUrl(url, path), headers: redactHeaders(headers), body: redactBody(payload) };
      let response: Response;
      try {
        response = await this.send(url, {
          method,
          headers,
          body: payload === undefined ? null : bodyEncoding !== "" ? formBody ?? null : JSON.stringify(payload),
          signal: controller.signal,
        }, attempt);
      } catch (err) {
        clearTimeout(timer);
        opts?.signal?.removeEventListener("abort", onAbort);
        if (opts?.signal?.aborted) throw new RequestAbortedError(opts.signal.reason ?? err);
        const failure = timedOut ? new TimeoutError(err) : err instanceof ApiError ? err : new ApiConnectionError(err);
        last = failure;
        if (!replayable || attempt >= maxRetries) throw failure;
        const delay = this.options.retryPolicy?.backoff?.({ attempt, error: failure }) ?? backoffDelay(attempt);
        if (Date.now() - started + delay > maxElapsedTime) throw failure;
        await sleep(delay, opts?.signal, this.options.retryPolicy);
        continue;
      }
      const responseHeaders = Object.fromEntries(response.headers.entries());
      const requestId = requestIdFrom(response.headers);
      if (response.ok && accept === "text/event-stream" && !(response.headers.get("content-type") ?? "").toLowerCase().includes("text/event-stream")) {
        this.lastResponse = { status: response.status, headers: redactHeaders(responseHeaders), requestId };
        const bodyStream = response.body;
        // Not awaited: a cloned body never settles its cancel, and the call must still fail.
        if (bodyStream) void bodyStream.cancel().catch(() => {});
        clearTimeout(timer);
        opts?.signal?.removeEventListener("abort", onAbort);
        throw new ResponseDecodeError(response.status, { error: "expected text/event-stream" }, responseHeaders, requestId);
      }
      if (response.ok) {
        const responseMetadata = { status: response.status, headers: redactHeaders(responseHeaders), requestId, graphqlErrors: undefined as unknown[] | undefined };
        this.lastResponse = responseMetadata;
        clearTimeout(timer);
        opts?.signal?.removeEventListener("abort", onAbort);
        const rawResponse = response;
        let dataPromise: Promise<T> | undefined;
        const data = (): Promise<T> => {
          dataPromise ??= (async () => {
            // Parsing owns a clone for ordinary calls. Raw REST access instead transfers
            // body ownership at headers. Re-arm only the remaining attempt budget so a
            // lazy body read cannot double the configured timeout.
            const response = ownedStream ? rawResponse : rawResponse.clone();
            const finish = (value: T): T => value;
            const remaining = attemptDeadline - Date.now();
            if (opts?.signal?.aborted) {
              controller.abort();
              throw new RequestAbortedError(opts.signal.reason);
            }
            if (remaining <= 0) {
              timedOut = true;
              controller.abort();
              throw new TimeoutError(new Error("response body read timed out"));
            }
            let bodyAbort: "caller" | "timeout" | undefined;
            const bodyTimer = setTimeout(() => {
              if (bodyAbort === undefined) bodyAbort = "timeout";
              timedOut = true;
              controller.abort();
            }, remaining);
            const onBodyAbort = () => {
              if (bodyAbort === undefined) bodyAbort = "caller";
              controller.abort();
            };
            opts?.signal?.addEventListener("abort", onBodyAbort, { once: true });
            try {
              // Only parse JSON when the response says it is JSON. A text/plain or octet-stream 2xx
              // must come back as text, not throw a SyntaxError. A raw call and an event stream hand
              // back the Response itself.
              const ctype = response.headers.get("content-type") ?? "";
              if (ownedStream) return finish(response as T);
              if ((response.status === 204 || response.status === 205) && graphql) {
                throw new GraphqlError(response.status, [{ message: "GraphQL response was empty" }], undefined, Object.fromEntries(response.headers.entries()), requestId);
              }
              if (response.status === 204 || response.status === 205) return finish(undefined as T);
              if (ctype.includes("text/event-stream")) return finish(response as T);
              if (!graphql && ctype && !/\bjson\b/i.test(ctype)) return finish(await response.text() as T);
              // The body is read as text first. An empty 2xx body is no body: it resolves to
              // undefined, never to a decode error raised after the server has done the work.
              const okText = await response.text();
              if (!graphql && okText.trim() === "") return finish(undefined as T);
              const okData = JSON.parse(okText) as unknown;
              if (graphql) {
                const envelope = okData && typeof okData === "object" && !Array.isArray(okData)
                  ? okData as { data?: Record<string, unknown> | null; errors?: unknown[] }
                  : undefined;
                const errors = envelope?.errors;
                const data = envelope?.data;
                const value = data && typeof data === "object" && !Array.isArray(data)
                  ? data[graphql.field]
                  : undefined;
                if (Array.isArray(errors) && errors.length) {
                  responseMetadata.graphqlErrors = redactBody(errors) as unknown[];
                  throw new GraphqlError(response.status, errors, data, Object.fromEntries(response.headers.entries()), requestId);
                }
                if (value === undefined) {
                  throw new GraphqlError(
                    response.status,
                    [{ message: `GraphQL response carried neither data for "${graphql.field}" nor an error` }],
                    data,
                    Object.fromEntries(response.headers.entries()),
                    requestId,
                  );
                }
                return finish(value as T);
              }
              // A 200 whose declared envelope reports failure (Slack: { ok: false }) is thrown, not returned.
              if (logicalError && okData !== null && typeof okData === "object" && (okData as Record<string, unknown>)[logicalError] === false) {
                throw new LogicalError(response.status, okData, Object.fromEntries(response.headers.entries()), requestId);
              }
              return finish(okData as T);
            } catch (cause) {
              if (cause instanceof ApiError) throw cause;
              if (bodyAbort === "caller" || (bodyAbort === undefined && opts?.signal?.aborted)) throw new RequestAbortedError(opts?.signal?.reason ?? cause);
              if (bodyAbort === "timeout" || timedOut) throw new TimeoutError(cause);
              throw new ResponseDecodeError(response.status, { error: "invalid response body" }, responseHeaders, requestId, cause);
            } finally {
              clearTimeout(bodyTimer);
              opts?.signal?.removeEventListener("abort", onBodyAbort);
            }
          })();
          return dataPromise;
        };
        const prepareRaw = graphql
          ? async (): Promise<void> => { await data(); }
          : async (): Promise<void> => {};
        return Object.freeze({ response: rawResponse, requestId, ownedStream, prepareRaw, data });
      }
      const responseClone = response.clone();
      const responseMetadata = { status: response.status, headers: redactHeaders(responseHeaders), requestId, graphqlErrors: undefined as unknown[] | undefined };
      this.lastResponse = responseMetadata;
      let parsed: unknown = undefined;
      let rawError: string;
      try {
        rawError = await response.text();
      } catch (cause) {
        clearTimeout(timer);
        opts?.signal?.removeEventListener("abort", onAbort);
        if (opts?.signal?.aborted) throw new RequestAbortedError(opts.signal.reason ?? cause);
        if (timedOut) throw new TimeoutError(cause);
        throw new ApiConnectionError(cause);
      }
      if (rawError) {
        try { parsed = JSON.parse(rawError); } catch { parsed = rawError; }
      }
      clearTimeout(timer);
      opts?.signal?.removeEventListener("abort", onAbort);
      if (graphql && parsed && typeof parsed === "object") {
        const envelope = parsed as { data?: unknown; errors?: unknown[] };
        if (envelope.errors && envelope.errors.length) {
          // The errors belong to THIS response: responseMetadata is the lastResponse
          // record created for this attempt, never a stale one from a previous call.
          responseMetadata.graphqlErrors = redactBody(envelope.errors) as unknown[];
          throw new GraphqlError(response.status, envelope.errors, envelope.data, responseHeaders, requestId);
        }
      }
      last = errorFromStatus(response.status, parsed, requestId, responseHeaders);
      if (!replayable || !retryableStatus(response.status, responseHeaders) || attempt >= maxRetries) break;
      const retryAfter = parseRetryAfter(responseHeaders);
      const delay = this.options.retryPolicy?.backoff?.({ attempt, response: responseClone, ...(retryAfter === undefined ? {} : { retryAfter }) })
        ?? responseDelay(attempt, retryAfter);
      if (Date.now() - started + delay > maxElapsedTime) break;
      await sleep(delay, opts?.signal, this.options.retryPolicy);
    }
    throw last ?? new ApiError(0, undefined);
  }
}
