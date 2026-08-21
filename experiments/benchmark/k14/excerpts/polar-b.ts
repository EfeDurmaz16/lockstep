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

  benefit_grants: {
    "list": (...args: Parameters<VendorClient["benefit_grants_list"]>) => ReturnType<VendorClient["benefit_grants_list"]>;
    listAll: (query?: { organization_id?: string | Array<string> | unknown; customer_id?: string | Array<string> | unknown; external_customer_id?: string | Array<string> | unknown; is_granted?: boolean | unknown; page?: number; limit?: number; sorting?: Array<"created_at" | "-created_at" | "granted_at" | "-granted_at" | "revoked_at" | "-revoked_at"> | unknown }) => AsyncGenerator<BenefitGrant>;
  };

    this.benefit_grants = {
    "list": (...args: Parameters<VendorClient["benefit_grants_list"]>) => benefit_grants_listFn(...args),
    "listAll": (query?: { organization_id?: string | Array<string> | unknown; customer_id?: string | Array<string> | unknown; external_customer_id?: string | Array<string> | unknown; is_granted?: boolean | unknown; page?: number; limit?: number; sorting?: Array<"created_at" | "-created_at" | "granted_at" | "-granted_at" | "revoked_at" | "-revoked_at"> | unknown }) => listAllBenefit_grants_listFn(query),
    };
