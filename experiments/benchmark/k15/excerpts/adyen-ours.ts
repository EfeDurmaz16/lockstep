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

  donations: {
    /**
     * Get a list of donation campaigns.
     * @param body Request body.
     * @example
     * await client.donations.post_donationCampaigns({ /* body */ })
     */
    post_donationCampaigns: (body: DonationCampaignsRequest, headers?: { "Idempotency-Key"?: string | number | boolean }, opts?: RequestOptions) => Promise<DonationCampaignsResponse>;
    /**
     * Make a donation
     * @param body Request body.
     * @example
     * await client.donations.post_donations({ /* body */ })
     */
    post_donations: (body: DonationPaymentRequest, headers?: { "Idempotency-Key"?: string | number | boolean }, opts?: RequestOptions) => Promise<DonationPaymentResponse>;
  };

    this.donations = {
