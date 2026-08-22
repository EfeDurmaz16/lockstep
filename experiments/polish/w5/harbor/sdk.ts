export interface Customer {
  id: string;
  email: string;
  name: string;
  phone?: string | null;
  created_at: string;
}

export interface ErrorSchema {
  error: string;
}

export interface Health {
  ok: boolean;
  version: string;
}

export interface LineItem {
  id: string;
  order_id: string;
  sku: string;
  quantity: number;
}

export interface NewCustomer {
  email: string;
  name: string;
  phone?: string | null;
}

export interface NewLineItem {
  sku: string;
  quantity: number;
}

export interface NewOrder {
  customer_id: string;
  status?: "draft" | "paid" | "shipped" | "cancelled";
}

export interface NewShipment {
  order_id: string;
  carrier: string;
}

export interface Order {
  id: string;
  customer_id: string;
  status: "draft" | "paid" | "shipped" | "cancelled";
  total: number;
  created_at: string;
}

export interface OrderPage {
  data: Array<Order>;
  next_cursor?: string | null;
}

export interface Shipment {
  id: string;
  order_id: string;
  carrier: string;
  tracking: string;
  created_at: string;
}

export interface OrdersListParams { cursor?: string; limit?: number; status?: "draft" | "paid" | "shipped" | "cancelled"; sort?: string }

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

