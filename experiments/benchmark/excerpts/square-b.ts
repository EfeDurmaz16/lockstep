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

export class Client {
  lastRequest?: { method: string; url: string; headers: Record<string, string>; body?: unknown };
  lastResponse?: { status: number; headers: Record<string, string>; requestId?: string };
  customers: {
    "get": (...args: Parameters<Client["RetrieveCustomer"]>) => ReturnType<Client["RetrieveCustomer"]>;
    "list": (...args: Parameters<Client["ListCustomers"]>) => ReturnType<Client["ListCustomers"]>;
    "CreateCustomer": (...args: Parameters<Client["CreateCustomer"]>) => ReturnType<Client["CreateCustomer"]>;
    "BulkCreateCustomers": (...args: Parameters<Client["BulkCreateCustomers"]>) => ReturnType<Client["BulkCreateCustomers"]>;
    listAll: (query?: { cursor?: string; limit?: number; sort_field?: "DEFAULT" | "CREATED_AT"; sort_order?: "DESC" | "ASC"; count?: boolean }) => AsyncGenerator<unknown>;
  };
  customersegments: {
    "get": (...args: Parameters<Client["RetrieveCustomerSegment"]>) => ReturnType<Client["RetrieveCustomerSegment"]>;
    "list": (...args: Parameters<Client["ListCustomerSegments"]>) => ReturnType<Client["ListCustomerSegments"]>;
    listAll: (query?: { cursor?: string; limit?: number }) => AsyncGenerator<unknown>;
  };
  payments: {
    "get": (...args: Parameters<Client["GetPayment"]>) => ReturnType<Client["GetPayment"]>;
    "list": (...args: Parameters<Client["ListPayments"]>) => ReturnType<Client["ListPayments"]>;
    "CreatePayment": (...args: Parameters<Client["CreatePayment"]>) => ReturnType<Client["CreatePayment"]>;
    "CancelPaymentByIdempotencyKey": (...args: Parameters<Client["CancelPaymentByIdempotencyKey"]>) => ReturnType<Client["CancelPaymentByIdempotencyKey"]>;
    listAll: (query?: { begin_time?: string; end_time?: string; sort_order?: string; cursor?: string; location_id?: string; total?: number; last_4?: string; card_brand?: string; limit?: number; is_offline_payment?: boolean; offline_begin_time?: string; offline_end_time?: string; updated_at_begin_time?: string; updated_at_end_time?: string; sort_field?: "CREATED_AT" | "OFFLINE_CREATED_AT" | "UPDATED_AT" }) => AsyncGenerator<unknown>;
  };
  orders: {
    "get": (...args: Parameters<Client["RetrieveOrder"]>) => ReturnType<Client["RetrieveOrder"]>;
    "CreateOrder": (...args: Parameters<Client["CreateOrder"]>) => ReturnType<Client["CreateOrder"]>;
    "BatchRetrieveOrders": (...args: Parameters<Client["BatchRetrieveOrders"]>) => ReturnType<Client["BatchRetrieveOrders"]>;
    "CalculateOrder": (...args: Parameters<Client["CalculateOrder"]>) => ReturnType<Client["CalculateOrder"]>;
  };
  catalog: {
    "get": (...args: Parameters<Client["RetrieveCatalogObject"]>) => ReturnType<Client["RetrieveCatalogObject"]>;
    "list": (...args: Parameters<Client["CatalogInfo"]>) => ReturnType<Client["CatalogInfo"]>;
    listAll: () => AsyncGenerator<unknown>;
  };
  constructor(private readonly options: { baseUrl: string; token?: string; maxRetries?: number; timeout?: number }) {
    const RetrieveCustomerFn = Client.prototype.RetrieveCustomer.bind(this);
    const ListCustomersFn = Client.prototype.ListCustomers.bind(this);
    const CreateCustomerFn = Client.prototype.CreateCustomer.bind(this);
    const BulkCreateCustomersFn = Client.prototype.BulkCreateCustomers.bind(this);
    const listAllListCustomersFn = Client.prototype.listAllListCustomers.bind(this);
    this.customers = {
    "get": (...args: Parameters<Client["RetrieveCustomer"]>) => RetrieveCustomerFn(...args),
    "list": (...args: Parameters<Client["ListCustomers"]>) => ListCustomersFn(...args),
    "CreateCustomer": (...args: Parameters<Client["CreateCustomer"]>) => CreateCustomerFn(...args),
    "BulkCreateCustomers": (...args: Parameters<Client["BulkCreateCustomers"]>) => BulkCreateCustomersFn(...args),
    "listAll": (query?: { cursor?: string; limit?: number; sort_field?: "DEFAULT" | "CREATED_AT"; sort_order?: "DESC" | "ASC"; count?: boolean }) => listAllListCustomersFn(query),
    };
    const RetrieveCustomerSegmentFn = Client.prototype.RetrieveCustomerSegment.bind(this);
    const ListCustomerSegmentsFn = Client.prototype.ListCustomerSegments.bind(this);
    const listAllListCustomerSegmentsFn = Client.prototype.listAllListCustomerSegments.bind(this);
    this.customersegments = {
