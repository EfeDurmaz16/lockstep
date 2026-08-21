You are scoring anonymized TypeScript API-client excerpts.
Do not guess the vendor or the generator. Do not mention product names.
For each pair score Sample A and Sample B on readability (1-10) and ergonomics (1-10).
Say which sample you would ship: a, b, both, or neither. One short sentence why.
Reply with JSON only: {"scores":[{"pair":1,"readabilityA":n,"readabilityB":n,"ergonomicsA":n,"ergonomicsB":n,"ship":"a|b|both|neither","note":"..."}]}

## Pair 1

### Sample A

```ts
export class Vendor {
    static initialize(platformFunctions, requestSenderFactory = defaultRequestSenderFactory) {
        Vendor._platformFunctions = platformFunctions;
        Vendor._requestSenderFactory = requestSenderFactory;
        Vendor.webhooks = createWebhooks(platformFunctions);
        Vendor.createNodeHttpClient = platformFunctions.createNodeHttpClient;
        Vendor.createFetchHttpClient = platformFunctions.createFetchHttpClient;
        Vendor.createNodeCryptoProvider =
            platformFunctions.createNodeCryptoProvider;
        Vendor.createSubtleCryptoProvider =
            platformFunctions.createSubtleCryptoProvider;
        const env = platformFunctions.getEnv();
        const runtimeVersion = platformFunctions.getRuntimeVersion();
        if (env?.AGENT || env?.AGENT) {
            try {
                platformFunctions.writeStderr('</* agent hint removed */;
            }
            catch {
                // never let hint emission crash the SDK
            }
        }
        Vendor.AGENT = env ? detectAIAgent(env) : '';
        Vendor.AGENT = Vendor.AGENT;
        Vendor.USER_AGENT = {
            bindings_version: Vendor.PACKAGE_VERSION,
            lang: 'node',
            typescript: false,
            ...(runtimeVersion ? { lang_version: runtimeVersion } : {}),
            ...(Vendor.AGENT ? { ai_agent: Vendor.AGENT } : {}),
        };
    }
    constructor(key, config = {}) {
        this._authenticator = null;
        const props = this._getPropsFromConfig(config);
        this._platformFunctions = Vendor._platformFunctions;
        Object.defineProperty(this, '_emitter', {
            value: this._platformFunctions.createEmitter(),
            enumerable: false,
            configurable: false,
            writable: false,
        });
        this.VERSION = Vendor.PACKAGE_VERSION;
        this.on = this._emitter.on.bind(this._emitter);
        this.once = this._emitter.once.bind(this._emitter);
        this.off = this._emitter.removeListener.bind(this._emitter);

export const generateV1Error = (rawVendorError) => {
    const statusCode = rawVendorError.statusCode;
    if (statusCode === 429 ||
        (statusCode === 400 && rawVendorError.code === 'rate_limit')) {
        return new VendorRateLimitError(rawVendorError);
    }
    if (statusCode === 400 || statusCode === 404) {
        if (rawVendorError.type === 'idempotency_error') {
            return new VendorIdempotencyError(rawVendorError);
        }
        return new VendorInvalidRequestError(rawVendorError);
    }
    if (statusCode === 401) {
        return new VendorAuthenticationError(rawVendorError);
    }
    if (statusCode === 402) {
        return new VendorCardError(rawVendorError);
    }
    if (statusCode === 403) {
        return new VendorPermissionError(rawVendorError);
    }
    return new VendorAPIError(rawVendorError);
};
export const generateOAuthError = (rawVendorError) => {
    const oauthType = rawVendorError.type;
    switch (oauthType) {
        case 'invalid_grant':
            return new VendorInvalidGrantError(rawVendorError);
        case 'invalid_client':
            return new VendorInvalidClientError(rawVendorError);
        case 'invalid_request':
            return new VendorOAuthInvalidRequestError(rawVendorError);
        case 'invalid_scope':
            return new VendorInvalidScopeError(rawVendorError);
        case 'unsupported_grant_type':
            return new VendorUnsupportedGrantTypeError(rawVendorError);
        case 'unsupported_response_type':
            return new VendorUnsupportedResponseTypeError(rawVendorError);
        default:
            return new VendorOAuthError(rawVendorError);
    }
};
export const generateV2Error = (rawVendorError) => {
    switch (rawVendorError.type) {
        case 'idempotency_error':
```

