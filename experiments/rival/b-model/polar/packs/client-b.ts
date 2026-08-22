customers: {
    /**
     * Get Customer
     * @param id Path parameter.
     */
    get: (id: string, opts?: RequestOptions) => Promise<CustomerIndividual | CustomerTeam>;
    /**
     * List Customers
     * @param query Query parameters.
     * @example
     * await client.customers.list()
     */
    list: (query?: CustomersListParams, opts?: RequestOptions) => Promise<ListResource_Customer>;
    /**
     * Create Customer
     * @param body Request body.
     * @example
     * await client.customers.create({ ... })
     */
    create: (body: CustomerIndividualCreate | CustomerTeamCreate, opts?: RequestOptions) => Promise<CustomerIndividual | CustomerTeam>;
    /**
     * Update Customer
     * @param id Path parameter.
     * @param body Request body.
     */
    update: (id: string, body: CustomerUpdate, opts?: RequestOptions) => Promise<CustomerIndividual | CustomerTeam>;
    /**
     * List Customers (all pages)
     * @param query Query parameters.
     * @example
     * for await (const row of client.customers.paginate()) {}
     */
    paginate: (query?: CustomersListParams) => AsyncGenerator<CustomerIndividual | CustomerTeam>;
    /**
    * @deprecated Use paginate. Kept for one version.
     * List Customers (all pages)
     * @param query Query parameters.
     * @example
     * for await (const row of client.customers.listAll()) {}
     */
    listAll: (query?: CustomersListParams) => AsyncGenerator<CustomerIndividual | CustomerTeam>;
  };

    this.customers = {
    get: (id, opts) => getFn(id, opts),
    list: (query, opts) => listFn(query, opts),
    create: (body, opts) => createFn(body, opts),
    update: (id, body, opts) => updateFn(id, body, opts),
    paginate: (query?: CustomersListParams) => paginateCustomers_listFn(query),
    listAll: (query?: CustomersListParams) => listAllCustomers_listFn(query),
    };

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
