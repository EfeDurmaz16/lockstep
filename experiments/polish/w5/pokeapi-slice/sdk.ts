export interface PokemonListParams { limit?: number; offset?: number }

export type RequestOptions = { maxRetries?: number; timeout?: number; signal?: AbortSignal; idempotencyKey?: string };

function errorCode(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const rec = body as Record<string, unknown>;
  const nested = rec.error && typeof rec.error === "object" ? rec.error as Record<string, unknown> : rec;
  const value = nested.code ?? rec.code;
  return typeof value === "string" ? value : undefined;
}

function errorParam(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const rec = body as Record<string, unknown>;
  const nested = rec.error && typeof rec.error === "object" ? rec.error as Record<string, unknown> : rec;
  const value = nested.param ?? rec.param;
  return typeof value === "string" ? value : undefined;
}

function parseRetryAfter(headers: Record<string, string>): number | undefined {
  const ms = Number(headers["retry-after-ms"] ?? headers["Retry-After-Ms"]);
  if (Number.isFinite(ms) && ms >= 0) return ms;
  const raw = headers["retry-after"] ?? headers["Retry-After"];
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return seconds * 1000;
  const when = Date.parse(raw);
  return Number.isFinite(when) ? Math.max(0, when - Date.now()) : undefined;
}

export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  readonly headers: Record<string, string>;
  readonly code?: string;
  readonly type?: string;
  readonly requestId?: string;
  constructor(status: number, body: unknown, headers: Record<string, string> = {}, requestId?: string, code?: string, type?: string) {
    super(requestId ? `${status} ${requestId}` : String(status));
    Object.assign(this, { name: "ApiError", status, body, headers, requestId, code: code ?? errorCode(body), type });
  }
}

export class AuthenticationError extends ApiError {
  readonly type = "authentication_error";
}

export class RateLimitError extends ApiError {
  readonly type = "rate_limit_error";
  retryAfter?: number;
}

export class BadRequestError extends ApiError {
  readonly type = "invalid_request";
  param?: string;
}

export class TimeoutError extends ApiError {
  readonly type = "timeout";
  aborted: boolean;
  constructor(aborted = false) {
    super(0, { error: aborted ? "aborted" : "timeout" }, {}, undefined, undefined, "timeout");
    this.name = "TimeoutError";
    this.aborted = aborted;
  }
}

export class NotFoundError extends ApiError {
  readonly type = "not_found";
}

export class ConflictError extends ApiError {
  readonly type = "conflict";
}

