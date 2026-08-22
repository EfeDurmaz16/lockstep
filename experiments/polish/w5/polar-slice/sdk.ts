export interface Checkout {
  id: string;
  status?: "open" | "confirmed" | "expired";
}

export interface Customer {
  id: string;
  email: string;
  name?: string | null;
}

export interface ListCustomers {
  items: Array<Customer>;
  pagination: {
  total_count?: number;
  max_page?: number;
};
}

export interface ListProducts {
  items: Array<Product>;
  pagination?: {
  max_page?: number;
};
}

export interface Order {
  id: string;
  amount?: number;
}

export interface Product {
  id: string;
  name: string;
}

export interface CheckoutsListParams { page?: number }

export interface CheckoutsCreateBody {
  product_id: string;
}

export interface CustomersListParams { page?: number; limit?: number; email?: string }

export interface CustomersCreateBody {
  email: string;
}

export interface CustomersUpdateBody {
  name?: string;
}

export interface OrdersListParams { page?: number }

export interface ProductsListParams { page?: number; limit?: number }

export interface ProductsCreateBody {
  name: string;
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

export class PolarSliceClient {
  lastRequest?: { method: string; url: string; headers: Record<string, string>; body?: unknown };
  lastResponse?: { status: number; headers: Record<string, string>; requestId?: string };
  checkouts: {
    /**
     * checkouts.list
     *
     * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
     * @param query Query fields page.
     * @returns Returns items, id, status.
     * @example
     * await client.checkouts.list()
     */
    list: (query?: CheckoutsListParams, opts?: RequestOptions) => Promise<{
  items?: Array<Checkout>;
}>;
    /**
     * checkouts.create
     *
     * Create writes a new checkout and returns it. Raises AuthenticationError on 401,
     * NotFoundError on 404, RateLimitError on 429.
     * @param body Body fields product_id; required product_id.
     * @returns Returns id, status.
     * @example
     * await client.checkouts.create({ ... })
     */
    create: (body: CheckoutsCreateBody, opts?: RequestOptions) => Promise<Checkout>;
    /**
     * Walk every page
     * @param query Query parameters.
     * @returns The operation response.
     * @example
     * for await (const row of client.checkouts.paginate()) {}
     */
    paginate: (query?: CheckoutsListParams) => AsyncGenerator<Checkout>;
    /**
    * @deprecated Use paginate. Kept for one version.
     * Walk every page
     * @param query Query parameters.
     * @returns The operation response.
     * @example
     * for await (const row of client.checkouts.listAll()) {}
     */
    listAll: (query?: CheckoutsListParams) => AsyncGenerator<Checkout>;
  };
  customers: {
    /**
     * customers.list
     *
     * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
     * @param query Query fields page, limit, email.
     * @returns Returns items, pagination, id, email, name, total_count, max_page.
     * @example
     * await client.customers.list()
     */
    list: (query?: CustomersListParams, opts?: RequestOptions) => Promise<ListCustomers>;
    /**
     * customers.create
     *
     * Create writes a new customer and returns it. Raises AuthenticationError on 401,
     * NotFoundError on 404, RateLimitError on 429.
     * @param body Body fields email; required email.
     * @returns Returns id, email, name.
     * @example
     * await client.customers.create({ ... })
     */
    create: (body: CustomersCreateBody, opts?: RequestOptions) => Promise<Customer>;
    /**
     * customers.get
     *
     * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
     * @param id customer id in the path.
     * @returns Returns id, email, name.
     */
    get: (id: string, opts?: RequestOptions) => Promise<Customer>;
    /**
     * customers.update
     *
     * Update changes the customer and returns it. Raises AuthenticationError on 401,
     * NotFoundError on 404, RateLimitError on 429.
     * @param id customer id in the path.
     * @param body Body fields name.
     * @returns Returns id, email, name.
     */
    update: (id: string, body: CustomersUpdateBody, opts?: RequestOptions) => Promise<Customer>;
    /**
     * customers.delete
     *
     * Delete removes the customer. Raises AuthenticationError on 401, NotFoundError on
     * 404, RateLimitError on 429.
     * @param id customer id in the path.
     * @returns The operation response.
     */
    delete: (id: string, opts?: RequestOptions) => Promise<Record<string, unknown>>;
    /**
     * Walk every page
     * @param query Query parameters.
     * @returns The operation response.
     * @example
     * for await (const row of client.customers.paginate()) {}
     */
    paginate: (query?: CustomersListParams) => AsyncGenerator<Customer>;
    /**
    * @deprecated Use paginate. Kept for one version.
     * Walk every page
     * @param query Query parameters.
     * @returns The operation response.
     * @example
     * for await (const row of client.customers.listAll()) {}
     */
    listAll: (query?: CustomersListParams) => AsyncGenerator<Customer>;
  };
  health: {
    /**
     * health.action
     *
     * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
     * @returns Returns ok.
     * @example
     * await client.health.get()
     */
    get: (opts?: RequestOptions) => Promise<{
  ok?: boolean;
}>;
  };
  orders: {
    /**
     * orders.list
     *
     * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
     * @param query Query fields page.
     * @returns Returns items, id, amount.
     * @example
     * await client.orders.list()
     */
    list: (query?: OrdersListParams, opts?: RequestOptions) => Promise<{
  items?: Array<Order>;
}>;
    /**
     * orders.get
     *
     * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
     * @param id order id in the path.
     * @returns Returns id, amount.
     */
    get: (id: string, opts?: RequestOptions) => Promise<Order>;
    /**
     * Walk every page
     * @param query Query parameters.
     * @returns The operation response.
     * @example
     * for await (const row of client.orders.paginate()) {}
     */
    paginate: (query?: OrdersListParams) => AsyncGenerator<Order>;
    /**
    * @deprecated Use paginate. Kept for one version.
     * Walk every page
     * @param query Query parameters.
     * @returns The operation response.
     * @example
     * for await (const row of client.orders.listAll()) {}
     */
    listAll: (query?: OrdersListParams) => AsyncGenerator<Order>;
  };
  products: {
    /**
     * products.list
     *
     * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
     * @param query Query fields page, limit.
     * @returns Returns items, pagination, id, name, max_page.
     * @example
     * await client.products.list()
     */
    list: (query?: ProductsListParams, opts?: RequestOptions) => Promise<ListProducts>;
    /**
     * products.create
     *
     * Create writes a new product and returns it. Raises AuthenticationError on 401,
     * NotFoundError on 404, RateLimitError on 429.
     * @param body Body fields name; required name.
     * @returns Returns id, name.
     * @example
     * await client.products.create({ ... })
     */
    create: (body: ProductsCreateBody, opts?: RequestOptions) => Promise<Product>;
    /**
     * products.get
     *
     * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
     * @param id product id in the path.
     * @returns Returns id, name.
     */
    get: (id: string, opts?: RequestOptions) => Promise<Product>;
    /**
     * Walk every page
     * @param query Query parameters.
     * @returns The operation response.
     * @example
     * for await (const row of client.products.paginate()) {}
     */
    paginate: (query?: ProductsListParams) => AsyncGenerator<Product>;
    /**
    * @deprecated Use paginate. Kept for one version.
     * Walk every page
     * @param query Query parameters.
     * @returns The operation response.
     * @example
     * for await (const row of client.products.listAll()) {}
     */
    listAll: (query?: ProductsListParams) => AsyncGenerator<Product>;
  };
  constructor(private readonly options: { baseUrl: string; token?: string; maxRetries?: number; timeout?: number }) {
    const listFn = PolarSliceClient.prototype.checkouts_list.bind(this);
    const createFn = PolarSliceClient.prototype.checkouts_create.bind(this);
    const paginateCheckouts_listFn = PolarSliceClient.prototype.paginateCheckouts_list.bind(this);
    const listAllCheckouts_listFn = PolarSliceClient.prototype.listAllCheckouts_list.bind(this);
    this.checkouts = {
    list: (query, opts) => listFn(query, opts),
    create: (body, opts) => createFn(body, opts),
    paginate: (query?: CheckoutsListParams) => paginateCheckouts_listFn(query),
    listAll: (query?: CheckoutsListParams) => listAllCheckouts_listFn(query),
    };
    const listFn_2 = PolarSliceClient.prototype.customers_list.bind(this);
    const createFn_2 = PolarSliceClient.prototype.customers_create.bind(this);
    const getFn = PolarSliceClient.prototype.customers_get.bind(this);
    const updateFn = PolarSliceClient.prototype.customers_update.bind(this);
    const delete_Fn = PolarSliceClient.prototype.customers_delete.bind(this);
    const paginateCustomers_listFn = PolarSliceClient.prototype.paginateCustomers_list.bind(this);
    const listAllCustomers_listFn = PolarSliceClient.prototype.listAllCustomers_list.bind(this);
    this.customers = {
    list: (query, opts) => listFn_2(query, opts),
    create: (body, opts) => createFn_2(body, opts),
    get: (id, opts) => getFn(id, opts),
    update: (id, body, opts) => updateFn(id, body, opts),
    delete: (id, opts) => delete_Fn(id, opts),
    paginate: (query?: CustomersListParams) => paginateCustomers_listFn(query),
    listAll: (query?: CustomersListParams) => listAllCustomers_listFn(query),
    };
    const getFn_2 = PolarSliceClient.prototype.health.bind(this);
    this.health = {
    get: (opts) => getFn_2(opts),
    };
    const listFn_3 = PolarSliceClient.prototype.orders_list.bind(this);
    const getFn_3 = PolarSliceClient.prototype.orders_get.bind(this);
    const paginateOrders_listFn = PolarSliceClient.prototype.paginateOrders_list.bind(this);
    const listAllOrders_listFn = PolarSliceClient.prototype.listAllOrders_list.bind(this);
    this.orders = {
    list: (query, opts) => listFn_3(query, opts),
    get: (id, opts) => getFn_3(id, opts),
    paginate: (query?: OrdersListParams) => paginateOrders_listFn(query),
    listAll: (query?: OrdersListParams) => listAllOrders_listFn(query),
    };
    const listFn_4 = PolarSliceClient.prototype.products_list.bind(this);
    const createFn_3 = PolarSliceClient.prototype.products_create.bind(this);
    const getFn_4 = PolarSliceClient.prototype.products_get.bind(this);
    const paginateProducts_listFn = PolarSliceClient.prototype.paginateProducts_list.bind(this);
    const listAllProducts_listFn = PolarSliceClient.prototype.listAllProducts_list.bind(this);
    this.products = {
    list: (query, opts) => listFn_4(query, opts),
    create: (body, opts) => createFn_3(body, opts),
    get: (id, opts) => getFn_4(id, opts),
    paginate: (query?: ProductsListParams) => paginateProducts_listFn(query),
    listAll: (query?: ProductsListParams) => listAllProducts_listFn(query),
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
   * checkouts.list
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @param query Query fields page.
   * @returns Returns items, id, status.
   * @example
   * await client.checkouts.list()
   */
  async checkouts_list(query?: CheckoutsListParams, opts?: RequestOptions): Promise<{
  items?: Array<Checkout>;
}> {
    const params = {  } as Record<string, string | number>;
    return this.request<{
  items?: Array<Checkout>;
}>("GET", `/v1/checkouts/`, undefined, query, true, undefined, undefined, opts);
  }

  /**
   * checkouts.create
   *
   * Create writes a new checkout and returns it. Raises AuthenticationError on 401,
   * NotFoundError on 404, RateLimitError on 429.
   * @param body Body fields product_id; required product_id.
   * @returns Returns id, status.
   * @example
   * await client.checkouts.create({ ... })
   */
  async checkouts_create(body: CheckoutsCreateBody, opts?: RequestOptions): Promise<Checkout> {
    const params = {  } as Record<string, string | number>;
    return this.request<Checkout>("POST", `/v1/checkouts/`, body, undefined, false, undefined, undefined, opts);
  }

  /**
   * customers.list
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @param query Query fields page, limit, email.
   * @returns Returns items, pagination, id, email, name, total_count, max_page.
   * @example
   * await client.customers.list()
   */
  async customers_list(query?: CustomersListParams, opts?: RequestOptions): Promise<ListCustomers> {
    const params = {  } as Record<string, string | number>;
    return this.request<ListCustomers>("GET", `/v1/customers/`, undefined, query, true, undefined, undefined, opts);
  }

  /**
   * customers.create
   *
   * Create writes a new customer and returns it. Raises AuthenticationError on 401,
   * NotFoundError on 404, RateLimitError on 429.
   * @param body Body fields email; required email.
   * @returns Returns id, email, name.
   * @example
   * await client.customers.create({ ... })
   */
  async customers_create(body: CustomersCreateBody, opts?: RequestOptions): Promise<Customer> {
    const params = {  } as Record<string, string | number>;
    return this.request<Customer>("POST", `/v1/customers/`, body, undefined, false, undefined, undefined, opts);
  }

  /**
   * customers.get
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @param id customer id in the path.
   * @returns Returns id, email, name.
   */
  async customers_get(id: string, opts?: RequestOptions): Promise<Customer> {
    const params = { id } as Record<string, string | number>;
    return this.request<Customer>("GET", `/v1/customers/${encodeURIComponent(String(params.id)).replace(/%2F/gi, "/")}`, undefined, undefined, true, undefined, undefined, opts);
  }

  /**
   * customers.update
   *
   * Update changes the customer and returns it. Raises AuthenticationError on 401,
   * NotFoundError on 404, RateLimitError on 429.
   * @param id customer id in the path.
   * @param body Body fields name.
   * @returns Returns id, email, name.
   */
  async customers_update(id: string, body: CustomersUpdateBody, opts?: RequestOptions): Promise<Customer> {
    const params = { id } as Record<string, string | number>;
    return this.request<Customer>("PATCH", `/v1/customers/${encodeURIComponent(String(params.id)).replace(/%2F/gi, "/")}`, body, undefined, false, undefined, undefined, opts);
  }

  /**
   * customers.delete
   *
   * Delete removes the customer. Raises AuthenticationError on 401, NotFoundError on
   * 404, RateLimitError on 429.
   * @param id customer id in the path.
   * @returns The operation response.
   */
  async customers_delete(id: string, opts?: RequestOptions): Promise<Record<string, unknown>> {
    const params = { id } as Record<string, string | number>;
    return this.request<Record<string, unknown>>("DELETE", `/v1/customers/${encodeURIComponent(String(params.id)).replace(/%2F/gi, "/")}`, undefined, undefined, true, undefined, undefined, opts);
  }

  /**
   * health.action
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @returns Returns ok.
   * @example
   * await client.health.get()
   */
  async health(opts?: RequestOptions): Promise<{
  ok?: boolean;
}> {
    const params = {  } as Record<string, string | number>;
    return this.request<{
  ok?: boolean;
}>("GET", `/v1/health`, undefined, undefined, true, undefined, undefined, opts);
  }

  /**
   * orders.list
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @param query Query fields page.
   * @returns Returns items, id, amount.
   * @example
   * await client.orders.list()
   */
  async orders_list(query?: OrdersListParams, opts?: RequestOptions): Promise<{
  items?: Array<Order>;
}> {
    const params = {  } as Record<string, string | number>;
    return this.request<{
  items?: Array<Order>;
}>("GET", `/v1/orders/`, undefined, query, true, undefined, undefined, opts);
  }

  /**
   * orders.get
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @param id order id in the path.
   * @returns Returns id, amount.
   */
  async orders_get(id: string, opts?: RequestOptions): Promise<Order> {
    const params = { id } as Record<string, string | number>;
    return this.request<Order>("GET", `/v1/orders/${encodeURIComponent(String(params.id)).replace(/%2F/gi, "/")}`, undefined, undefined, true, undefined, undefined, opts);
  }

  /**
   * products.list
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @param query Query fields page, limit.
   * @returns Returns items, pagination, id, name, max_page.
   * @example
   * await client.products.list()
   */
  async products_list(query?: ProductsListParams, opts?: RequestOptions): Promise<ListProducts> {
    const params = {  } as Record<string, string | number>;
    return this.request<ListProducts>("GET", `/v1/products/`, undefined, query, true, undefined, undefined, opts);
  }

  /**
   * products.create
   *
   * Create writes a new product and returns it. Raises AuthenticationError on 401,
   * NotFoundError on 404, RateLimitError on 429.
   * @param body Body fields name; required name.
   * @returns Returns id, name.
   * @example
   * await client.products.create({ ... })
   */
  async products_create(body: ProductsCreateBody, opts?: RequestOptions): Promise<Product> {
    const params = {  } as Record<string, string | number>;
    return this.request<Product>("POST", `/v1/products/`, body, undefined, false, undefined, undefined, opts);
  }

  /**
   * products.get
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @param id product id in the path.
   * @returns Returns id, name.
   */
  async products_get(id: string, opts?: RequestOptions): Promise<Product> {
    const params = { id } as Record<string, string | number>;
    return this.request<Product>("GET", `/v1/products/${encodeURIComponent(String(params.id)).replace(/%2F/gi, "/")}`, undefined, undefined, true, undefined, undefined, opts);
  }

  /**
   * Walk every page
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @param query Query fields page.
   * @returns Returns items, id, status.
   * @example
   * for await (const row of client.checkouts.paginate()) {}
   */
  async *paginateCheckouts_list(query: CheckoutsListParams = {}): AsyncGenerator<Checkout> {
    let pageNo = 1;
    const limit = query["limit"] ?? 100;
    for (;;) {
      const page = await this.checkouts_list({ ...query, "page": pageNo, "limit": limit });
      const rows = page?.items ?? [];
      for (const row of rows) yield row;
      if (rows.length < Number(limit)) break;
      pageNo += 1;
    }
  }

  /**
  * @deprecated Use paginate. Kept for one version.
   * Walk every page
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @param query Query fields page.
   * @returns Returns items, id, status.
   * @example
   * for await (const row of client.checkouts.listAll()) {}
   */
  async *listAllCheckouts_list(query?: CheckoutsListParams): AsyncGenerator<Checkout> {
    yield* this.paginateCheckouts_list(query);
  }

  /**
   * Walk every page
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @param query Query fields page, limit, email.
   * @returns Returns items, pagination, id, email, name, total_count, max_page.
   * @example
   * for await (const row of client.customers.paginate()) {}
   */
  async *paginateCustomers_list(query: CustomersListParams = {}): AsyncGenerator<Customer> {
    let pageNo = 1;
    const limit = query["limit"] ?? 100;
    for (;;) {
      const page = await this.customers_list({ ...query, "page": pageNo, "limit": limit });
      const rows = page?.items ?? [];
      for (const row of rows) yield row;
      if (rows.length < Number(limit)) break;
      pageNo += 1;
    }
  }

  /**
  * @deprecated Use paginate. Kept for one version.
   * Walk every page
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @param query Query fields page, limit, email.
   * @returns Returns items, pagination, id, email, name, total_count, max_page.
   * @example
   * for await (const row of client.customers.listAll()) {}
   */
  async *listAllCustomers_list(query?: CustomersListParams): AsyncGenerator<Customer> {
    yield* this.paginateCustomers_list(query);
  }

  /**
   * Walk every page
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @param query Query fields page.
   * @returns Returns items, id, amount.
   * @example
   * for await (const row of client.orders.paginate()) {}
   */
  async *paginateOrders_list(query: OrdersListParams = {}): AsyncGenerator<Order> {
    let pageNo = 1;
    const limit = query["limit"] ?? 100;
    for (;;) {
      const page = await this.orders_list({ ...query, "page": pageNo, "limit": limit });
      const rows = page?.items ?? [];
      for (const row of rows) yield row;
      if (rows.length < Number(limit)) break;
      pageNo += 1;
    }
  }

  /**
  * @deprecated Use paginate. Kept for one version.
   * Walk every page
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @param query Query fields page.
   * @returns Returns items, id, amount.
   * @example
   * for await (const row of client.orders.listAll()) {}
   */
  async *listAllOrders_list(query?: OrdersListParams): AsyncGenerator<Order> {
    yield* this.paginateOrders_list(query);
  }

  /**
   * Walk every page
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @param query Query fields page, limit.
   * @returns Returns items, pagination, id, name, max_page.
   * @example
   * for await (const row of client.products.paginate()) {}
   */
  async *paginateProducts_list(query: ProductsListParams = {}): AsyncGenerator<Product> {
    let pageNo = 1;
    const limit = query["limit"] ?? 100;
    for (;;) {
      const page = await this.products_list({ ...query, "page": pageNo, "limit": limit });
      const rows = page?.items ?? [];
      for (const row of rows) yield row;
      if (rows.length < Number(limit)) break;
      pageNo += 1;
    }
  }

  /**
  * @deprecated Use paginate. Kept for one version.
   * Walk every page
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @param query Query fields page, limit.
   * @returns Returns items, pagination, id, name, max_page.
   * @example
   * for await (const row of client.products.listAll()) {}
   */
  async *listAllProducts_list(query?: ProductsListParams): AsyncGenerator<Product> {
    yield* this.paginateProducts_list(query);
  }
}
