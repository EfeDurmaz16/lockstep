export type GrainDeferredSchema = Record<string, unknown>;

export interface GrainErrorDetails {
  expected?: string;
  found?: string;
}

export interface GrainRuntimeDiagnostic {
  code: string;
  severity: "error" | "warning" | "info";
  message: string;
  help: string;
  details?: GrainErrorDetails;
}

export interface AddtocartCreateBody {
  productId: string;
  quantity: number;
}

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

export class GrainGeneratedAPISeedClient {
  lastRequest?: { method: string; url: string; headers: Record<string, string>; body?: unknown };
  lastResponse?: { status: number; headers: Record<string, string>; requestId?: string };
  grainResourcesProductcatalogAddtocart: {
    /**
     * ProductCatalog addToCart
     * @param body Request body.
     * @returns Generated response schema for CartAddResult.
     * @example
     * await client.grainResourcesProductcatalogAddtocart.create({ ... })
     */
    create: (body: AddtocartCreateBody, opts?: RequestOptions) => Promise<{
  cart: {
  id: string;
  status: string;
  lineCount: number;
  itemCount: number;
  subtotalCents: number;
  currency: string;
};
  replayed: boolean;
}>;
  };
  grainResourcesProductcatalogList: {
    /**
     * ProductCatalog list
     * @returns Generated response schema for Product collection.
     * @example
     * await client.grainResourcesProductcatalogList.list()
     */
    list: (opts?: RequestOptions) => Promise<Array<{
  id: string;
  slug: string;
  title: string;
  description: string;
  price_cents: number;
  currency: string;
  inventory_count: number;
}>>;
    /**
     * ProductCatalog list (all pages)
     * @returns Generated response schema for Product collection.
     * @example
     * for await (const row of client.grainResourcesProductcatalogList.paginate()) {}
     */
    paginate: () => AsyncGenerator<{
  id: string;
  slug: string;
  title: string;
  description: string;
  price_cents: number;
  currency: string;
  inventory_count: number;
}>;
    /**
    * @deprecated Use paginate. Kept for one version.
     * ProductCatalog list (all pages)
     * @returns Generated response schema for Product collection.
     * @example
     * for await (const row of client.grainResourcesProductcatalogList.listAll()) {}
     */
    listAll: () => AsyncGenerator<{
  id: string;
  slug: string;
  title: string;
  description: string;
  price_cents: number;
  currency: string;
  inventory_count: number;
}>;
  };
  grainResourcesProductcatalogRead: {
    /**
     * ProductCatalog read
     * @returns Generated response schema for Product.
     * @example
     * await client.grainResourcesProductcatalogRead.list()
     */
    list: (opts?: RequestOptions) => Promise<{
  id: string;
  slug: string;
  title: string;
  description: string;
  price_cents: number;
  currency: string;
  inventory_count: number;
}>;
    /**
     * ProductCatalog read (all pages)
     * @returns Generated response schema for Product.
     * @example
     * for await (const row of client.grainResourcesProductcatalogRead.paginate()) {}
     */
    paginate: () => AsyncGenerator<unknown>;
    /**
    * @deprecated Use paginate. Kept for one version.
     * ProductCatalog read (all pages)
     * @returns Generated response schema for Product.
     * @example
     * for await (const row of client.grainResourcesProductcatalogRead.listAll()) {}
     */
    listAll: () => AsyncGenerator<unknown>;
  };
  grainResourcesProductcatalogSearch: {
    /**
     * ProductCatalog search
     * @returns Generated response schema for Product collection.
     * @example
     * await client.grainResourcesProductcatalogSearch.list()
     */
    list: (opts?: RequestOptions) => Promise<Array<{
  id: string;
  slug: string;
  title: string;
  description: string;
  price_cents: number;
  currency: string;
  inventory_count: number;
}>>;
    /**
     * ProductCatalog search (all pages)
     * @returns Generated response schema for Product collection.
     * @example
     * for await (const row of client.grainResourcesProductcatalogSearch.paginate()) {}
     */
    paginate: () => AsyncGenerator<{
  id: string;
  slug: string;
  title: string;
  description: string;
  price_cents: number;
  currency: string;
  inventory_count: number;
}>;
    /**
    * @deprecated Use paginate. Kept for one version.
     * ProductCatalog search (all pages)
     * @returns Generated response schema for Product collection.
     * @example
     * for await (const row of client.grainResourcesProductcatalogSearch.listAll()) {}
     */
    listAll: () => AsyncGenerator<{
  id: string;
  slug: string;
  title: string;
  description: string;
  price_cents: number;
  currency: string;
  inventory_count: number;
}>;
  };
  grainResourcesCheckoutStart: {
    /**
     * Checkout start
     * @param body Request body.
     * @returns Generated response schema for Cart.
     * @example
     * await client.grainResourcesCheckoutStart.create({ ... })
     */
    create: (body: Record<string, unknown>, opts?: RequestOptions) => Promise<{
  id: string;
  user_id: string;
  status: string;
  created_at: string;
}>;
  };
  private options: { baseUrl: string; token?: string; maxRetries?: number; timeout?: number };
  constructor(options: { baseUrl: string; token?: string; maxRetries?: number; timeout?: number }) {
    this.options = options;
    const createFn = GrainGeneratedAPISeedClient.prototype.ProductCatalog_addToCart.bind(this);
    this.grainResourcesProductcatalogAddtocart = {
    create: (body, opts) => createFn(body, opts),
    };
    const listFn = GrainGeneratedAPISeedClient.prototype.ProductCatalog_list.bind(this);
    const paginateProductCatalog_listFn = GrainGeneratedAPISeedClient.prototype.paginateProductCatalog_list.bind(this);
    const listAllProductCatalog_listFn = GrainGeneratedAPISeedClient.prototype.listAllProductCatalog_list.bind(this);
    this.grainResourcesProductcatalogList = {
    list: (opts) => listFn(opts),
    paginate: () => paginateProductCatalog_listFn(),
    listAll: () => listAllProductCatalog_listFn(),
    };
    const listFn_2 = GrainGeneratedAPISeedClient.prototype.ProductCatalog_read.bind(this);
    const paginateProductCatalog_readFn = GrainGeneratedAPISeedClient.prototype.paginateProductCatalog_read.bind(this);
    const listAllProductCatalog_readFn = GrainGeneratedAPISeedClient.prototype.listAllProductCatalog_read.bind(this);
    this.grainResourcesProductcatalogRead = {
    list: (opts) => listFn_2(opts),
    paginate: () => paginateProductCatalog_readFn(),
    listAll: () => listAllProductCatalog_readFn(),
    };
    const listFn_3 = GrainGeneratedAPISeedClient.prototype.ProductCatalog_search.bind(this);
    const paginateProductCatalog_searchFn = GrainGeneratedAPISeedClient.prototype.paginateProductCatalog_search.bind(this);
    const listAllProductCatalog_searchFn = GrainGeneratedAPISeedClient.prototype.listAllProductCatalog_search.bind(this);
    this.grainResourcesProductcatalogSearch = {
    list: (opts) => listFn_3(opts),
    paginate: () => paginateProductCatalog_searchFn(),
    listAll: () => listAllProductCatalog_searchFn(),
    };
    const createFn_2 = GrainGeneratedAPISeedClient.prototype.Checkout_start.bind(this);
    this.grainResourcesCheckoutStart = {
    create: (body, opts) => createFn_2(body, opts),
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
   * ProductCatalog addToCart
   * @param body Request body.
   * @returns Generated response schema for CartAddResult.
   * @example
   * await client.grainResourcesProductcatalogAddtocart.create({ ... })
   */
  async ProductCatalog_addToCart(body: AddtocartCreateBody, opts?: RequestOptions): Promise<{
  cart: {
  id: string;
  status: string;
  lineCount: number;
  itemCount: number;
  subtotalCents: number;
  currency: string;
};
  replayed: boolean;
}> {
    const params = {  } as Record<string, string | number>;
    return this.request<{
  cart: {
  id: string;
  status: string;
  lineCount: number;
  itemCount: number;
  subtotalCents: number;
  currency: string;
};
  replayed: boolean;
}>("POST", `/__grain/resources/productcatalog/addtocart`, body, undefined, false, undefined, undefined, opts);
  }

  /**
   * ProductCatalog list
   * @returns Generated response schema for Product collection.
   * @example
   * await client.grainResourcesProductcatalogList.list()
   */
  async ProductCatalog_list(opts?: RequestOptions): Promise<Array<{
  id: string;
  slug: string;
  title: string;
  description: string;
  price_cents: number;
  currency: string;
  inventory_count: number;
}>> {
    const params = {  } as Record<string, string | number>;
    return this.request<Array<{
  id: string;
  slug: string;
  title: string;
  description: string;
  price_cents: number;
  currency: string;
  inventory_count: number;
}>>("GET", `/__grain/resources/productcatalog/list`, undefined, undefined, true, undefined, undefined, opts);
  }

  /**
   * ProductCatalog read
   * @returns Generated response schema for Product.
   * @example
   * await client.grainResourcesProductcatalogRead.list()
   */
  async ProductCatalog_read(opts?: RequestOptions): Promise<{
  id: string;
  slug: string;
  title: string;
  description: string;
  price_cents: number;
  currency: string;
  inventory_count: number;
}> {
    const params = {  } as Record<string, string | number>;
    return this.request<{
  id: string;
  slug: string;
  title: string;
  description: string;
  price_cents: number;
  currency: string;
  inventory_count: number;
}>("GET", `/__grain/resources/productcatalog/read`, undefined, undefined, true, undefined, undefined, opts);
  }

  /**
   * ProductCatalog search
   * @returns Generated response schema for Product collection.
   * @example
   * await client.grainResourcesProductcatalogSearch.list()
   */
  async ProductCatalog_search(opts?: RequestOptions): Promise<Array<{
  id: string;
  slug: string;
  title: string;
  description: string;
  price_cents: number;
  currency: string;
  inventory_count: number;
}>> {
    const params = {  } as Record<string, string | number>;
    return this.request<Array<{
  id: string;
  slug: string;
  title: string;
  description: string;
  price_cents: number;
  currency: string;
  inventory_count: number;
}>>("GET", `/__grain/resources/productcatalog/search`, undefined, undefined, true, undefined, undefined, opts);
  }

  /**
   * Checkout start
   * @param body Request body.
   * @returns Generated response schema for Cart.
   * @example
   * await client.grainResourcesCheckoutStart.create({ ... })
   */
  async Checkout_start(body: Record<string, unknown>, opts?: RequestOptions): Promise<{
  id: string;
  user_id: string;
  status: string;
  created_at: string;
}> {
    const params = {  } as Record<string, string | number>;
    return this.request<{
  id: string;
  user_id: string;
  status: string;
  created_at: string;
}>("POST", `/__grain/resources/checkout/start`, body, undefined, false, undefined, undefined, opts);
  }

  /**
   * ProductCatalog list (all pages)
   * @returns Generated response schema for Product collection.
   * @example
   * for await (const row of client.list.paginate()) {}
   */
  async *paginateProductCatalog_list(): AsyncGenerator<{
  id: string;
  slug: string;
  title: string;
  description: string;
  price_cents: number;
  currency: string;
  inventory_count: number;
}> {
    const page = await this.ProductCatalog_list();
    const rows = Array.isArray(page) ? page : [];
    for (const row of rows) yield row;
  }

  /**
  * @deprecated Use paginate. Kept for one version.
   * ProductCatalog list (all pages)
   * @returns Generated response schema for Product collection.
   * @example
   * for await (const row of client.list.listAll()) {}
   */
  async *listAllProductCatalog_list(): AsyncGenerator<{
  id: string;
  slug: string;
  title: string;
  description: string;
  price_cents: number;
  currency: string;
  inventory_count: number;
}> {
    yield* this.paginateProductCatalog_list();
  }

  /**
   * ProductCatalog read (all pages)
   * @returns Generated response schema for Product.
   * @example
   * for await (const row of client.read.paginate()) {}
   */
  async *paginateProductCatalog_read(): AsyncGenerator<unknown> {
    const page = await this.ProductCatalog_read();
    const rows = Array.isArray(page) ? page : [];
    for (const row of rows) yield row;
  }

  /**
  * @deprecated Use paginate. Kept for one version.
   * ProductCatalog read (all pages)
   * @returns Generated response schema for Product.
   * @example
   * for await (const row of client.read.listAll()) {}
   */
  async *listAllProductCatalog_read(): AsyncGenerator<unknown> {
    yield* this.paginateProductCatalog_read();
  }

  /**
   * ProductCatalog search (all pages)
   * @returns Generated response schema for Product collection.
   * @example
   * for await (const row of client.search.paginate()) {}
   */
  async *paginateProductCatalog_search(): AsyncGenerator<{
  id: string;
  slug: string;
  title: string;
  description: string;
  price_cents: number;
  currency: string;
  inventory_count: number;
}> {
    const page = await this.ProductCatalog_search();
    const rows = Array.isArray(page) ? page : [];
    for (const row of rows) yield row;
  }

  /**
  * @deprecated Use paginate. Kept for one version.
   * ProductCatalog search (all pages)
   * @returns Generated response schema for Product collection.
   * @example
   * for await (const row of client.search.listAll()) {}
   */
  async *listAllProductCatalog_search(): AsyncGenerator<{
  id: string;
  slug: string;
  title: string;
  description: string;
  price_cents: number;
  currency: string;
  inventory_count: number;
}> {
    yield* this.paginateProductCatalog_search();
  }
}
