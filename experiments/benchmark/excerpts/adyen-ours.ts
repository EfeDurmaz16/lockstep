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

export class VendorCheckoutClient {
  lastRequest?: { method: string; url: string; headers: Record<string, string>; body?: unknown };
  lastResponse?: { status: number; headers: Record<string, string>; requestId?: string };
  payments: {
    "get": (...args: Parameters<VendorCheckoutClient["get_sessions_sessionId"]>) => ReturnType<VendorCheckoutClient["get_sessions_sessionId"]>;
    "post_cardDetails": (...args: Parameters<VendorCheckoutClient["post_cardDetails"]>) => ReturnType<VendorCheckoutClient["post_cardDetails"]>;
    "post_paymentMethods": (...args: Parameters<VendorCheckoutClient["post_paymentMethods"]>) => ReturnType<VendorCheckoutClient["post_paymentMethods"]>;
    "post_payments": (...args: Parameters<VendorCheckoutClient["post_payments"]>) => ReturnType<VendorCheckoutClient["post_payments"]>;
  };
  donations: {
    "post_donationCampaigns": (...args: Parameters<VendorCheckoutClient["post_donationCampaigns"]>) => ReturnType<VendorCheckoutClient["post_donationCampaigns"]>;
    "post_donations": (...args: Parameters<VendorCheckoutClient["post_donations"]>) => ReturnType<VendorCheckoutClient["post_donations"]>;
  };
  modifications: {
    "post_cancels": (...args: Parameters<VendorCheckoutClient["post_cancels"]>) => ReturnType<VendorCheckoutClient["post_cancels"]>;
    "post_payments_paymentPspReference_amountUpdates": (...args: Parameters<VendorCheckoutClient["post_payments_paymentPspReference_amountUpdates"]>) => ReturnType<VendorCheckoutClient["post_payments_paymentPspReference_amountUpdates"]>;
    "post_payments_paymentPspReference_cancels": (...args: Parameters<VendorCheckoutClient["post_payments_paymentPspReference_cancels"]>) => ReturnType<VendorCheckoutClient["post_payments_paymentPspReference_cancels"]>;
    "post_payments_paymentPspReference_captures": (...args: Parameters<VendorCheckoutClient["post_payments_paymentPspReference_captures"]>) => ReturnType<VendorCheckoutClient["post_payments_paymentPspReference_captures"]>;
  };
  orders: {
    "post_orders": (...args: Parameters<VendorCheckoutClient["post_orders"]>) => ReturnType<VendorCheckoutClient["post_orders"]>;
    "post_orders_cancel": (...args: Parameters<VendorCheckoutClient["post_orders_cancel"]>) => ReturnType<VendorCheckoutClient["post_orders_cancel"]>;
    "post_paymentMethods_balance": (...args: Parameters<VendorCheckoutClient["post_paymentMethods_balance"]>) => ReturnType<VendorCheckoutClient["post_paymentMethods_balance"]>;
  };
  payment_links: {
    "get": (...args: Parameters<VendorCheckoutClient["get_paymentLinks_linkId"]>) => ReturnType<VendorCheckoutClient["get_paymentLinks_linkId"]>;
    "create": (...args: Parameters<VendorCheckoutClient["post_paymentLinks"]>) => ReturnType<VendorCheckoutClient["post_paymentLinks"]>;
    "update": (...args: Parameters<VendorCheckoutClient["patch_paymentLinks_linkId"]>) => ReturnType<VendorCheckoutClient["patch_paymentLinks_linkId"]>;
  };
  constructor(private readonly options: { baseUrl: string; token?: string; maxRetries?: number; timeout?: number }) {
    const get_sessions_sessionIdFn = VendorCheckoutClient.prototype.get_sessions_sessionId.bind(this);
    const post_cardDetailsFn = VendorCheckoutClient.prototype.post_cardDetails.bind(this);
    const post_paymentMethodsFn = VendorCheckoutClient.prototype.post_paymentMethods.bind(this);
    const post_paymentsFn = VendorCheckoutClient.prototype.post_payments.bind(this);
    this.payments = {
    "get": (...args: Parameters<VendorCheckoutClient["get_sessions_sessionId"]>) => get_sessions_sessionIdFn(...args),
    "post_cardDetails": (...args: Parameters<VendorCheckoutClient["post_cardDetails"]>) => post_cardDetailsFn(...args),
    "post_paymentMethods": (...args: Parameters<VendorCheckoutClient["post_paymentMethods"]>) => post_paymentMethodsFn(...args),
    "post_payments": (...args: Parameters<VendorCheckoutClient["post_payments"]>) => post_paymentsFn(...args),
    };
    const post_donationCampaignsFn = VendorCheckoutClient.prototype.post_donationCampaigns.bind(this);
    const post_donationsFn = VendorCheckoutClient.prototype.post_donations.bind(this);
    this.donations = {
    "post_donationCampaigns": (...args: Parameters<VendorCheckoutClient["post_donationCampaigns"]>) => post_donationCampaignsFn(...args),
    "post_donations": (...args: Parameters<VendorCheckoutClient["post_donations"]>) => post_donationsFn(...args),
    };
    const post_cancelsFn = VendorCheckoutClient.prototype.post_cancels.bind(this);
    const post_payments_paymentPspReference_amountUpdatesFn = VendorCheckoutClient.prototype.post_payments_paymentPspReference_amountUpdates.bind(this);
    const post_payments_paymentPspReference_cancelsFn = VendorCheckoutClient.prototype.post_payments_paymentPspReference_cancels.bind(this);
    const post_payments_paymentPspReference_capturesFn = VendorCheckoutClient.prototype.post_payments_paymentPspReference_captures.bind(this);
