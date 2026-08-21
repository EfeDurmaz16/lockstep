export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  readonly requestId?: string;
  constructor(status: number, body: unknown, requestId?: string) {
    super(requestId ? `${status} ${requestId}` : String(status));
    this.name = "ApiError";
    this.status = status;
    this.body = body;
    this.requestId = requestId;
  }
}

export class AuthenticationError extends ApiError {
  constructor(status: number, body: unknown, requestId?: string) {
    super(status, body, requestId);
    this.name = "AuthenticationError";
  }
}

export class RateLimitError extends ApiError {
  constructor(status: number, body: unknown, requestId?: string) {
    super(status, body, requestId);
    this.name = "RateLimitError";
  }
}

export class BadRequestError extends ApiError {
  constructor(status: number, body: unknown, requestId?: string) {
    super(status, body, requestId);
    this.name = "BadRequestError";
  }
}

export class TimeoutError extends ApiError {
  constructor(status: number, body: unknown, requestId?: string) {
    super(status, body, requestId);
    this.name = "TimeoutError";
  }
}

export class VendorClient {
  lastRequest?: { method: string; url: string; headers: Record<string, string>; body?: unknown };
  lastResponse?: { status: number; headers: Record<string, string>; requestId?: string };
  customers: {
    "get": (...args: Parameters<VendorClient["customers_get"]>) => ReturnType<VendorClient["customers_get"]>;
    "customers_list": (...args: Parameters<VendorClient["customers_list"]>) => ReturnType<VendorClient["customers_list"]>;
    "create": (...args: Parameters<VendorClient["customers_create"]>) => ReturnType<VendorClient["customers_create"]>;
    "customers_export": (...args: Parameters<VendorClient["customers_export"]>) => ReturnType<VendorClient["customers_export"]>;
  };
  products: {
    "get": (...args: Parameters<VendorClient["products_get"]>) => ReturnType<VendorClient["products_get"]>;
    "list": (...args: Parameters<VendorClient["products_list"]>) => ReturnType<VendorClient["products_list"]>;
    "create": (...args: Parameters<VendorClient["products_create"]>) => ReturnType<VendorClient["products_create"]>;
    "update": (...args: Parameters<VendorClient["products_update"]>) => ReturnType<VendorClient["products_update"]>;
    listAll: (query?: { id?: string | Array<string> | unknown; organization_id?: string | Array<string> | unknown; query?: string | unknown; is_archived?: boolean | unknown; is_recurring?: boolean | unknown; benefit_id?: string | Array<string> | unknown; visibility?: Array<"draft" | "private" | "public"> | unknown; page?: number; limit?: number; sorting?: Array<"created_at" | "-created_at" | "name" | "-name" | "price_amount_type" | "-price_amount_type" | "price_amount" | "-price_amount"> | unknown; metadata?: Record<string, unknown> | unknown }) => AsyncGenerator<Product>;
  };
  orders: {
    "get": (...args: Parameters<VendorClient["orders_get"]>) => ReturnType<VendorClient["orders_get"]>;
    "orders_list": (...args: Parameters<VendorClient["orders_list"]>) => ReturnType<VendorClient["orders_list"]>;
    "create": (...args: Parameters<VendorClient["orders_create"]>) => ReturnType<VendorClient["orders_create"]>;
    "orders_export": (...args: Parameters<VendorClient["orders_export"]>) => ReturnType<VendorClient["orders_export"]>;
  };
  checkouts: {
    "get": (...args: Parameters<VendorClient["checkouts_get"]>) => ReturnType<VendorClient["checkouts_get"]>;
    "list": (...args: Parameters<VendorClient["checkouts_list"]>) => ReturnType<VendorClient["checkouts_list"]>;
    "create": (...args: Parameters<VendorClient["checkouts_create"]>) => ReturnType<VendorClient["checkouts_create"]>;
    "update": (...args: Parameters<VendorClient["checkouts_update"]>) => ReturnType<VendorClient["checkouts_update"]>;
    listAll: (query?: { organization_id?: string | Array<string> | unknown; product_id?: string | Array<string> | unknown; customer_id?: string | Array<string> | unknown; external_customer_id?: string | Array<string> | unknown; status?: "open" | "expired" | "confirmed" | "succeeded" | "failed" | Array<CheckoutStatus> | unknown; query?: string | unknown; page?: number; limit?: number; sorting?: Array<"created_at" | "-created_at" | "expires_at" | "-expires_at" | "status" | "-status"> | unknown }) => AsyncGenerator<Checkout>;
  };
  constructor(private readonly options: { baseUrl: string; token?: string; maxRetries?: number; timeout?: number }) {
    const customers_getFn = VendorClient.prototype.customers_get.bind(this);
    const customers_listFn = VendorClient.prototype.customers_list.bind(this);
    const customers_createFn = VendorClient.prototype.customers_create.bind(this);
    const customers_exportFn = VendorClient.prototype.customers_export.bind(this);
    this.customers = {
    "get": (...args: Parameters<VendorClient["customers_get"]>) => customers_getFn(...args),
    "customers_list": (...args: Parameters<VendorClient["customers_list"]>) => customers_listFn(...args),
    "create": (...args: Parameters<VendorClient["customers_create"]>) => customers_createFn(...args),
    "customers_export": (...args: Parameters<VendorClient["customers_export"]>) => customers_exportFn(...args),
    };
    const products_getFn = VendorClient.prototype.products_get.bind(this);
    const products_listFn = VendorClient.prototype.products_list.bind(this);
    const products_createFn = VendorClient.prototype.products_create.bind(this);
    const products_updateFn = VendorClient.prototype.products_update.bind(this);
    const listAllProducts_listFn = VendorClient.prototype.listAllProducts_list.bind(this);
    this.products = {
    "get": (...args: Parameters<VendorClient["products_get"]>) => products_getFn(...args),
    "list": (...args: Parameters<VendorClient["products_list"]>) => products_listFn(...args),
    "create": (...args: Parameters<VendorClient["products_create"]>) => products_createFn(...args),
    "update": (...args: Parameters<VendorClient["products_update"]>) => products_updateFn(...args),
