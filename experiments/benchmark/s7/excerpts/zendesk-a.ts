accountEmailSettings: {
    /**
     * Show Email Settings
     * operationId: GetAccountEmailSettings
     * @example
     * await client.accountEmailSettings.list()
     */
    list: (opts?: RequestOptions) => Promise<EmailSettingsResponse>;
    /**
     * Update Email Settings
     * @param body Request body.
     * operationId: UpdateAccountEmailSettings
     * @example
     * await client.accountEmailSettings.update({ /* body */ })
     */
    update: (body: UpdateEmailSettingsRequest, opts?: RequestOptions) => Promise<EmailSettingsResponse>;
    /**
     * Show Email Settings (all pages)
     * operationId: GetAccountEmailSettings
     * @example
     * for await (const row of client.accountEmailSettings.listAll()) {}
     */
    listAll: () => AsyncGenerator<unknown>;
  };

    this.accountEmailSettings = {
    list: (opts) => listFn(opts),
    update: (body, opts) => updateFn(body, opts),
    listAll: () => listAllGetAccountEmailSettingsFn(),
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
