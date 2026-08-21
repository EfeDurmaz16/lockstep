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

export class VendorClient {
  lastRequest?: { method: string; url: string; headers: Record<string, string>; body?: unknown };
  lastResponse?: { status: number; headers: Record<string, string>; requestId?: string };
  accounts: {
    "get": (...args: Parameters<VendorClient["accounts_account_details"]>) => ReturnType<VendorClient["accounts_account_details"]>;
    "list": (...args: Parameters<VendorClient["accounts_list_accounts"]>) => ReturnType<VendorClient["accounts_list_accounts"]>;
    "account_creation": (...args: Parameters<VendorClient["account_creation"]>) => ReturnType<VendorClient["account_creation"]>;
    "Accounts_batchMoveAccounts": (...args: Parameters<VendorClient["Accounts_batchMoveAccounts"]>) => ReturnType<VendorClient["Accounts_batchMoveAccounts"]>;
    listAll: (query?: { name?: string; page?: number; per_page?: number; direction?: "asc" | "desc" }) => AsyncGenerator<unknown>;
  };
  zero_trust_accounts: {
    "list": (...args: Parameters<VendorClient["zero_trust_accounts_get_device_settings_for_zero_trust_account"]>) => ReturnType<VendorClient["zero_trust_accounts_get_device_settings_for_zero_trust_account"]>;
    "zero_trust_accounts_update_device_settings_for_the_zero_trust_account": (...args: Parameters<VendorClient["zero_trust_accounts_update_device_settings_for_the_zero_trust_account"]>) => ReturnType<VendorClient["zero_trust_accounts_update_device_settings_for_the_zero_trust_account"]>;
    "zero_trust_accounts_patch_device_settings_for_the_zero_trust_account": (...args: Parameters<VendorClient["zero_trust_accounts_patch_device_settings_for_the_zero_trust_account"]>) => ReturnType<VendorClient["zero_trust_accounts_patch_device_settings_for_the_zero_trust_account"]>;
    "delete": (...args: Parameters<VendorClient["zero_trust_accounts_delete_device_settings_for_zero_trust_account"]>) => ReturnType<VendorClient["zero_trust_accounts_delete_device_settings_for_zero_trust_account"]>;
  };
  account_user_group_members: {
    "get": (...args: Parameters<VendorClient["account_user_group_member_get"]>) => ReturnType<VendorClient["account_user_group_member_get"]>;
    "list": (...args: Parameters<VendorClient["account_user_group_member_list"]>) => ReturnType<VendorClient["account_user_group_member_list"]>;
    "create": (...args: Parameters<VendorClient["account_user_group_member_create"]>) => ReturnType<VendorClient["account_user_group_member_create"]>;
    "update": (...args: Parameters<VendorClient["account_user_group_members_update"]>) => ReturnType<VendorClient["account_user_group_members_update"]>;
  };
  account_user_groups: {
    "get": (...args: Parameters<VendorClient["account_user_group_details"]>) => ReturnType<VendorClient["account_user_group_details"]>;
    "list": (...args: Parameters<VendorClient["account_user_group_list"]>) => ReturnType<VendorClient["account_user_group_list"]>;
    "create": (...args: Parameters<VendorClient["account_user_group_create"]>) => ReturnType<VendorClient["account_user_group_create"]>;
    "update": (...args: Parameters<VendorClient["account_user_group_update"]>) => ReturnType<VendorClient["account_user_group_update"]>;
  };
  constructor(private readonly options: { baseUrl: string; token?: string; maxRetries?: number; timeout?: number }) {
    const accounts_account_detailsFn = VendorClient.prototype.accounts_account_details.bind(this);
    const accounts_list_accountsFn = VendorClient.prototype.accounts_list_accounts.bind(this);
    const account_creationFn = VendorClient.prototype.account_creation.bind(this);
    const Accounts_batchMoveAccountsFn = VendorClient.prototype.Accounts_batchMoveAccounts.bind(this);
    const listAllAccounts_list_accountsFn = VendorClient.prototype.listAllAccounts_list_accounts.bind(this);
    this.accounts = {
    "get": (...args: Parameters<VendorClient["accounts_account_details"]>) => accounts_account_detailsFn(...args),
    "list": (...args: Parameters<VendorClient["accounts_list_accounts"]>) => accounts_list_accountsFn(...args),
    "account_creation": (...args: Parameters<VendorClient["account_creation"]>) => account_creationFn(...args),
    "Accounts_batchMoveAccounts": (...args: Parameters<VendorClient["Accounts_batchMoveAccounts"]>) => Accounts_batchMoveAccountsFn(...args),
    "listAll": (query?: { name?: string; page?: number; per_page?: number; direction?: "asc" | "desc" }) => listAllAccounts_list_accountsFn(query),
    };
    const zero_trust_accounts_get_device_settings_for_zero_trust_accountFn = VendorClient.prototype.zero_trust_accounts_get_device_settings_for_zero_trust_account.bind(this);
    const zero_trust_accounts_update_device_settings_for_the_zero_trust_accountFn = VendorClient.prototype.zero_trust_accounts_update_device_settings_for_the_zero_trust_account.bind(this);
    const zero_trust_accounts_patch_device_settings_for_the_zero_trust_accountFn = VendorClient.prototype.zero_trust_accounts_patch_device_settings_for_the_zero_trust_account.bind(this);
    const zero_trust_accounts_delete_device_settings_for_zero_trust_accountFn = VendorClient.prototype.zero_trust_accounts_delete_device_settings_for_zero_trust_account.bind(this);
    this.zero_trust_accounts = {
    "list": (...args: Parameters<VendorClient["zero_trust_accounts_get_device_settings_for_zero_trust_account"]>) => zero_trust_accounts_get_device_settings_for_zero_trust_accountFn(...args),
    "zero_trust_accounts_update_device_settings_for_the_zero_trust_account": (...args: Parameters<VendorClient["zero_trust_accounts_update_device_settings_for_the_zero_trust_account"]>) => zero_trust_accounts_update_device_settings_for_the_zero_trust_accountFn(...args),
    "zero_trust_accounts_patch_device_settings_for_the_zero_trust_account": (...args: Parameters<VendorClient["zero_trust_accounts_patch_device_settings_for_the_zero_trust_account"]>) => zero_trust_accounts_patch_device_settings_for_the_zero_trust_accountFn(...args),
    "delete": (...args: Parameters<VendorClient["zero_trust_accounts_delete_device_settings_for_zero_trust_account"]>) => zero_trust_accounts_delete_device_settings_for_zero_trust_accountFn(...args),