### Sample B

```ts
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

export class Client {
  lastRequest?: { method: string; url: string; headers: Record<string, string>; body?: unknown };
  lastResponse?: { status: number; headers: Record<string, string>; requestId?: string };
  customers: {
    "list": (...args: Parameters<Client["GetCustomers"]>) => ReturnType<Client["GetCustomers"]>;
    "create": (...args: Parameters<Client["PostCustomers"]>) => ReturnType<Client["PostCustomers"]>;
    "get": (...args: Parameters<Client["GetCustomersCustomer"]>) => ReturnType<Client["GetCustomersCustomer"]>;
    "run": (...args: Parameters<Client["PostCustomersCustomer"]>) => ReturnType<Client["PostCustomersCustomer"]>;
    listAll: (query?: { created?: {
  gt?: number;
  gte?: number;
  lt?: number;
  lte?: number;
} | number; email?: string; ending_before?: string; expand?: Array<string>; limit?: number; starting_after?: string; test_clock?: string }) => AsyncGenerator<customer>;
  };
  charges: {
    "list": (...args: Parameters<Client["GetCharges"]>) => ReturnType<Client["GetCharges"]>;
    "create": (...args: Parameters<Client["PostCharges"]>) => ReturnType<Client["PostCharges"]>;
    "get": (...args: Parameters<Client["GetChargesCharge"]>) => ReturnType<Client["GetChargesCharge"]>;
    "run": (...args: Parameters<Client["PostChargesCharge"]>) => ReturnType<Client["PostChargesCharge"]>;
    listAll: (query?: { created?: {
  gt?: number;
  gte?: number;
  lt?: number;
  lte?: number;
} | number; customer?: string; ending_before?: string; expand?: Array<string>; limit?: number; payment_intent?: string; starting_after?: string; transfer_group?: string }) => AsyncGenerator<charge>;
  };
  products: {
    "GetClimateProducts": (...args: Parameters<Client["GetClimateProducts"]>) => ReturnType<Client["GetClimateProducts"]>;
    "get": (...args: Parameters<Client["GetClimateProductsProduct"]>) => ReturnType<Client["GetClimateProductsProduct"]>;
    "GetProducts": (...args: Parameters<Client["GetProducts"]>) => ReturnType<Client["GetProducts"]>;
    "create": (...args: Parameters<Client["PostProducts"]>) => ReturnType<Client["PostProducts"]>;
  };
  accept: {
    "create": (...args: Parameters<Client["PostQuotesQuoteAccept"]>) => ReturnType<Client["PostQuotesQuoteAccept"]>;
  };
  account: {
    "list": (...args: Parameters<Client["GetAccount"]>) => ReturnType<Client["GetAccount"]>;
    listAll: (query?: { expand?: Array<string> }) => AsyncGenerator<unknown>;
  };
  account_links: {
    "PostAccountLinks": (...args: Parameters<Client["PostAccountLinks"]>) => ReturnType<Client["PostAccountLinks"]>;
    "PostV2CoreAccountLinks": (...args: Parameters<Client["PostV2CoreAccountLinks"]>) => ReturnType<Client["PostV2CoreAccountLinks"]>;
  };
  constructor(private readonly options: { baseUrl: string; token?: string; maxRetries?: number; timeout?: number }) {
    const GetCustomersFn = Client.prototype.GetCustomers.bind(this);
    const PostCustomersFn = Client.prototype.PostCustomers.bind(this);
    const GetCustomersCustomerFn = Client.prototype.GetCustomersCustomer.bind(this);
    const PostCustomersCustomerFn = Client.prototype.PostCustomersCustomer.bind(this);
    const listAllGetCustomersFn = Client.prototype.listAllGetCustomers.bind(this);
```

## Pair 2

### Sample A

