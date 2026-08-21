export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  readonly requestId?: string;
  constructor(status: number, body: unknown, requestId?: string) {
    super(requestId ? `${status} ${requestId}` : String(status));
    this.name = "ApiError";
    this.status = status;
    this.body = body;
    this.requestId = requestId;
  }
}

export class AuthenticationError extends ApiError {
  constructor(status: number, body: unknown, requestId?: string) {
    super(status, body, requestId);
    this.name = "AuthenticationError";
  }
}

export class RateLimitError extends ApiError {
  constructor(status: number, body: unknown, requestId?: string) {
    super(status, body, requestId);
    this.name = "RateLimitError";
  }
}

export class BadRequestError extends ApiError {
  constructor(status: number, body: unknown, requestId?: string) {
    super(status, body, requestId);
    this.name = "BadRequestError";
  }
}

export class TimeoutError extends ApiError {
  constructor(status: number, body: unknown, requestId?: string) {
    super(status, body, requestId);
    this.name = "TimeoutError";
  }
}

  donations: {
    "post_donationCampaigns": (...args: Parameters<VendorCheckoutClient["post_donationCampaigns"]>) => ReturnType<VendorCheckoutClient["post_donationCampaigns"]>;
    "post_donations": (...args: Parameters<VendorCheckoutClient["post_donations"]>) => ReturnType<VendorCheckoutClient["post_donations"]>;
  };

    this.donations = {
    "post_donationCampaigns": (...args: Parameters<VendorCheckoutClient["post_donationCampaigns"]>) => post_donationCampaignsFn(...args),
    "post_donations": (...args: Parameters<VendorCheckoutClient["post_donations"]>) => post_donationsFn(...args),
    };