function errorFromStatus(status: number, body: unknown, requestId?: string, headers: Record<string, string> = {}): ApiError {
  if (status === 401 || status === 403) {
    const err = new AuthenticationError(status, body, headers, requestId, errorCode(body), "authentication_error");
    err.name = "AuthenticationError";
    return err;
  }
  if (status === 429) {
    const err = new RateLimitError(status, body, headers, requestId, errorCode(body), "rate_limit_error");
    err.name = "RateLimitError";
    err.retryAfter = parseRetryAfter(headers);
    return err;
  }
  if (status === 400 || status === 422) {
    const err = new BadRequestError(status, body, headers, requestId, errorCode(body), "invalid_request");
    err.name = "BadRequestError";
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
  return new ApiError(status, body, headers, requestId);
}

export class PokeAPIClient {
  lastRequest?: { method: string; url: string; headers: Record<string, string>; body?: unknown };
  lastResponse?: { status: number; headers: Record<string, string>; requestId?: string };
  pokemon: {
    /**
     * pokemon.list
     *
     * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
     * @param query Query fields limit, offset.
     * @returns Returns count, next, previous, results, name, url.
     * @example
     * await client.pokemon.list()
     */
    list: (query?: PokemonListParams, opts?: RequestOptions) => Promise<{
  count?: number;
  next?: string | null;
  previous?: string | null;
  results: Array<{
  name: string;
  url: string;
}>;
}>;
    /**
     * pokemon.get
     *
     * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
     * @param id pokemon id in the path.
     * @returns Returns id, name.
     */
    get: (id: string, opts?: RequestOptions) => Promise<{
  id: number;
  name: string;
}>;
    /**
     * Walk every page
     * @param query Query parameters.
     * @returns The operation response.
     * @example
     * for await (const row of client.pokemon.paginate()) {}
     */
    paginate: (query?: PokemonListParams) => AsyncGenerator<{
  name: string;
  url: string;
}>;
    /**
    * @deprecated Use paginate. Kept for one version.
     * Walk every page
     * @param query Query parameters.
     * @returns The operation response.
     * @example
     * for await (const row of client.pokemon.listAll()) {}
     */
    listAll: (query?: PokemonListParams) => AsyncGenerator<{
  name: string;
  url: string;
}>;
  };
  constructor(private readonly options: { baseUrl: string; token?: string; maxRetries?: number; timeout?: number }) {
    const listFn = PokeAPIClient.prototype.listPokemon.bind(this);
    const getFn = PokeAPIClient.prototype.getPokemon.bind(this);
    const paginatePokemonFn = PokeAPIClient.prototype.paginatePokemon.bind(this);
    const listAllPokemonFn = PokeAPIClient.prototype.listAllPokemon.bind(this);
    this.pokemon = {
    list: (query, opts) => listFn(query, opts),
    get: (id, opts) => getFn(id, opts),
    paginate: (query?: PokemonListParams) => paginatePokemonFn(query),
    listAll: (query?: PokemonListParams) => listAllPokemonFn(query),
    };
  }

  private async request<T>(method: string, path: string, body?: unknown, query?: Record<string, string | number | boolean | undefined>, retry = false, extraHeaders?: Record<string, string | number | boolean | undefined>, extraCookies?: Record<string, string | number | boolean | undefined>, opts?: RequestOptions): Promise<T> {
    const root = this.options.baseUrl.endsWith("/") ? this.options.baseUrl.slice(0, -1) : this.options.baseUrl;
    const url = new URL(root + (path.startsWith("/") ? path : `/${path}`));
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined) url.searchParams.set(key, String(value));
      }
    }
    const headers: Record<string, string> = { accept: "application/json", "user-agent": "lockstep-generated/0.1" };
    const payload = method === "GET" || method === "HEAD" ? undefined : body;
    if (this.options.token) headers.authorization = `Bearer ${this.options.token}`;
    if (payload !== undefined) headers["content-type"] = "application/json";
    if (extraHeaders) {
      for (const [key, value] of Object.entries(extraHeaders)) {
        if (value !== undefined) headers[key] = String(value);
      }
    }
    if (extraCookies) {
      const parts = Object.entries(extraCookies).filter(([, value]) => value !== undefined).map(([key, value]) => `${key}=${String(value)}`);
      if (parts.length) headers.cookie = parts.join("; ");
    }
    const unsafe = method !== "GET";
    const maxRetries = opts?.maxRetries ?? this.options.maxRetries ?? (retry || unsafe ? 2 : 0);
    if (unsafe && (maxRetries > 0 || opts?.idempotencyKey)) {
      headers["idempotency-key"] = opts?.idempotencyKey ?? headers["idempotency-key"] ?? globalThis.crypto.randomUUID();
    }
    this.lastRequest = { method, url: url.toString(), headers, body: payload };
    const timeoutMs = opts?.timeout ?? this.options.timeout ?? 80_000;
    let last: ApiError | undefined;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const onAbort = () => controller.abort();
      if (opts?.signal) {
        if (opts.signal.aborted) {
          clearTimeout(timer);
          throw new TimeoutError(true);
        }
        opts.signal.addEventListener("abort", onAbort, { once: true });
      }
      let response: Response;
      try {
        response = await fetch(url, {
          method,
          headers,
          body: payload === undefined ? undefined : JSON.stringify(payload),
          signal: controller.signal,
        });
      } catch (err) {
        clearTimeout(timer);
        opts?.signal?.removeEventListener("abort", onAbort);
        if (err instanceof Error && err.name === "AbortError") {
          throw new TimeoutError(false);
        }
        throw err;
      }
      clearTimeout(timer);
      opts?.signal?.removeEventListener("abort", onAbort);
      if (response.ok) {
        const requestId = response.headers.get("x-request-id") ?? undefined;
        this.lastResponse = { status: response.status, headers: Object.fromEntries(response.headers.entries()), requestId };
        if (response.status === 204) return {} as T;
        return await response.json() as T;
      }
      let parsed: unknown = undefined;
      const requestId = response.headers.get("x-request-id") ?? undefined;
      try { parsed = await response.json(); } catch { parsed = await response.text(); }
      last = errorFromStatus(response.status, parsed, requestId, Object.fromEntries(response.headers.entries()));
      const retryable = retry || unsafe;
      if (!retryable || (response.status !== 429 && response.status < 500) || attempt >= maxRetries) break;
      const retryAfterMs = Number(response.headers.get("retry-after-ms"));
      const retryAfter = response.headers.get("retry-after") ?? response.headers.get("Retry-After");
      let delay = 0;
      if (Number.isFinite(retryAfterMs) && retryAfterMs >= 0) delay = Math.min(60_000, retryAfterMs);
      else if (retryAfter) {
        const seconds = Number(retryAfter);
        if (Number.isFinite(seconds)) delay = Math.min(60_000, seconds * 1000);
        else {
          const when = Date.parse(retryAfter);
          if (Number.isFinite(when)) delay = Math.min(60_000, Math.max(0, when - Date.now()));
        }
      } else {
        const base = Math.min(1000 * 2 ** attempt, 8000);
        const jitter = Math.random() * 0.2 * base;
        delay = Math.max(0, base - jitter);
      }
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    throw last ?? new ApiError(0, undefined);
  }

  /**
   * pokemon.list
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @param query Query fields limit, offset.
   * @returns Returns count, next, previous, results, name, url.
   * @example
   * await client.pokemon.list()
   */
  async listPokemon(query?: PokemonListParams, opts?: RequestOptions): Promise<{
  count?: number;
  next?: string | null;
  previous?: string | null;
  results: Array<{
  name: string;
  url: string;
}>;
}> {
    const params = {  } as Record<string, string | number>;
    return this.request<{
  count?: number;
  next?: string | null;
  previous?: string | null;
  results: Array<{
  name: string;
  url: string;
}>;
}>("GET", `/pokemon`, undefined, query, true, undefined, undefined, opts);
  }

  /**
   * pokemon.get
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @param id pokemon id in the path.
   * @returns Returns id, name.
   */
  async getPokemon(id: string, opts?: RequestOptions): Promise<{
  id: number;
  name: string;
}> {
    const params = { id } as Record<string, string | number>;
    return this.request<{
  id: number;
  name: string;
}>("GET", `/pokemon/${encodeURIComponent(String(params.id)).replace(/%2F/gi, "/")}`, undefined, undefined, true, undefined, undefined, opts);
  }

  /**
   * Walk every page
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @param query Query fields limit, offset.
   * @returns Returns count, next, previous, results, name, url.
   * @example
   * for await (const row of client.pokemon.paginate()) {}
   */
  async *paginatePokemon(query: PokemonListParams = {}): AsyncGenerator<{
  name: string;
  url: string;
}> {
    let cursor = query["offset"];
    const limit = query["limit"] ?? 100;
    for (;;) {
      const page = await this.listPokemon({ ...query, "offset": cursor, "limit": limit });
      const rows = page?.data ?? [];
      for (const row of rows) yield row;
      const next = page?.next_cursor ?? page?.cursor ?? page?.pagination?.next;
      if (!next || rows.length === 0) break;
      cursor = next;
    }
  }

  /**
  * @deprecated Use paginate. Kept for one version.
   * Walk every page
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @param query Query fields limit, offset.
   * @returns Returns count, next, previous, results, name, url.
   * @example
   * for await (const row of client.pokemon.listAll()) {}
   */
  async *listAllPokemon(query?: PokemonListParams): AsyncGenerator<{
  name: string;
  url: string;
}> {
    yield* this.paginatePokemon(query);
  }
}