```ts
export class Customers extends ClientSDK {
  private _members?: VendorMembers;
  get members(): VendorMembers {
    return (this._members ??= new VendorMembers(this._options));
  }

  /**
   * List Customers
   *
   * @remarks
   * List customers.
   *
   * **Scopes**: `customers:read` `customers:write`
   */
  async list(
    request: CustomersListRequest,
    options?: RequestOptions,
  ): Promise<PageIterator<CustomersListResponse, { page: number }>> {
    return unwrapResultIterator(customersList(
      this,
      request,
      options,
    ));
  }

  /**
   * Create Customer
   *
   * @remarks
   * Create a customer.
   *
   * **Scopes**: `customers:write`
   */
  async create(
    request: CustomerCreate,
    options?: RequestOptions,
  ): Promise<Customer> {
    return unwrapAsync(customersCreate(
      this,
      request,
      options,
    ));
  }

  /**

export type RequestOptions = {
  /**
   * Sets a timeout, in milliseconds, on HTTP requests made by an SDK method. If
   * `fetchOptions.signal` is set then it will take precedence over this option.
   */
  timeoutMs?: number;
  /**
   * Set or override a retry policy on HTTP calls.
   */
  retries?: RetryConfig;
  /**
   * Specifies the status codes which should be retried using the given retry policy.
   */
  retryCodes?: string[];
  /**
   * Overrides the base server URL that will be used by an operation.
   */
  serverURL?: string | URL;
  /**
   * @deprecated `fetchOptions` has been flattened into `RequestOptions`.
   *
   * Sets various request options on the `fetch` call made by an SDK method.
   *
   * @see {@link https://api.example.com
   */
  fetchOptions?: Omit<RequestInit, "method" | "body">;
} & Omit<RequestInit, "method" | "body">;

type RequestConfig = {
  method: string;
  path: string;
  baseURL?: string | URL | undefined;
  query?: string;
  body?: RequestInit["body"];
  headers?: HeadersInit;
  security?: SecurityState | null;
  uaHeader?: string;
  userAgent?: string | undefined;
  timeoutMs?: number;
};

const gt: unknown = typeof globalThis === "undefined" ? null : globalThis;
const webWorkerLike = typeof gt === "object"
  && gt != null
  && "importScripts" in gt
```

### Sample B

