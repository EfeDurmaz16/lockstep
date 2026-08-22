accounts: {
    /**
     * Account Details
     * @param account_id Path parameter.
     */
    get: (account_id: string, opts?: RequestOptions) => Promise<iam_response_single_account>;
    /**
     * List Accounts
     * @param query Query parameters.
     * @example
     * await client.accounts.list()
     */
    list: (query?: AccountsListParams, opts?: RequestOptions) => Promise<iam_response_collection_accounts>;
    /**
     * Create an account
     * @param body Request body.
     * @example
     * await client.accounts.create({ ... })
     */
    create: (body: iam_create_account, opts?: RequestOptions) => Promise<iam_response_single_account>;
    /**
     * Update Account
     * @param account_id Path parameter.
     * @param body Request body.
     */
    update: (account_id: string, body: iam_components_schemas_account, opts?: RequestOptions) => Promise<iam_response_single_account>;
    /**
     * Create Zero Trust account
     * @param account_id Path parameter.
     */
    gateway: (account_id: string, opts?: RequestOptions) => Promise<zero_trust_gateway_gateway_account>;
    /**
     * List Accounts (all pages)
     * @param query Query parameters.
     * @example
     * for await (const row of client.accounts.paginate()) {}
     */
    paginate: (query?: AccountsListParams) => AsyncGenerator<iam_account>;
    /**
    * @deprecated Use paginate. Kept for one version.
     * List Accounts (all pages)
     * @param query Query parameters.
     * @example
     * for await (const row of client.accounts.listAll()) {}
     */
    listAll: (query?: AccountsListParams) => AsyncGenerator<iam_account>;
  };

    this.accounts = {
    get: (account_id, opts) => getFn(account_id, opts),
    list: (query, opts) => listFn(query, opts),
    create: (body, opts) => createFn(body, opts),
    update: (account_id, body, opts) => updateFn(account_id, body, opts),
    gateway: (account_id, opts) => gatewayFn(account_id, opts),
    paginate: (query?: AccountsListParams) => paginateAccounts_list_accountsFn(query),
    listAll: (query?: AccountsListParams) => listAllAccounts_list_accountsFn(query),
    };

  accountsGateway: {
    /**
     * Get Zero Trust account information
     * @param account_id Path parameter.
     */
    list: (account_id: string, opts?: RequestOptions) => Promise<zero_trust_gateway_gateway_account>;
  };

    this.accountsGateway = {
    list: (account_id, opts) => listFn_3(account_id, opts),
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
