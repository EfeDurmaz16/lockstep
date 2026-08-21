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

  admin_api_keys: {
    /**
     * List organization API keys
     * @param query Query parameters.
     * @example
     * await client.admin_api_keys.list()
     */
    list: (query?: { after?: string | null; order?: "asc" | "desc"; limit?: number }, opts?: RequestOptions) => Promise<ApiKeyList>;
    /**
     * Create an organization admin API key
     * @param body Request body.
     * @example
     * await client.admin_api_keys.create({"name":"name_1","expires_in_seconds":1})
     */
    create: (body: {
  name: string;
  expires_in_seconds?: number;
}, opts?: RequestOptions) => Promise<AdminApiKeyCreateResponse>;
    /**
     * Retrieve a single organization API key
     * @param key_id Path parameter.
     * @example
     * await client.admin_api_keys.get("admin-api-key_1")