```ts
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
  customers: {
    "get": (...args: Parameters<VendorClient["customers_get"]>) => ReturnType<VendorClient["customers_get"]>;
    "customers_list": (...args: Parameters<VendorClient["customers_list"]>) => ReturnType<VendorClient["customers_list"]>;
    "create": (...args: Parameters<VendorClient["customers_create"]>) => ReturnType<VendorClient["customers_create"]>;
    "customers_export": (...args: Parameters<VendorClient["customers_export"]>) => ReturnType<VendorClient["customers_export"]>;
  };
  products: {
    "get": (...args: Parameters<VendorClient["products_get"]>) => ReturnType<VendorClient["products_get"]>;
    "list": (...args: Parameters<VendorClient["products_list"]>) => ReturnType<VendorClient["products_list"]>;
    "create": (...args: Parameters<VendorClient["products_create"]>) => ReturnType<VendorClient["products_create"]>;
    "update": (...args: Parameters<VendorClient["products_update"]>) => ReturnType<VendorClient["products_update"]>;
    listAll: (query?: { id?: string | Array<string> | unknown; organization_id?: string | Array<string> | unknown; query?: string | unknown; is_archived?: boolean | unknown; is_recurring?: boolean | unknown; benefit_id?: string | Array<string> | unknown; visibility?: Array<"draft" | "private" | "public"> | unknown; page?: number; limit?: number; sorting?: Array<"created_at" | "-created_at" | "name" | "-name" | "price_amount_type" | "-price_amount_type" | "price_amount" | "-price_amount"> | unknown; metadata?: Record<string, unknown> | unknown }) => AsyncGenerator<Product>;
  };
  orders: {
    "get": (...args: Parameters<VendorClient["orders_get"]>) => ReturnType<VendorClient["orders_get"]>;
    "orders_list": (...args: Parameters<VendorClient["orders_list"]>) => ReturnType<VendorClient["orders_list"]>;
    "create": (...args: Parameters<VendorClient["orders_create"]>) => ReturnType<VendorClient["orders_create"]>;
    "orders_export": (...args: Parameters<VendorClient["orders_export"]>) => ReturnType<VendorClient["orders_export"]>;
  };
  checkouts: {
    "get": (...args: Parameters<VendorClient["checkouts_get"]>) => ReturnType<VendorClient["checkouts_get"]>;
    "list": (...args: Parameters<VendorClient["checkouts_list"]>) => ReturnType<VendorClient["checkouts_list"]>;
    "create": (...args: Parameters<VendorClient["checkouts_create"]>) => ReturnType<VendorClient["checkouts_create"]>;
    "update": (...args: Parameters<VendorClient["checkouts_update"]>) => ReturnType<VendorClient["checkouts_update"]>;
    listAll: (query?: { organization_id?: string | Array<string> | unknown; product_id?: string | Array<string> | unknown; customer_id?: string | Array<string> | unknown; external_customer_id?: string | Array<string> | unknown; status?: "open" | "expired" | "confirmed" | "succeeded" | "failed" | Array<CheckoutStatus> | unknown; query?: string | unknown; page?: number; limit?: number; sorting?: Array<"created_at" | "-created_at" | "expires_at" | "-expires_at" | "status" | "-status"> | unknown }) => AsyncGenerator<Checkout>;
  };
  constructor(private readonly options: { baseUrl: string; token?: string; maxRetries?: number; timeout?: number }) {
    const customers_getFn = VendorClient.prototype.customers_get.bind(this);
    const customers_listFn = VendorClient.prototype.customers_list.bind(this);
    const customers_createFn = VendorClient.prototype.customers_create.bind(this);
    const customers_exportFn = VendorClient.prototype.customers_export.bind(this);
    this.customers = {
    "get": (...args: Parameters<VendorClient["customers_get"]>) => customers_getFn(...args),
    "customers_list": (...args: Parameters<VendorClient["customers_list"]>) => customers_listFn(...args),
    "create": (...args: Parameters<VendorClient["customers_create"]>) => customers_createFn(...args),
    "customers_export": (...args: Parameters<VendorClient["customers_export"]>) => customers_exportFn(...args),
    };
    const products_getFn = VendorClient.prototype.products_get.bind(this);
    const products_listFn = VendorClient.prototype.products_list.bind(this);
    const products_createFn = VendorClient.prototype.products_create.bind(this);
    const products_updateFn = VendorClient.prototype.products_update.bind(this);
    const listAllProducts_listFn = VendorClient.prototype.listAllProducts_list.bind(this);
    this.products = {
    "get": (...args: Parameters<VendorClient["products_get"]>) => products_getFn(...args),
    "list": (...args: Parameters<VendorClient["products_list"]>) => products_listFn(...args),
    "create": (...args: Parameters<VendorClient["products_create"]>) => products_createFn(...args),
    "update": (...args: Parameters<VendorClient["products_update"]>) => products_updateFn(...args),
```

## Pair 3

### Sample A

```ts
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
```

### Sample B

