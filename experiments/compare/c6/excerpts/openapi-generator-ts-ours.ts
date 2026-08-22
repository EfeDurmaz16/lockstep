customers: {
    /**
     * List customers
     * operationId: listCustomers
     * @example
     * await client.customers.list()
     */
    list: (opts?: RequestOptions) => Promise<Array<Customer>>;
    /**
     * Create a customer
     * @param body Request body.
     * operationId: createCustomer
     * @example
     * await client.customers.create({"email":"user1@example.com","name":"name_1","phone":"phone_1"})
     */
    create: (body: NewCustomer, opts?: RequestOptions) => Promise<Customer>;
    /**
     * Fetch a customer
     * @param id Path parameter.
     * operationId: getCustomer
     * @example
     * await client.customers.get("customer_1")
     */
    get: (id: string, opts?: RequestOptions) => Promise<Customer>;
    /**
     * Update a customer
     * @param id Path parameter.
     * @param body Request body.
     * operationId: updateCustomer
     * @example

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
