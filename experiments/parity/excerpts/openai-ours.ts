organizationAdminApiKeys: {
    /**
     * List organization API keys
     * @param query Query parameters.
     * operationId: admin-api-keys-list
     * @example
     * await client.organizationAdminApiKeys.list()
     */
    list: (query?: { after?: string | null; order?: "asc" | "desc"; limit?: number }, opts?: RequestOptions) => Promise<ApiKeyList>;
    /**
     * Create an organization admin API key
     * @param body Request body.
     * operationId: admin-api-keys-create
     * @example
     * await client.organizationAdminApiKeys.create({"name":"name_1","expires_in_seconds":1})
     */
    create: (body: {
  name: string;
  expires_in_seconds?: number;
}, opts?: RequestOptions) => Promise<AdminApiKeyCreateResponse>;
    /**
     * Retrieve a single organization API key
     * @param key_id Path parameter.
     * operationId: admin-api-keys-get
     * @example
     * await client.organizationAdminApiKeys.get("admin-api-key_1")
     */
    get: (key_id: string, opts?: RequestOptions) => Promise<AdminApiKey>;
    /**
     * Delete an organization admin API key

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