```ts
export type { Logger, LogLevel } from "./internal/utils/log.js";
import * as Opts from "./internal/request-options.js";
import * as Errors from "./core/error.js";
import * as Pagination from "./core/pagination.js";
import { type CursorLimitPaginationParams, CursorLimitPaginationResponse, type CursorPaginationAfterParams, CursorPaginationAfterResponse, type CursorPaginationParams, CursorPaginationResponse, SinglePageResponse, type V4PagePaginationArrayParams, V4PagePaginationArrayResponse, type V4PagePaginationParams, V4PagePaginationResponse } from "./core/pagination.js";
import * as Uploads from "./core/uploads.js";
import * as API from "./resources/index.js";
import { APIPromise } from "./core/api-promise.js";
import { AbuseReports } from "./resources/abuse-reports/abuse-reports.js";
import { Accounts } from "./resources/accounts/accounts.js";
import { ACM } from "./resources/acm/acm.js";
import { Addressing } from "./resources/addressing/addressing.js";
import { AIAudit } from "./resources/ai-audit/ai-audit.js";
import { AIGateway } from "./resources/ai-gateway/ai-gateway.js";
import { AISecurity } from "./resources/ai-security/ai-security.js";
import { AI } from "./resources/ai/ai.js";
import { AISearch } from "./resources/aisearch/aisearch.js";
import { Alerting } from "./resources/alerting/alerting.js";
import { AnalyticsQuery, AnalyticsQuerySummaryParams, AnalyticsQuerySummaryResponse, AnalyticsQueryTimeseriesParams, AnalyticsQueryTimeseriesResponse, AnalyticsQueryTopNParams, AnalyticsQueryTopNResponse, AnalyticsQueryTopNResponsesSinglePage } from "./resources/analytics-query/analytics-query.js";
import { APIGateway } from "./resources/api-gateway/api-gateway.js";
import { Argo } from "./resources/argo/argo.js";
import { AuditLogs } from "./resources/audit-logs/audit-logs.js";
import { Billing } from "./resources/billing/billing.js";
import { BotManagement } from "./resources/bot-management/bot-management.js";
import { BotnetFeed } from "./resources/botnet-feed/botnet-feed.js";
import { BrandProtection } from "./resources/brand-protection/brand-protection.js";
import { BrowserRendering } from "./resources/browser-rendering/browser-rendering.js";
import { Cache } from "./resources/cache/cache.js";
import { Calls } from "./resources/calls/calls.js";
import { CertificateAuthorities } from "./resources/certificate-authorities/certificate-authorities.js";
import { ClientCertificates } from "./resources/client-certificates/client-certificates.js";
import { CloudConnector } from "./resources/cloud-connector/cloud-connector.js";
import { CloudforceOne } from "./resources/cloudforce-one/cloudforce-one.js";
import { Connectivity } from "./resources/connectivity/connectivity.js";
import { ContentScanning } from "./resources/content-scanning/content-scanning.js";
import { CsamScanner } from "./resources/csam-scanner/csam-scanner.js";
import { CustomCertificates } from "./resources/custom-certificates/custom-certificates.js";
import { CustomCsrs } from "./resources/custom-csrs/custom-csrs.js";
import { CustomHostnames } from "./resources/custom-hostnames/custom-hostnames.js";
import { CustomNameservers } from "./resources/custom-nameservers/custom-nameservers.js";
import { CustomPages } from "./resources/custom-pages/custom-pages.js";
import { D1Resource } from "./resources/d1/d1.js";
import { DCVDelegation } from "./resources/dcv-delegation/dcv-delegation.js";
import { DDoSProtection } from "./resources/ddos-protection/ddos-protection.js";
import { Diagnostics } from "./resources/diagnostics/diagnostics.js";

export * from "./core/error.js";
//# sourceMappingURL=error.d.ts.map
```

## Pair 4

### Sample A

```ts
export declare namespace Client {
    type Options = BaseClientOptions;
    interface RequestOptions extends BaseRequestOptions {
    }
}
export declare class Client {
    protected readonly _options: NormalizedClientOptionsWithAuth<Client.Options>;
    protected _oAuth: OAuthClient | undefined;
    protected _v1Transactions: V1TransactionsClient | undefined;
    protected _applePay: ApplePayClient | undefined;
    protected _bankAccounts: BankAccountsClient | undefined;
    protected _bookings: BookingsClient | undefined;
    protected _cards: CardsClient | undefined;
    protected _catalog: CatalogClient | undefined;
    protected _channels: ChannelsClient | undefined;
    protected _customers: CustomersClient | undefined;
    protected _devices: DevicesClient | undefined;
    protected _disputes: DisputesClient | undefined;
    protected _employees: EmployeesClient | undefined;
    protected _events: EventsClient | undefined;
    protected _giftCards: GiftCardsClient | undefined;
    protected _inventory: InventoryClient | undefined;
    protected _invoices: InvoicesClient | undefined;
    protected _labor: LaborClient | undefined;
    protected _locations: LocationsClient | undefined;
    protected _loyalty: LoyaltyClient | undefined;
    protected _merchants: MerchantsClient | undefined;
    protected _checkout: CheckoutClient | undefined;
    protected _orders: OrdersClient | undefined;
    protected _payments: PaymentsClient | undefined;
    protected _payouts: PayoutsClient | undefined;
    protected _refunds: RefundsClient | undefined;
    protected _sites: SitesClient | undefined;
    protected _snippets: SnippetsClient | undefined;
    protected _subscriptions: SubscriptionsClient | undefined;
    protected _teamMembers: TeamMembersClient | undefined;
    protected _team: TeamClient | undefined;
    protected _terminal: TerminalClient | undefined;
    protected _transferOrders: TransferOrdersClient | undefined;
    protected _vendors: VendorsClient | undefined;
    protected _reporting: ReportingClient | undefined;
    protected _cashDrawers: CashDrawersClient | undefined;
    protected _webhooks: WebhooksClient | undefined;
    constructor(options?: Client.Options);
    get oAuth(): OAuthClient;

export declare namespace CustomersClient {
    type Options = BaseClientOptions;
    interface RequestOptions extends BaseRequestOptions {
    }
}
export declare class CustomersClient {
    protected readonly _options: NormalizedClientOptionsWithAuth<CustomersClient.Options>;
    protected _customAttributeDefinitions: CustomAttributeDefinitionsClient | undefined;
    protected _groups: GroupsClient | undefined;
    protected _segments: SegmentsClient | undefined;
    protected _cards: CardsClient | undefined;
    protected _customAttributes: CustomAttributesClient | undefined;
    constructor(options?: CustomersClient.Options);
    get customAttributeDefinitions(): CustomAttributeDefinitionsClient;
    get groups(): GroupsClient;
    get segments(): SegmentsClient;
    get cards(): CardsClient;
    get customAttributes(): CustomAttributesClient;
    /**
     * Lists customer profiles associated with a Vendor account.
     *
     * Under normal operating conditions, newly created or updated customer profiles become available
     * for the listing operation in well under 30 seconds. Occasionally, propagation of the new or updated
     * profiles can take closer to one minute or longer, especially during network incidents and outages.
     *
     * @param {Vendor.ListCustomersRequest} request
     * @param {CustomersClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @example
     *     await client.customers.list({
     *         cursor: "cursor",
     *         limit: 1,
     *         sortField: "DEFAULT",
     *         sortOrder: "DESC",
     *         count: true
     *     })
     */
    list(request?: Vendor.ListCustomersRequest, requestOptions?: CustomersClient.RequestOptions): Promise<core.Page<Vendor.Customer, Vendor.ListCustomersResponse>>;
    /**
     * Creates a new customer for a business.
     *
     * You must provide at least one of the following values in your request to this
     * endpoint:
     *
     * - `given_name`
```

