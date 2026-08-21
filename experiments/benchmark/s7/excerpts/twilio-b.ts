accounts: {
    /**
     * Retrieves a collection of Accounts belonging to the account used to make the request
     * @param query Query parameters.
     * operationId: ListAccount
     * @example
     * await client.accounts.get()
     */
    get: (query?: { FriendlyName?: string; Status?: "active" | "suspended" | "closed"; PageSize?: number; Page?: number; PageToken?: string }, opts?: RequestOptions) => Promise<{
  end?: number;
  first_page_uri?: string;
  next_page_uri?: string | null;
  page?: number;
  page_size?: number;
  previous_page_uri?: string | null;
  start?: number;
  uri?: string;
  accounts?: Array<api_v2010_account>;
}>;
    /**
     * Create a new Vendor Subaccount from the account making the request
     * @param body Request body.
     * operationId: CreateAccount
     * @example
     * await client.accounts.accounts({"FriendlyName":"FriendlyName_1"})
     */
    accounts: (body: {
  FriendlyName?: string;
}, opts?: RequestOptions) => Promise<api_v2010_account>;
    /**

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
