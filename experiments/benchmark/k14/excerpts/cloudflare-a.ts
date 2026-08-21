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

  access_application_scoped_policies: {
    "list": (...args: Parameters<VendorClient["access_policies_list_access_app_policies"]>) => ReturnType<VendorClient["access_policies_list_access_app_policies"]>;
    "create": (...args: Parameters<VendorClient["access_policies_create_an_access_policy"]>) => ReturnType<VendorClient["access_policies_create_an_access_policy"]>;
    "get": (...args: Parameters<VendorClient["access_policies_get_an_access_policy"]>) => ReturnType<VendorClient["access_policies_get_an_access_policy"]>;
    "access_policies_update_an_access_policy": (...args: Parameters<VendorClient["access_policies_update_an_access_policy"]>) => ReturnType<VendorClient["access_policies_update_an_access_policy"]>;
    "delete": (...args: Parameters<VendorClient["access_policies_delete_an_access_policy"]>) => ReturnType<VendorClient["access_policies_delete_an_access_policy"]>;
    "access_policies_convert_reusable": (...args: Parameters<VendorClient["access_policies_convert_reusable"]>) => ReturnType<VendorClient["access_policies_convert_reusable"]>;
  };

    this.access_application_scoped_policies = {
    "list": (...args: Parameters<VendorClient["access_policies_list_access_app_policies"]>) => access_policies_list_access_app_policiesFn(...args),
    "create": (...args: Parameters<VendorClient["access_policies_create_an_access_policy"]>) => access_policies_create_an_access_policyFn(...args),
    "get": (...args: Parameters<VendorClient["access_policies_get_an_access_policy"]>) => access_policies_get_an_access_policyFn(...args),
    "access_policies_update_an_access_policy": (...args: Parameters<VendorClient["access_policies_update_an_access_policy"]>) => access_policies_update_an_access_policyFn(...args),
    "delete": (...args: Parameters<VendorClient["access_policies_delete_an_access_policy"]>) => access_policies_delete_an_access_policyFn(...args),
    "access_policies_convert_reusable": (...args: Parameters<VendorClient["access_policies_convert_reusable"]>) => access_policies_convert_reusableFn(...args),
    };