### Sample B

```ts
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

export class Client {
  lastRequest?: { method: string; url: string; headers: Record<string, string>; body?: unknown };
  lastResponse?: { status: number; headers: Record<string, string>; requestId?: string };
  customers: {
    "get": (...args: Parameters<Client["RetrieveCustomer"]>) => ReturnType<Client["RetrieveCustomer"]>;
    "list": (...args: Parameters<Client["ListCustomers"]>) => ReturnType<Client["ListCustomers"]>;
    "CreateCustomer": (...args: Parameters<Client["CreateCustomer"]>) => ReturnType<Client["CreateCustomer"]>;
    "BulkCreateCustomers": (...args: Parameters<Client["BulkCreateCustomers"]>) => ReturnType<Client["BulkCreateCustomers"]>;
    listAll: (query?: { cursor?: string; limit?: number; sort_field?: "DEFAULT" | "CREATED_AT"; sort_order?: "DESC" | "ASC"; count?: boolean }) => AsyncGenerator<unknown>;
  };
  customersegments: {
    "get": (...args: Parameters<Client["RetrieveCustomerSegment"]>) => ReturnType<Client["RetrieveCustomerSegment"]>;
    "list": (...args: Parameters<Client["ListCustomerSegments"]>) => ReturnType<Client["ListCustomerSegments"]>;
    listAll: (query?: { cursor?: string; limit?: number }) => AsyncGenerator<unknown>;
  };
  payments: {
    "get": (...args: Parameters<Client["GetPayment"]>) => ReturnType<Client["GetPayment"]>;
    "list": (...args: Parameters<Client["ListPayments"]>) => ReturnType<Client["ListPayments"]>;
    "CreatePayment": (...args: Parameters<Client["CreatePayment"]>) => ReturnType<Client["CreatePayment"]>;
    "CancelPaymentByIdempotencyKey": (...args: Parameters<Client["CancelPaymentByIdempotencyKey"]>) => ReturnType<Client["CancelPaymentByIdempotencyKey"]>;
    listAll: (query?: { begin_time?: string; end_time?: string; sort_order?: string; cursor?: string; location_id?: string; total?: number; last_4?: string; card_brand?: string; limit?: number; is_offline_payment?: boolean; offline_begin_time?: string; offline_end_time?: string; updated_at_begin_time?: string; updated_at_end_time?: string; sort_field?: "CREATED_AT" | "OFFLINE_CREATED_AT" | "UPDATED_AT" }) => AsyncGenerator<unknown>;
  };
  orders: {
    "get": (...args: Parameters<Client["RetrieveOrder"]>) => ReturnType<Client["RetrieveOrder"]>;
    "CreateOrder": (...args: Parameters<Client["CreateOrder"]>) => ReturnType<Client["CreateOrder"]>;
    "BatchRetrieveOrders": (...args: Parameters<Client["BatchRetrieveOrders"]>) => ReturnType<Client["BatchRetrieveOrders"]>;
    "CalculateOrder": (...args: Parameters<Client["CalculateOrder"]>) => ReturnType<Client["CalculateOrder"]>;
  };
  catalog: {
    "get": (...args: Parameters<Client["RetrieveCatalogObject"]>) => ReturnType<Client["RetrieveCatalogObject"]>;
    "list": (...args: Parameters<Client["CatalogInfo"]>) => ReturnType<Client["CatalogInfo"]>;
    listAll: () => AsyncGenerator<unknown>;
  };
  constructor(private readonly options: { baseUrl: string; token?: string; maxRetries?: number; timeout?: number }) {
    const RetrieveCustomerFn = Client.prototype.RetrieveCustomer.bind(this);
    const ListCustomersFn = Client.prototype.ListCustomers.bind(this);
    const CreateCustomerFn = Client.prototype.CreateCustomer.bind(this);
    const BulkCreateCustomersFn = Client.prototype.BulkCreateCustomers.bind(this);
    const listAllListCustomersFn = Client.prototype.listAllListCustomers.bind(this);
    this.customers = {
    "get": (...args: Parameters<Client["RetrieveCustomer"]>) => RetrieveCustomerFn(...args),
    "list": (...args: Parameters<Client["ListCustomers"]>) => ListCustomersFn(...args),
    "CreateCustomer": (...args: Parameters<Client["CreateCustomer"]>) => CreateCustomerFn(...args),
    "BulkCreateCustomers": (...args: Parameters<Client["BulkCreateCustomers"]>) => BulkCreateCustomersFn(...args),
    "listAll": (query?: { cursor?: string; limit?: number; sort_field?: "DEFAULT" | "CREATED_AT"; sort_order?: "DESC" | "ASC"; count?: boolean }) => listAllListCustomersFn(query),
    };
    const RetrieveCustomerSegmentFn = Client.prototype.RetrieveCustomerSegment.bind(this);
    const ListCustomerSegmentsFn = Client.prototype.ListCustomerSegments.bind(this);
    const listAllListCustomerSegmentsFn = Client.prototype.listAllListCustomerSegments.bind(this);
    this.customersegments = {
```

