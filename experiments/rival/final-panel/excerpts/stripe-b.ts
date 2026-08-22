account: {
    /**
     * Retrieve account
     * @param query Query parameters.
     * @example
     * await client.account.list()
     */
    list: (body?: Record<string, unknown>, query?: AccountListParams, opts?: RequestOptions) => Promise<account>;
    /**
     * Retrieve account (all pages)
     * @param query Query parameters.
     * @example
     * for await (const row of client.account.paginate()) {}
     */
    paginate: (query?: AccountListParams) => AsyncGenerator<unknown>;
    /**
    * @deprecated Use paginate. Kept for one version.
     * Retrieve account (all pages)
     * @param query Query parameters.
     * @example
     * for await (const row of client.account.listAll()) {}
     */
    listAll: (query?: AccountListParams) => AsyncGenerator<unknown>;
  };

    this.account = {
    list: (body, query, opts) => listFn(body, query, opts),
    paginate: (query?: AccountListParams) => paginateGetAccountFn(query),
    listAll: (query?: AccountListParams) => listAllGetAccountFn(query),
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
