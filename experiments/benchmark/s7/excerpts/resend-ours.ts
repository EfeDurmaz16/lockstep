apiKeys: {
    /**
     * Retrieve a list of API keys
     * @param query Query parameters.
     * operationId: api-keys/list
     * @example
     * await client.apiKeys.list()
     */
    list: (query?: { limit?: number; after?: string; before?: string }, opts?: RequestOptions) => Promise<ListApiKeysResponse>;
    /**
     * Create a new API key
     * @param body Request body.
     * operationId: api-keys/create
     * @example
     * await client.apiKeys.create({"name":"name_1","permission":"sending_access","domain_id":"domain_id_1"})
     */
    create: (body: CreateApiKeyRequest, opts?: RequestOptions) => Promise<CreateApiKeyResponse>;
    /**
     * Remove an existing API key
     * @param api_key_id Path parameter.
     * operationId: api-keys/remove
     * @example
     * await client.apiKeys.delete("api-key_1")
     */
    delete: (api_key_id: string, opts?: RequestOptions) => Promise<DeleteApiKeyResponse>;
    /**
     * Retrieve a list of API keys (all pages)
     * @param query Query parameters.
     * operationId: api-keys/list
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