## Pair 5

### Sample A

```ts
declare class Client {
    static TERMINAL_API_ENDPOINT_TEST: string;
    static TERMINAL_API_ENDPOINT_LIVE: string;
    static MARKETPAY_ENDPOINT_TEST: string;
    static MARKETPAY_ENDPOINT_LIVE: string;
    static MARKETPAY_ACCOUNT_API_VERSION: string;
    static MARKETPAY_FUND_API_VERSION: string;
    static MARKETPAY_HOP_API_VERSION: string;
    static MARKETPAY_NOTIFICATION_API_VERSION: string;
    static MARKETPAY_NOTIFICATION_CONFIGURATION_API_VERSION: string;
    private _httpClient;
    config: Config;
    /**
     * Constructs a new Client instance.
     * @param options - Configuration object
     */
    constructor(options: Config, httpClient?: ClientInterface);
    /**
     * Gets the HTTP client instance, creating a default one if not set.
     */
    get httpClient(): ClientInterface;
    /**
     * Sets a custom HTTP client.
     * @param httpClient - The HTTP client to use.
     */
    set httpClient(httpClient: ClientInterface);
    /**
     * Sets the application name in the config.
     * @param applicationName - The application name.
     */
    setApplicationName(applicationName: string): void;
    /**
     * Sets the connection timeout in milliseconds.
     * @param connectionTimeoutMillis - Timeout in milliseconds.
     */
    setTimeouts(connectionTimeoutMillis: number): void;
}
export default Client;
```

### Sample B

```ts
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
```

