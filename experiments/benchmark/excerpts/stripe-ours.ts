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
    "list": (...args: Parameters<Client["GetCustomers"]>) => ReturnType<Client["GetCustomers"]>;
    "create": (...args: Parameters<Client["PostCustomers"]>) => ReturnType<Client["PostCustomers"]>;
    "get": (...args: Parameters<Client["GetCustomersCustomer"]>) => ReturnType<Client["GetCustomersCustomer"]>;
    "run": (...args: Parameters<Client["PostCustomersCustomer"]>) => ReturnType<Client["PostCustomersCustomer"]>;
    listAll: (query?: { created?: {
  gt?: number;
  gte?: number;
  lt?: number;
  lte?: number;
} | number; email?: string; ending_before?: string; expand?: Array<string>; limit?: number; starting_after?: string; test_clock?: string }) => AsyncGenerator<customer>;
  };
  charges: {
    "list": (...args: Parameters<Client["GetCharges"]>) => ReturnType<Client["GetCharges"]>;
    "create": (...args: Parameters<Client["PostCharges"]>) => ReturnType<Client["PostCharges"]>;
    "get": (...args: Parameters<Client["GetChargesCharge"]>) => ReturnType<Client["GetChargesCharge"]>;
    "run": (...args: Parameters<Client["PostChargesCharge"]>) => ReturnType<Client["PostChargesCharge"]>;
    listAll: (query?: { created?: {
  gt?: number;
  gte?: number;
  lt?: number;
  lte?: number;
} | number; customer?: string; ending_before?: string; expand?: Array<string>; limit?: number; payment_intent?: string; starting_after?: string; transfer_group?: string }) => AsyncGenerator<charge>;
  };
  products: {
    "GetClimateProducts": (...args: Parameters<Client["GetClimateProducts"]>) => ReturnType<Client["GetClimateProducts"]>;
    "get": (...args: Parameters<Client["GetClimateProductsProduct"]>) => ReturnType<Client["GetClimateProductsProduct"]>;
    "GetProducts": (...args: Parameters<Client["GetProducts"]>) => ReturnType<Client["GetProducts"]>;
    "create": (...args: Parameters<Client["PostProducts"]>) => ReturnType<Client["PostProducts"]>;
  };
  accept: {
    "create": (...args: Parameters<Client["PostQuotesQuoteAccept"]>) => ReturnType<Client["PostQuotesQuoteAccept"]>;
  };
  account: {
    "list": (...args: Parameters<Client["GetAccount"]>) => ReturnType<Client["GetAccount"]>;
    listAll: (query?: { expand?: Array<string> }) => AsyncGenerator<unknown>;
  };
  account_links: {
    "PostAccountLinks": (...args: Parameters<Client["PostAccountLinks"]>) => ReturnType<Client["PostAccountLinks"]>;
    "PostV2CoreAccountLinks": (...args: Parameters<Client["PostV2CoreAccountLinks"]>) => ReturnType<Client["PostV2CoreAccountLinks"]>;
  };
  constructor(private readonly options: { baseUrl: string; token?: string; maxRetries?: number; timeout?: number }) {
    const GetCustomersFn = Client.prototype.GetCustomers.bind(this);
    const PostCustomersFn = Client.prototype.PostCustomers.bind(this);
    const GetCustomersCustomerFn = Client.prototype.GetCustomersCustomer.bind(this);
    const PostCustomersCustomerFn = Client.prototype.PostCustomersCustomer.bind(this);
    const listAllGetCustomersFn = Client.prototype.listAllGetCustomers.bind(this);
