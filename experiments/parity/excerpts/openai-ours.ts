organizationAdminApiKeys: {
    /**
     * List organization API keys
     * @param query Query parameters.
     * @example
     * await client.organizationAdminApiKeys.list()
     */
    list: (query?: AdminApiKeysListParams, opts?: RequestOptions) => Promise<ApiKeyList>;
    /**
     * Create an organization admin API key
     * @param body Request body.
     * @example
     * await client.organizationAdminApiKeys.create({ ... })
     */
    create: (body: AdminApiKeysCreateBody, opts?: RequestOptions) => Promise<AdminApiKeyCreateResponse>;
    /**
     * Retrieve a single organization API key
     * @param key_id Path parameter.
     */
    get: (key_id: string, opts?: RequestOptions) => Promise<AdminApiKey>;
    /**
     * Delete an organization admin API key
     * @param key_id Path parameter.
     */
    delete: (key_id: string, opts?: RequestOptions) => Promise<{
  id: string;
  object: "organization.admin_api_key.deleted";
  deleted: boolean;
}>;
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
