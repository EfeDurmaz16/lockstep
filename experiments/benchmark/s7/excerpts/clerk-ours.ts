actorTokens: {
    /**
     * Create actor token
     * @param body Request body.
     * operationId: CreateActorToken
     * @example
     * await client.actorTokens.create({ /* body */ })
     */
    create: (body: {
  user_id: string;
  actor: {
  sub: string;
};
  expires_in_seconds?: number;
  session_max_duration_in_seconds?: number;
}, opts?: RequestOptions) => Promise<unknown>;
    /**
     * Revoke actor token
     * @param actor_token_id Path parameter.
     * operationId: RevokeActorToken
     * @example
     * await client.actorTokens.revoke("actor-token_1")
     */
    revoke: (actor_token_id: string, opts?: RequestOptions) => Promise<unknown>;
  };

    this.actorTokens = {
    create: (body, opts) => createFn(body, opts),
    revoke: (actor_token_id, opts) => revokeFn(actor_token_id, opts),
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
