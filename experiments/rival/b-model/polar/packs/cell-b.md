You are completing jobs with one TypeScript API client.
You will be given that client's source and a task list.
Do not guess the vendor or the generator. Do not mention product names.
You see one client only. Do not search the repository. Do not open other files.
You cannot call HTTP. Completion means you named the method you would call.
For each task, list method names you would try, in order, until you believe you have the right one.
Wrong guesses are names before the first name you believe is correct.
Use dotted names when the client nests methods on a resource, for example resource.method.
Reply with JSON only:
{"tasks":[{"kind":"...","guesses":["..."],"chosen":"...","completes":true}]}

## Tasks

```json
[
  {
    "kind": "read",
    "ask": "Read one customers record.",
    "resource": "customers"
  },
  {
    "kind": "list-filter",
    "ask": "List customers with a filter.",
    "resource": "customers"
  },
  {
    "kind": "create-read",
    "ask": "Create a customers record then read it back.",
    "resource": "customers"
  },
  {
    "kind": "missing",
    "ask": "Read a customers id that does not exist.",
    "resource": "customers"
  },
  {
    "kind": "rate-limit",
    "ask": "Call a customers read that is rate limited.",
    "resource": "customers"
  }
]
```

## Client source

```ts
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
```
