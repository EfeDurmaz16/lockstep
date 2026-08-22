environmentsWork: {
    /**
     * Acknowledge Work
     * @param environment_id Path parameter.
     * @param work_id Path parameter.
     */
    ackBetaTrue: (environment_id: string, work_id: string, headers?: { "Vendor-beta"?: string | number | boolean; "Vendor-version"?: string | number | boolean; "authorization"?: string | number | boolean }, opts?: RequestOptions) => Promise<BetaSelfHostedWork>;
  };

    this.environmentsWork = {
    ackBetaTrue: (environment_id, work_id, headers, opts) => ackBetaTrueFn(environment_id, work_id, headers, opts),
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