export class HarborClient {
  lastRequest?: { method: string; url: string; headers: Record<string, string>; body?: unknown };
  lastResponse?: { status: number; headers: Record<string, string>; requestId?: string };
  customers: {
    /**
     * List customers
     *
     * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
     * @returns Returns id, email, name, phone, created_at.
     * @example
     * await client.customers.list()
     */
    list: (opts?: RequestOptions) => Promise<Array<Customer>>;
    /**
     * Create a customer
     *
     * Create writes a new customer and returns it. Raises AuthenticationError on 401,
     * NotFoundError on 404, RateLimitError on 429.
     * @param body Body fields email, name, phone; required email, name.
     * @returns Returns id, email, name, phone, created_at.
     * @example
     * await client.customers.create({ ... })
     */
    create: (body: NewCustomer, opts?: RequestOptions) => Promise<Customer>;
    /**
     * Fetch a customer
     *
     * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
     * @param id customer id in the path.
     * @returns Returns id, email, name, phone, created_at.
     */
    get: (id: string, opts?: RequestOptions) => Promise<Customer>;
    /**
     * Update a customer
     *
     * Update changes the customer and returns it. Raises AuthenticationError on 401,
     * NotFoundError on 404, RateLimitError on 429.
     * @param id customer id in the path.
     * @param body Body fields email, name, phone; required email, name.
     * @returns Returns id, email, name, phone, created_at.
     */
    update: (id: string, body: NewCustomer, opts?: RequestOptions) => Promise<Customer>;
    /**
     * List customers (all pages)
     * @returns ok
     * @example
     * for await (const row of client.customers.paginate()) {}
     */
    paginate: () => AsyncGenerator<Customer>;
    /**
    * @deprecated Use paginate. Kept for one version.
     * List customers (all pages)
     * @returns ok
     * @example
     * for await (const row of client.customers.listAll()) {}
     */
    listAll: () => AsyncGenerator<Customer>;
  };
  health: {
    /**
     * Liveness
     *
     * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
     * @returns Returns ok, version.
     * @example
     * await client.health.get()
     */
    get: (opts?: RequestOptions) => Promise<Health>;
  };
  orders: {
    /**
     * List orders
     *
     * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
     * @param query Query fields cursor, limit, status, sort.
     * @returns Returns data, next_cursor, id, customer_id, status, total, created_at.
     * @example
     * await client.orders.list()
     */
    list: (query?: OrdersListParams, opts?: RequestOptions) => Promise<OrderPage>;
    /**
     * Create an order
     *
     * Create writes a new order and returns it. Raises AuthenticationError on 401,
     * NotFoundError on 404, RateLimitError on 429.
     * @param body Body fields customer_id, status; required customer_id.
     * @returns Returns id, customer_id, status, total, created_at.
     * @example
     * await client.orders.create({ ... })
     */
    create: (body: NewOrder, opts?: RequestOptions) => Promise<Order>;
    /**
     * Fetch an order
     *
     * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
     * @param id order id in the path.
     * @returns Returns id, customer_id, status, total, created_at.
     */
    get: (id: string, opts?: RequestOptions) => Promise<Order>;
    /**
     * Add a line item
     *
     * Create writes a new order and returns it. Raises AuthenticationError on 401,
     * NotFoundError on 404, RateLimitError on 429.
     * @param id order id in the path.
     * @param body Body fields sku, quantity; required sku, quantity.
     * @returns Returns id, order_id, sku, quantity.
     */
    items: (id: string, body: NewLineItem, opts?: RequestOptions) => Promise<LineItem>;
    /**
     * List orders (all pages)
     * @param query Query parameters.
     * @returns ok
     * @example
     * for await (const row of client.orders.paginate()) {}
     */
    paginate: (query?: OrdersListParams) => AsyncGenerator<Order>;
    /**
    * @deprecated Use paginate. Kept for one version.
     * List orders (all pages)
     * @param query Query parameters.
     * @returns ok
     * @example
     * for await (const row of client.orders.listAll()) {}
     */
    listAll: (query?: OrdersListParams) => AsyncGenerator<Order>;
  };
  ordersItems: {
    /**
     * List line items
     *
     * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
     * @param id order id in the path.
     * @returns Returns id, order_id, sku, quantity.
     */
    list: (id: string, opts?: RequestOptions) => Promise<Array<LineItem>>;
  };
  shipments: {
    /**
     * Create a shipment
     *
     * Create writes a new shipment and returns it. Raises AuthenticationError on 401,
     * NotFoundError on 404, RateLimitError on 429.
     * @param body Body fields order_id, carrier; required order_id, carrier.
     * @returns Returns id, order_id, carrier, tracking, created_at.
     * @example
     * await client.shipments.create({ ... })
     */
    create: (body: NewShipment, opts?: RequestOptions) => Promise<Shipment>;
    /**
     * Fetch a shipment
     *
     * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
     * @param id shipment id in the path.
     * @returns Returns id, order_id, carrier, tracking, created_at.
     */
    get: (id: string, opts?: RequestOptions) => Promise<Shipment>;
  };
  constructor(private readonly options: { baseUrl: string; token?: string; maxRetries?: number; timeout?: number }) {
    const listFn = HarborClient.prototype.listCustomers.bind(this);
    const createFn = HarborClient.prototype.createCustomer.bind(this);
    const getFn = HarborClient.prototype.getCustomer.bind(this);
    const updateFn = HarborClient.prototype.updateCustomer.bind(this);
    const paginateCustomersFn = HarborClient.prototype.paginateCustomers.bind(this);
    const listAllCustomersFn = HarborClient.prototype.listAllCustomers.bind(this);
    this.customers = {
    list: (opts) => listFn(opts),
    create: (body, opts) => createFn(body, opts),
    get: (id, opts) => getFn(id, opts),
    update: (id, body, opts) => updateFn(id, body, opts),
    paginate: () => paginateCustomersFn(),
    listAll: () => listAllCustomersFn(),
    };
    const getFn_2 = HarborClient.prototype.getHealth.bind(this);
    this.health = {
    get: (opts) => getFn_2(opts),
    };
    const listFn_2 = HarborClient.prototype.listOrders.bind(this);
    const createFn_2 = HarborClient.prototype.createOrder.bind(this);
    const getFn_3 = HarborClient.prototype.getOrder.bind(this);
    const itemsFn = HarborClient.prototype.addOrderItem.bind(this);
    const paginateOrdersFn = HarborClient.prototype.paginateOrders.bind(this);
    const listAllOrdersFn = HarborClient.prototype.listAllOrders.bind(this);
    this.orders = {
    list: (query, opts) => listFn_2(query, opts),
    create: (body, opts) => createFn_2(body, opts),
    get: (id, opts) => getFn_3(id, opts),
    items: (id, body, opts) => itemsFn(id, body, opts),
    paginate: (query?: OrdersListParams) => paginateOrdersFn(query),
    listAll: (query?: OrdersListParams) => listAllOrdersFn(query),
    };
    const listFn_3 = HarborClient.prototype.listOrderItems.bind(this);
    this.ordersItems = {
    list: (id, opts) => listFn_3(id, opts),
    };
    const createFn_3 = HarborClient.prototype.createShipment.bind(this);
    const getFn_4 = HarborClient.prototype.getShipment.bind(this);
    this.shipments = {
    create: (body, opts) => createFn_3(body, opts),
    get: (id, opts) => getFn_4(id, opts),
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
   * List customers
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @returns Returns id, email, name, phone, created_at.
   * @example
   * await client.customers.list()
   */
  async listCustomers(opts?: RequestOptions): Promise<Array<Customer>> {
    const params = {  } as Record<string, string | number>;
    return this.request<Array<Customer>>("GET", `/v1/customers`, undefined, undefined, true, undefined, undefined, opts);
  }

  /**
   * Create a customer
   *
   * Create writes a new customer and returns it. Raises AuthenticationError on 401,
   * NotFoundError on 404, RateLimitError on 429.
   * @param body Body fields email, name, phone; required email, name.
   * @returns Returns id, email, name, phone, created_at.
   * @example
   * await client.customers.create({ ... })
   */
  async createCustomer(body: NewCustomer, opts?: RequestOptions): Promise<Customer> {
    const params = {  } as Record<string, string | number>;
    return this.request<Customer>("POST", `/v1/customers`, body, undefined, false, undefined, undefined, opts);
  }

  /**
   * Fetch a customer
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @param id customer id in the path.
   * @returns Returns id, email, name, phone, created_at.
   */
  async getCustomer(id: string, opts?: RequestOptions): Promise<Customer> {
    const params = { id } as Record<string, string | number>;
    return this.request<Customer>("GET", `/v1/customers/${encodeURIComponent(String(params.id)).replace(/%2F/gi, "/")}`, undefined, undefined, true, undefined, undefined, opts);
  }

  /**
   * Update a customer
   *
   * Update changes the customer and returns it. Raises AuthenticationError on 401,
   * NotFoundError on 404, RateLimitError on 429.
   * @param id customer id in the path.
   * @param body Body fields email, name, phone; required email, name.
   * @returns Returns id, email, name, phone, created_at.
   */
  async updateCustomer(id: string, body: NewCustomer, opts?: RequestOptions): Promise<Customer> {
    const params = { id } as Record<string, string | number>;
    return this.request<Customer>("PATCH", `/v1/customers/${encodeURIComponent(String(params.id)).replace(/%2F/gi, "/")}`, body, undefined, false, undefined, undefined, opts);
  }

  /**
   * Liveness
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @returns Returns ok, version.
   * @example
   * await client.health.get()
   */
  async getHealth(opts?: RequestOptions): Promise<Health> {
    const params = {  } as Record<string, string | number>;
    return this.request<Health>("GET", `/v1/health`, undefined, undefined, true, undefined, undefined, opts);
  }

  /**
   * List orders
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @param query Query fields cursor, limit, status, sort.
   * @returns Returns data, next_cursor, id, customer_id, status, total, created_at.
   * @example
   * await client.orders.list()
   */
  async listOrders(query?: OrdersListParams, opts?: RequestOptions): Promise<OrderPage> {
    const params = {  } as Record<string, string | number>;
    return this.request<OrderPage>("GET", `/v1/orders`, undefined, query, true, undefined, undefined, opts);
  }

  /**
   * Create an order
   *
   * Create writes a new order and returns it. Raises AuthenticationError on 401,
   * NotFoundError on 404, RateLimitError on 429.
   * @param body Body fields customer_id, status; required customer_id.
   * @returns Returns id, customer_id, status, total, created_at.
   * @example
   * await client.orders.create({ ... })
   */
  async createOrder(body: NewOrder, opts?: RequestOptions): Promise<Order> {
    const params = {  } as Record<string, string | number>;
    return this.request<Order>("POST", `/v1/orders`, body, undefined, false, undefined, undefined, opts);
  }

  /**
   * Fetch an order
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @param id order id in the path.
   * @returns Returns id, customer_id, status, total, created_at.
   */
  async getOrder(id: string, opts?: RequestOptions): Promise<Order> {
    const params = { id } as Record<string, string | number>;
    return this.request<Order>("GET", `/v1/orders/${encodeURIComponent(String(params.id)).replace(/%2F/gi, "/")}`, undefined, undefined, true, undefined, undefined, opts);
  }

  /**
   * List line items
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @param id order id in the path.
   * @returns Returns id, order_id, sku, quantity.
   */
  async listOrderItems(id: string, opts?: RequestOptions): Promise<Array<LineItem>> {
    const params = { id } as Record<string, string | number>;
    return this.request<Array<LineItem>>("GET", `/v1/orders/${encodeURIComponent(String(params.id)).replace(/%2F/gi, "/")}/items`, undefined, undefined, true, undefined, undefined, opts);
  }

  /**
   * Add a line item
   *
   * Create writes a new order and returns it. Raises AuthenticationError on 401,
   * NotFoundError on 404, RateLimitError on 429.
   * @param id order id in the path.
   * @param body Body fields sku, quantity; required sku, quantity.
   * @returns Returns id, order_id, sku, quantity.
   */
  async addOrderItem(id: string, body: NewLineItem, opts?: RequestOptions): Promise<LineItem> {
    const params = { id } as Record<string, string | number>;
    return this.request<LineItem>("POST", `/v1/orders/${encodeURIComponent(String(params.id)).replace(/%2F/gi, "/")}/items`, body, undefined, false, undefined, undefined, opts);
  }

  /**
   * Create a shipment
   *
   * Create writes a new shipment and returns it. Raises AuthenticationError on 401,
   * NotFoundError on 404, RateLimitError on 429.
   * @param body Body fields order_id, carrier; required order_id, carrier.
   * @returns Returns id, order_id, carrier, tracking, created_at.
   * @example
   * await client.shipments.create({ ... })
   */
  async createShipment(body: NewShipment, opts?: RequestOptions): Promise<Shipment> {
    const params = {  } as Record<string, string | number>;
    return this.request<Shipment>("POST", `/v1/shipments`, body, undefined, false, undefined, undefined, opts);
  }

  /**
   * Fetch a shipment
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @param id shipment id in the path.
   * @returns Returns id, order_id, carrier, tracking, created_at.
   */
  async getShipment(id: string, opts?: RequestOptions): Promise<Shipment> {
    const params = { id } as Record<string, string | number>;
    return this.request<Shipment>("GET", `/v1/shipments/${encodeURIComponent(String(params.id)).replace(/%2F/gi, "/")}`, undefined, undefined, true, undefined, undefined, opts);
  }

  /**
   * List customers (all pages)
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @returns Returns id, email, name, phone, created_at.
   * @example
   * for await (const row of client.customers.paginate()) {}
   */
  async *paginateCustomers(): AsyncGenerator<Customer> {
    const page = await this.listCustomers();
    const rows = Array.isArray(page) ? page : [];
    for (const row of rows) yield row;
  }

  /**
  * @deprecated Use paginate. Kept for one version.
   * List customers (all pages)
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @returns Returns id, email, name, phone, created_at.
   * @example
   * for await (const row of client.customers.listAll()) {}
   */
  async *listAllCustomers(): AsyncGenerator<Customer> {
    yield* this.paginateCustomers();
  }

  /**
   * List orders (all pages)
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @param query Query fields cursor, limit, status, sort.
   * @returns Returns data, next_cursor, id, customer_id, status, total, created_at.
   * @example
   * for await (const row of client.orders.paginate()) {}
   */
  async *paginateOrders(query: OrdersListParams = {}): AsyncGenerator<Order> {
    let cursor = query["cursor"];
    const limit = query["limit"] ?? 100;
    for (;;) {
      const page = await this.listOrders({ ...query, "cursor": cursor, "limit": limit });
      const rows = page?.data ?? [];
      for (const row of rows) yield row;
      const next = page?.next_cursor ?? page?.cursor ?? page?.pagination?.next;
      if (!next || rows.length === 0) break;
      cursor = next;
    }
  }

  /**
  * @deprecated Use paginate. Kept for one version.
   * List orders (all pages)
   *
   * Raises AuthenticationError on 401, NotFoundError on 404, RateLimitError on 429.
   * @param query Query fields cursor, limit, status, sort.
   * @returns Returns data, next_cursor, id, customer_id, status, total, created_at.
   * @example
   * for await (const row of client.orders.listAll()) {}
   */
  async *listAllOrders(query?: OrdersListParams): AsyncGenerator<Order> {
    yield* this.paginateOrders(query);
  }
}
