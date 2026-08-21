accountsAccessAppsPolicies: {
    /**
     * List Access application policies
     * @param app_id Path parameter.
     * @param account_id Path parameter.
     * @param query Query parameters.
     * operationId: access-policies-list-access-app-policies
     * @example
     * await client.accountsAccessAppsPolicies.list("access-application-scoped-policy_1", "access-application-scoped-policy_1")
     */
    list: (app_id: string, account_id: string, query?: { page?: number; per_page?: number }, opts?: RequestOptions) => Promise<access_response_collection_8>;
    /**
     * Get an Access application policy
     * @param app_id Path parameter.
     * @param policy_id Path parameter.
     * @param account_id Path parameter.
     * operationId: access-policies-get-an-access-policy
     * @example
     * await client.accountsAccessAppsPolicies.get("access-application-scoped-policy_1", "access-application-scoped-policy_1", "access-application-scoped-policy_1")
     */
    get: (app_id: string, policy_id: string, account_id: string, opts?: RequestOptions) => Promise<access_single_response_9>;
    /**
     * Update an Access application policy
     * @param app_id Path parameter.
     * @param policy_id Path parameter.
     * @param account_id Path parameter.
     * @param body Request body.
     * operationId: access-policies-update-an-access-policy
     * @example
     * await client.accountsAccessAppsPolicies.update("access-application-scoped-policy_1", "access-application-scoped-policy_1", "access-application-scoped-policy_1", { /* body */ })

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
