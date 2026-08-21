op_1Clicks: {
    /**
     * List 1-Click Applications
     * @param query Query parameters.
     * operationId: oneClicks_list
     * @example
     * await client.op_1Clicks.list()
     */
    list: (query?: { type?: "droplet" | "kubernetes" }, opts?: RequestOptions) => Promise<unknown>;
    /**
     * List 1-Click Applications (all pages)
     * @param query Query parameters.
     * operationId: oneClicks_list
     * @example
     * for await (const row of client.op_1Clicks.listAll()) {}
     */
    listAll: (query?: { type?: "droplet" | "kubernetes" }) => AsyncGenerator<unknown>;
  };

    this.op_1Clicks = {
    list: (query, opts) => listFn(query, opts),
    listAll: (query?: { type?: "droplet" | "kubernetes" }) => listAllOneClicks_listFn(query),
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
