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

  access_application_scoped_policies: {
    /**
     * List Access application policies
     * @param app_id Path parameter.
     * @param account_id Path parameter.
     * @param query Query parameters.
     * @example
     * await client.access_application_scoped_policies.list("access-application-scoped-policy_1", "access-application-scoped-policy_1")
     */
    list: (app_id: string, account_id: string, query?: { page?: number; per_page?: number }, opts?: RequestOptions) => Promise<access_response_collection_8>;
    /**
     * Create an Access application policy
     * @param app_id Path parameter.
     * @param account_id Path parameter.
     * @param body Request body.
     * @example
     * await client.access_application_scoped_policies.create("access-application-scoped-policy_1", "access-application-scoped-policy_1", { /* body */ })
     */
    create: (app_id: string, account_id: string, body: access_app_policy_request | access_base_policy_req, opts?: RequestOptions) => Promise<access_single_response_9>;
    /**
     * Get an Access application policy
     * @param app_id Path parameter.
     * @param policy_id Path parameter.
