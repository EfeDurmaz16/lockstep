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

  admin_api_keys: {
    "list": (...args: Parameters<VendorClient["admin_api_keys_list"]>) => ReturnType<VendorClient["admin_api_keys_list"]>;
    "create": (...args: Parameters<VendorClient["admin_api_keys_create"]>) => ReturnType<VendorClient["admin_api_keys_create"]>;
    "get": (...args: Parameters<VendorClient["admin_api_keys_get"]>) => ReturnType<VendorClient["admin_api_keys_get"]>;
    "delete": (...args: Parameters<VendorClient["admin_api_keys_delete"]>) => ReturnType<VendorClient["admin_api_keys_delete"]>;
    listAll: (query?: { after?: string | null; order?: "asc" | "desc"; limit?: number }) => AsyncGenerator<AdminApiKey>;
  };

    this.admin_api_keys = {
    "list": (...args: Parameters<VendorClient["admin_api_keys_list"]>) => admin_api_keys_listFn(...args),
    "create": (...args: Parameters<VendorClient["admin_api_keys_create"]>) => admin_api_keys_createFn(...args),
    "get": (...args: Parameters<VendorClient["admin_api_keys_get"]>) => admin_api_keys_getFn(...args),
    "delete": (...args: Parameters<VendorClient["admin_api_keys_delete"]>) => admin_api_keys_deleteFn(...args),
    "listAll": (query?: { after?: string | null; order?: "asc" | "desc"; limit?: number }) => listAllAdmin_api_keys_listFn(query),
    };
