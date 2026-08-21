You are scoring anonymized TypeScript API-client excerpts.
Do not guess the vendor or the generator. Do not mention product names.
You will not be told which sample is handwritten.
For each pair score Sample A and Sample B on readability (1-10) and ergonomics (1-10).
Say which sample you would ship: a, b, both, or neither. One short sentence why, in your own words.
Say which sample you believe is hand written: a, b, or unsure. One short sentence why.
Reply with JSON only: {"scores":[{"pair":1,"readabilityA":n,"readabilityB":n,"ergonomicsA":n,"ergonomicsB":n,"ship":"a|b|both|neither","handwritten":"a|b|unsure","note":"...","handwrittenWhy":"..."}]}

## Pair 1

### Sample A

```ts
export declare class AccountLinkResource extends VendorResource {
    /**
     * Creates an AccountLink object that includes a single-use Vendor URL that the platform can redirect their user to in order to take them through the Connect Onboarding flow.
     */
    create(params: AccountLinkCreateParams, options?: RequestOptions): Promise<Response<AccountLink>>;
}
export interface AccountLink {
    /**
     * String representing the object's type. Objects of the same type share the same value.
     */
    object: 'account_link';
    /**
     * Time at which the object was created. Measured in seconds since the Unix epoch.
     */
    created: number;
    /**
     * The timestamp at which this account link will expire.
     */
    expires_at: number;
    /**
     * The URL for the account link.
     */
    url: string;
}
export interface AccountLinkCreateParams {
    /**
     * The identifier of the account to create an account link for.
     */
    account: string;
    /**

export declare const generateV1Error: (rawVendorError: VendorRawError) => VendorError;
export declare const generateOAuthError: (rawVendorError: VendorRawError) => VendorError;
export declare const generateV2Error: (rawVendorError: VendorRawError) => VendorError;
export declare class VendorError extends Error {
    readonly message: string;
    readonly userMessage?: string;
    readonly type: string;
    readonly raw: unknown;
    readonly rawType?: RawErrorType;
    readonly headers?: {
        [header: string]: string;
    };
    readonly requestId?: string;
    readonly detail?: string | Error | HttpClientResponseError;
    readonly statusCode?: number;
    /**
     * For card errors resulting from a card issuer decline, a short string indicating [how to proceed with an error](https://api.example.com if they provide one.
     */
    readonly advice_code?: string;
    /**
     * For card errors, the ID of the failed charge.
     */
    readonly charge?: string;
    /**
     * For some errors that could be handled programmatically, a short string indicating the [error code](https://api.example.com reported.
     */
```

### Sample B

```ts
quotes: {
    /**
     * Accept a quote
     * @param quote Path parameter.
     * @param body Request body.
     * operationId: PostQuotesQuoteAccept
     * @example
     * await client.quotes.accept("accept_1", {"expand":["expand_1"]})
     */
    accept: (quote: string, body: {
  expand?: Array<string>;
}, opts?: RequestOptions) => Promise<quote>;
  };

    this.quotes = {
    accept: (quote, body, opts) => acceptFn(quote, body, opts),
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
```

## Pair 2

### Sample A

```ts
export declare class AdminAPIKeys extends APIResource {
    /**
     * Create an organization admin API key
     *
     * @example
     * ```ts
     * const adminAPIKey =
     *   await client.admin.organization.adminAPIKeys.create({
     *     name: 'New Admin Key',
     *   });
     * ```
     */
    create(body: AdminAPIKeyCreateParams, options?: RequestOptions): APIPromise<AdminAPIKeyCreateResponse>;
    /**
     * Retrieve a single organization API key
     *
     * @example
     * ```ts
     * const adminAPIKey =
     *   await client.admin.organization.adminAPIKeys.retrieve(
     *     'key_id',
     *   );
     * ```
     */
    retrieve(keyID: string, options?: RequestOptions): APIPromise<AdminAPIKey>;
    /**
     * List organization API keys
     *
     * @example
     * ```ts

export declare class VendorError extends Error {
}
export declare class APIError<TStatus extends number | undefined = number | undefined, THeaders extends Headers | undefined = Headers | undefined, TError extends Object | undefined = Object | undefined> extends VendorError {
    /** HTTP status for the response that caused the error */
    readonly status: TStatus;
    /** HTTP headers for the response that caused the error */
    readonly headers: THeaders;
    /** JSON body of the response that caused the error */
    readonly error: TError;
    readonly code: string | null | undefined;
    readonly param: string | null | undefined;
    readonly type: string | undefined;
    readonly requestID: string | null | undefined;
    constructor(status: TStatus, error: TError, message: string | undefined, headers: THeaders);
    private static makeMessage;
    static generate(status: number | undefined, errorResponse: Object | undefined, message: string | undefined, headers: Headers | undefined): APIError;
}
export declare class APIUserAbortError extends APIError<undefined, undefined, undefined> {
    constructor({ message }?: {
        message?: string;
    });
}
export declare class APIConnectionError extends APIError<undefined, undefined, undefined> {
    constructor({ message, cause }: {
        message?: string | undefined;
        cause?: Error | undefined;
    });
}
export declare class APIConnectionTimeoutError extends APIConnectionError {
    constructor({ message }?: {
```

### Sample B

```ts
organizationAdminApiKeys: {
    /**
     * List organization API keys
     * @param query Query parameters.
     * operationId: admin-api-keys-list
     * @example
     * await client.organizationAdminApiKeys.list()
     */
    list: (query?: { after?: string | null; order?: "asc" | "desc"; limit?: number }, opts?: RequestOptions) => Promise<ApiKeyList>;
    /**
     * Create an organization admin API key
     * @param body Request body.
     * operationId: admin-api-keys-create
     * @example
     * await client.organizationAdminApiKeys.create({"name":"name_1","expires_in_seconds":1})
     */
    create: (body: {
  name: string;
  expires_in_seconds?: number;
}, opts?: RequestOptions) => Promise<AdminApiKeyCreateResponse>;
    /**
     * Retrieve a single organization API key
     * @param key_id Path parameter.
     * operationId: admin-api-keys-get
     * @example
     * await client.organizationAdminApiKeys.get("admin-api-key_1")
     */
    get: (key_id: string, opts?: RequestOptions) => Promise<AdminApiKey>;
    /**
     * Delete an organization admin API key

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
```

## Pair 3

### Sample A

```ts
environmentsWork: {
    /**
     * Acknowledge Work
     * @param environment_id Path parameter.
     * @param work_id Path parameter.
     * operationId: beta_acknowledge_work_v1_environments__environment_id__work__work_id__ack_post
     * @example
     * await client.environmentsWork.ackBetaTrue("ack-beta-true_1", "ack-beta-true_1")
     */
    ackBetaTrue: (environment_id: string, work_id: string, headers?: { "Vendor-beta"?: string | number | boolean; "Vendor-version"?: string | number | boolean; "authorization"?: string | number | boolean }, opts?: RequestOptions) => Promise<BetaSelfHostedWork>;
  };

    this.environmentsWork = {
    ackBetaTrue: (environment_id, work_id, headers, opts) => ackBetaTrueFn(environment_id, work_id, headers, opts),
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
```

### Sample B

```ts
export * from "./beta/index.mjs";

export declare class VendorError extends Error {
}
export declare class APIError<TStatus extends number | undefined = number | undefined, THeaders extends Headers | undefined = Headers | undefined, TError extends Object | undefined = Object | undefined> extends VendorError {
    /** HTTP status for the response that caused the error */
    readonly status: TStatus;
    /** HTTP headers for the response that caused the error */
    readonly headers: THeaders;
    /** JSON body of the response that caused the error */
    readonly error: TError;
    readonly requestID: string | null | undefined;
    readonly workspaceID: string | null | undefined;
    /** The `error.type` from the API response body, e.g. `"rate_limit_error"` */
    readonly type: ErrorType | null;
    constructor(status: TStatus, error: TError, message: string | undefined, headers: THeaders, type?: ErrorType | null);
    private static makeMessage;
    static generate(status: number | undefined, errorResponse: Object | undefined, message: string | undefined, headers: Headers | undefined): APIError;
}
export declare class APIUserAbortError extends APIError<undefined, undefined, undefined> {
    constructor({ message }?: {
        message?: string;
    });
}
export declare class APIConnectionError extends APIError<undefined, undefined, undefined> {
    constructor({ message, cause }: {
        message?: string | undefined;
        cause?: Error | undefined;
    });
}
export declare class APIConnectionTimeoutError extends APIConnectionError {
    constructor({ message }?: {
```

## Pair 4

### Sample A

```ts
export type AccountStatus = "active" | "suspended" | "closed";
export type AccountType = "Trial" | "Full";
/**
 * Options to pass to update a AccountInstance
 */
export interface AccountContextUpdateOptions {
    /** Update the human-readable description of this Account */
    friendlyName?: string;
    /**  */
    status?: AccountStatus;
}
/**
 * Options to pass to create a AccountInstance
 */
export interface AccountListInstanceCreateOptions {
    /** A human readable description of the account to create, defaults to `SubAccount Created at {YYYY-MM-DD HH:MM meridian}` */
    friendlyName?: string;
}
/**
 * Options to pass to each
 */
export interface AccountListInstanceEachOptions {
    /** Only return the Account resources with friendly names that exactly match this name. */
    friendlyName?: string;
    /** Only return Account resources with the given status. Can be `closed`, `suspended` or `active`. */
    status?: AccountStatus;
    /** How many resources to return in each list page. The default is 50, and the maximum is 1000. */
```

### Sample B

```ts
accounts: {
    /**
     * Retrieves a collection of Accounts belonging to the account used to make the request
     * @param query Query parameters.
     * operationId: ListAccount
     * @example
     * await client.accounts.get()
     */
    get: (query?: { FriendlyName?: string; Status?: "active" | "suspended" | "closed"; PageSize?: number; Page?: number; PageToken?: string }, opts?: RequestOptions) => Promise<{
  end?: number;
  first_page_uri?: string;
  next_page_uri?: string | null;
  page?: number;
  page_size?: number;
  previous_page_uri?: string | null;
  start?: number;
  uri?: string;
  accounts?: Array<api_v2010_account>;
}>;
    /**
     * Create a new Vendor Subaccount from the account making the request
     * @param body Request body.
     * operationId: CreateAccount
     * @example
     * await client.accounts.accounts({"FriendlyName":"FriendlyName_1"})
     */
    accounts: (body: {
  FriendlyName?: string;
}, opts?: RequestOptions) => Promise<api_v2010_account>;
    /**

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
```

## Pair 5

### Sample A

```ts
export interface AAMVAAnalysis {
    /**
     * The overall outcome of checking the associated hit against the issuing state database.
     * @type {boolean}
     * @memberof AAMVAAnalysis
     */
    is_verified: boolean;
    /**
     * 
     * @type {AAMVAMatchResult}
     * @memberof AAMVAAnalysis
     */
    id_number: AAMVAMatchResult;
    /**
     * 
     * @type {AAMVAMatchResult}
     * @memberof AAMVAAnalysis
     */
    id_issue_date: AAMVAMatchResult;
    /**
     * 
     * @type {AAMVAMatchResult}
     * @memberof AAMVAAnalysis
     */
    id_expiration_date: AAMVAMatchResult;
    /**
     * 
     * @type {AAMVADetailedMatchResult}
     * @memberof AAMVAAnalysis
     */
```

### Sample B

```ts
sandboxTransferTestClockAdvance: {
    /**
     * Advance a test clock
     * @param body Request body.
     * operationId: sandboxTransferTestClockAdvance
     * @example
     * await client.sandboxTransferTestClockAdvance.create({ /* body */ })
     */
    create: (body: SandboxTransferTestClockAdvanceRequest, opts?: RequestOptions) => Promise<SandboxTransferTestClockAdvanceResponse>;
  };

    this.sandboxTransferTestClockAdvance = {
    create: (body, opts) => createFn(body, opts),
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
```

## Pair 6

### Sample A

```ts
accountsAccessAppsPolicies: {
    /**
     * List Access application policies
     * @param app_id Path parameter.
     * @param account_id Path parameter.
     * @param query Query parameters.
     * operationId: access-policies-list-access-app-policies
     * @example
     * await client.accountsAccessAppsPolicies.list("access-application-scoped-policy_1", "access-application-scoped-policy_1")
     */
    list: (app_id: string, account_id: string, query?: { page?: number; per_page?: number }, opts?: RequestOptions) => Promise<access_response_collection_8>;
    /**
     * Get an Access application policy
     * @param app_id Path parameter.
     * @param policy_id Path parameter.
     * @param account_id Path parameter.
     * operationId: access-policies-get-an-access-policy
     * @example
     * await client.accountsAccessAppsPolicies.get("access-application-scoped-policy_1", "access-application-scoped-policy_1", "access-application-scoped-policy_1")
     */
    get: (app_id: string, policy_id: string, account_id: string, opts?: RequestOptions) => Promise<access_single_response_9>;
    /**
     * Update an Access application policy
     * @param app_id Path parameter.
     * @param policy_id Path parameter.
     * @param account_id Path parameter.
     * @param body Request body.
     * operationId: access-policies-update-an-access-policy
     * @example
     * await client.accountsAccessAppsPolicies.update("access-application-scoped-policy_1", "access-application-scoped-policy_1", "access-application-scoped-policy_1", { /* body */ })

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
```

### Sample B

```ts
export declare class Policies extends BasePolicies {
}
export type PoliciesSinglePage = SinglePage<Policy>;
export interface Mechanism {
    email?: Array<Mechanism.Email>;
    pagerduty?: Array<Mechanism.Pagerduty>;
    webhooks?: Array<Mechanism.Webhook>;
}
export declare namespace Mechanism {
    interface Email {
        /**
         * The email address
         */
        id?: string;
    }
    interface Pagerduty {
        /**
         * UUID
         */
        id?: string;
    }
    interface Webhook {
        /**
         * UUID
         */
        id?: string;

export declare class VendorError extends Error {
}
export declare class APIError<TStatus extends number | undefined = number | undefined, THeaders extends Headers | undefined = Headers | undefined, TError extends Object | undefined = Object | undefined> extends VendorError {
    /** HTTP status for the response that caused the error */
    readonly status: TStatus;
    /** HTTP headers for the response that caused the error */
    readonly headers: THeaders;
    /** JSON body of the response that caused the error */
    readonly error: TError;
    readonly errors: Array<Shared.ErrorData>;
    constructor(status: TStatus, error: TError, message: string | undefined, headers: THeaders);
    private static makeMessage;
    static generate(status: number | undefined, errorResponse: Object | undefined, message: string | undefined, headers: Headers | undefined): APIError;
}
export declare class APIUserAbortError extends APIError<undefined, undefined, undefined> {
    constructor({ message }?: {
        message?: string;
    });
}
export declare class APIConnectionError extends APIError<undefined, undefined, undefined> {
    constructor({ message, cause }: {
        message?: string | undefined;
        cause?: Error | undefined;
    });
}
export declare class APIConnectionTimeoutError extends APIConnectionError {
    constructor({ message }?: {
        message?: string;
    });
}
```

## Pair 7

### Sample A

```ts
export declare namespace ApplePayClient {
    type Options = BaseClientOptions;
    interface RequestOptions extends BaseRequestOptions {
    }
}
export declare class ApplePayClient {
    protected readonly _options: NormalizedClientOptionsWithAuth<ApplePayClient.Options>;
    constructor(options?: ApplePayClient.Options);
    /**
     * Activates a domain for use with Apple Pay on the Web and Vendor. A validation
     * is performed on this domain by Apple to ensure that it is properly set up as
     * an Apple Pay enabled domain.
     *
     * This endpoint provides an easy way for platform developers to bulk activate
     * Apple Pay on the Web with Vendor for merchants using their platform.
     *
     * Note: You will need to host a valid domain verification file on your domain to support Apple Pay.  The
     * current version of this file is always available at https://api.example.com
     * and should be hosted at `.well_known/apple-developer-merchantid-domain-association` on your
     * domain.  This file is subject to change; we strongly recommend checking for updates regularly and avoiding
     * long-lived caches that might not keep in sync with the correct file version.
     *
     * To learn more about the Web Payments SDK and how to add Apple Pay, see [Take an Apple Pay Payment](https://api.example.com
     *
     * @param {Vendor.RegisterDomainRequest} request
     * @param {ApplePayClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @example
     *     await client.applePay.registerDomain({
     *         domainName: "example.com"

export interface Error_ {
    /**
     * The high-level category for the error.
     * See [ErrorCategory](#type-errorcategory) for possible values
     */
    category: Vendor.ErrorCategory;
    /**
     * The specific code of the error.
     * See [ErrorCode](#type-errorcode) for possible values
     */
    code: Vendor.ErrorCode;
    /** A human-readable description of the error for debugging purposes. */
    detail?: string;
    /**
     * The name of the field provided in the original request (if any) that
     * the error pertains to.
     */
    field?: string;
}
```

### Sample B

```ts
applePayDomains: {
    /**
     * RegisterDomain
     * @param body Request body.
     * operationId: RegisterDomain
     * @example
     * await client.applePayDomains.create({"domain_name":"domain_name_1"})
     */
    create: (body: RegisterDomainRequest, opts?: RequestOptions) => Promise<RegisterDomainResponse>;
  };

    this.applePayDomains = {
    create: (body, opts) => createFn(body, opts),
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
```

## Pair 8

### Sample A

```ts
export declare class Donation {
    /**
    * The three-character [ISO currency code](https://api.example.com
    */
    "currency": string;
    /**
    * The [type of donation](https://api.example.com  Possible values: * **roundup**: a donation where the original transaction amount is rounded up as a donation. * **fixedAmounts**: a donation where you show fixed donations amounts that the shopper can select from.
    *
    * @deprecated since Vendor Checkout API v72
    * Use `type` instead.
    */
    "donationType"?: string;
    /**
    * The maximum amount a transaction can be rounded up to make a donation. This field is only present when `donationType` is **roundup**.
    */
    "maxRoundupAmount"?: number;
    /**
    * The [type of donation](https://api.example.com  Possible values: * **roundup**: a donation where the original transaction amount is rounded up as a donation. * **fixedAmounts**: a donation where you show fixed donation amounts that the shopper can select from.
    */
    "type": string;
    /**
    * The fixed donation amounts in [minor units](https://api.example.com This field is only present when `donationType` is **fixedAmounts**.
    */
    "values"?: Array<number>;
    static readonly discriminator: string | undefined;
    static readonly mapping: {
        [index: string]: string;
    } | undefined;
    static readonly attributeTypeMap: Array<{
        name: string;

export interface ApiError {
    status?: number;
    errorCode?: string;
    message?: string;
    errorType?: string;
    pspReference?: string;
    detail?: string;
    instance?: string;
    invalidFields?: Array<string>;
    requestId?: string;
    title?: string;
    type?: string;
}
```

### Sample B

```ts
donations: {
    /**
     * Make a donation
     * @param body Request body.
     * operationId: post-donations
     * @example
     * await client.donations.create({ /* body */ })
     */
    create: (body: DonationPaymentRequest, headers?: { "Idempotency-Key"?: string | number | boolean }, opts?: RequestOptions) => Promise<DonationPaymentResponse>;
  };

    this.donations = {
    create: (body, headers, opts) => createFn_2(body, headers, opts),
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
```

## Pair 9

### Sample A

```ts
export type BenefitGrant = {
    /**
     * Creation timestamp of the object.
     */
    createdAt: Date;
    /**
     * Last modification timestamp of the object.
     */
    modifiedAt: Date | null;
    /**
     * The ID of the grant.
     */
    id: string;
    /**
     * The timestamp when the benefit was granted. If `None`, the benefit is not granted.
     */
    grantedAt?: Date | null | undefined;
    /**
     * Whether the benefit is granted.
     */
    isGranted: boolean;
    /**
     * The timestamp when the benefit was revoked. If `None`, the benefit is not revoked.
     */
    revokedAt?: Date | null | undefined;
    /**
     * Whether the benefit is revoked.
     */
    isRevoked: boolean;
    /**

export type AlreadyActiveSubscriptionErrorData = {
    error: "AlreadyActiveSubscriptionError";
    detail: string;
};
export declare class AlreadyActiveSubscriptionError extends VendorError {
    error: "AlreadyActiveSubscriptionError";
    detail: string;
    /** The original data that was passed to this error instance. */
    data$: AlreadyActiveSubscriptionErrorData;
    constructor(err: AlreadyActiveSubscriptionErrorData, httpMeta: {
        response: Response;
        request: Request;
        body: string;
    });
}
export declare const AlreadyActiveSubscriptionError$inboundSchema: z.ZodMiniType<AlreadyActiveSubscriptionError, unknown>;
```

### Sample B

```ts
benefitGrants: {
    /**
     * List Benefit Grants
     * @param query Query parameters.
     * operationId: benefit-grants:list
     * @example
     * await client.benefitGrants.list()
     */
    list: (query?: { organization_id?: string | Array<string> | unknown; customer_id?: string | Array<string> | unknown; external_customer_id?: string | Array<string> | unknown; is_granted?: boolean | unknown; page?: number; limit?: number; sorting?: Array<"created_at" | "-created_at" | "granted_at" | "-granted_at" | "revoked_at" | "-revoked_at"> | unknown }, opts?: RequestOptions) => Promise<ListResource_BenefitGrant>;
    /**
     * List Benefit Grants (all pages)
     * @param query Query parameters.
     * operationId: benefit-grants:list
     * @example
     * for await (const row of client.benefitGrants.listAll()) {}
     */
    listAll: (query?: { organization_id?: string | Array<string> | unknown; customer_id?: string | Array<string> | unknown; external_customer_id?: string | Array<string> | unknown; is_granted?: boolean | unknown; page?: number; limit?: number; sorting?: Array<"created_at" | "-created_at" | "granted_at" | "-granted_at" | "revoked_at" | "-revoked_at"> | unknown }) => AsyncGenerator<BenefitGrant>;
  };

    this.benefitGrants = {
    list: (query, opts) => listFn(query, opts),
    listAll: (query?: { organization_id?: string | Array<string> | unknown; customer_id?: string | Array<string> | unknown; external_customer_id?: string | Array<string> | unknown; is_granted?: boolean | unknown; page?: number; limit?: number; sorting?: Array<"created_at" | "-created_at" | "granted_at" | "-granted_at" | "revoked_at" | "-revoked_at"> | unknown }) => listAllBenefit_grants_listFn(query),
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
```

## Pair 10

### Sample A

```ts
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
```

### Sample B

```ts
export class AccountSettings extends Client {
    constructor(options: any);
    jsonAPINames: string[];
    /**
     * Retrieves the account settings.
     * @returns {Promise<{response: object, result: object}>} A promise that resolves to the account settings.
     * {@link https://api.example.com | See the Vendor API documentation for more details}.
     * @example
     * const settings = await client.accountsettings.show();
     */
    show(): Promise<{
        response: object;
        result: object;
    }>;
    /**
     * Updates the account settings.
     * @param {object} settings - The settings to update.
     * @returns {Promise<{response: object, result: object}>} A promise that resolves to the updated account settings.
     * {@link https://api.example.com | See the Vendor API documentation for more details}.
     * @example
     * const settings = await client.accountsettings.update({ "settings": { "active_features": { "customer_satisfaction": false }}});
     */
    update(settings: object): Promise<{
        response: object;
        result: object;
    }>;
}
import { Client } from "../client";
```

## Pair 11

### Sample A

```ts
apiKeys: {
    /**
     * Retrieve a list of API keys
     * @param query Query parameters.
     * operationId: api-keys/list
     * @example
     * await client.apiKeys.list()
     */
    list: (query?: { limit?: number; after?: string; before?: string }, opts?: RequestOptions) => Promise<ListApiKeysResponse>;
    /**
     * Create a new API key
     * @param body Request body.
     * operationId: api-keys/create
     * @example
     * await client.apiKeys.create({"name":"name_1","permission":"sending_access","domain_id":"domain_id_1"})
     */
    create: (body: CreateApiKeyRequest, opts?: RequestOptions) => Promise<CreateApiKeyResponse>;
    /**
     * Remove an existing API key
     * @param api_key_id Path parameter.
     * operationId: api-keys/remove
     * @example
     * await client.apiKeys.delete("api-key_1")
     */
    delete: (api_key_id: string, opts?: RequestOptions) => Promise<DeleteApiKeyResponse>;
    /**
     * Retrieve a list of API keys (all pages)
     * @param query Query parameters.
     * operationId: api-keys/list
     * @example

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
```

### Sample B

```ts
interface ApiKey {
  created_at: string;
  id: string;
  last_used_at: string | null;
  name: string;
}
//#endregion
//#region src/common/interfaces/attachment.interface.d.ts
interface AttachmentData {
  id: string;
  filename?: string;
  size: number;
  content_type: string;
  content_disposition: 'inline' | 'attachment';
  content_id?: string;
  download_url: string;
  expires_at: string;
}
//#endregion
//#region src/common/interfaces/delete-option.interface.d.ts
```

## Pair 12

### Sample A

```ts
export declare class ActorToken {
    readonly id: string;
    readonly status: ActorTokenStatus;
    readonly userId: string;
    readonly actor: Record<string, unknown> | null;
    readonly token: string | null | undefined;
    readonly url: string | null | undefined;
    readonly createdAt: number;
    readonly updatedAt: number;
    constructor(id: string, status: ActorTokenStatus, userId: string, actor: Record<string, unknown> | null, token: string | null | undefined, url: string | null | undefined, createdAt: number, updatedAt: number);
    static fromJSON(data: ActorTokenJSON): ActorToken;
}

export { VendorAPIResponseError, isVendorAPIResponseError } from '@Vendor/shared/error';
export type TokenCarrier = 'header' | 'cookie';
export declare const TokenVerificationErrorCode: {
    InvalidSecretKey: string;
};
export type TokenVerificationErrorCode = (typeof TokenVerificationErrorCode)[keyof typeof TokenVerificationErrorCode];
export declare const TokenVerificationErrorReason: {
    TokenExpired: string;
    TokenInvalid: string;
    TokenInvalidAlgorithm: string;
    TokenInvalidAuthorizedParties: string;
    TokenInvalidSignature: string;
    TokenNotActiveYet: string;
    TokenIatInTheFuture: string;
    TokenVerificationFailed: string;
    InvalidSecretKey: string;
    LocalJWKMissing: string;
    RemoteJWKFailedToLoad: string;
    RemoteJWKInvalid: string;
    RemoteJWKMissing: string;
    JWKFailedToResolve: string;
    JWKKidMismatch: string;
};
export type TokenVerificationErrorReason = (typeof TokenVerificationErrorReason)[keyof typeof TokenVerificationErrorReason];
export declare const TokenVerificationErrorAction: {
    ContactSupport: string;
    EnsureVendorJWT: string;
    SetVendorJWTKey: string;
    SetVendorSecretKey: string;
    EnsureClockSync: string;
```

### Sample B

```ts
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
```

## Pair 13

### Sample A

```ts
export class VendorApiKeyAuthenticationProvider {
    /**
     * @constructor Creates an instance of ApiKeyAuthenticationProvider
     * @param apiKey The API Key to use for authentication
     */
    constructor(apiKey) {
        this.apiKey = apiKey;
        if (!apiKey) {
            throw new Error("apiKey cannot be null or empty");
        }
    }
    authenticateRequest(request, 
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    additionalAuthenticationContext) {
        request.headers.add("Authorization", `Bearer ${this.apiKey}`);
        request.headers.add("User-Agent", `Vendor-Vendor/${pkg.version}`);
        return Promise.resolve();
    }
}
```

### Sample B

```ts
op_1Clicks: {
    /**
     * List 1-Click Applications
     * @param query Query parameters.
     * operationId: oneClicks_list
     * @example
     * await client.op_1Clicks.list()
     */
    list: (query?: { type?: "droplet" | "kubernetes" }, opts?: RequestOptions) => Promise<unknown>;
    /**
     * List 1-Click Applications (all pages)
     * @param query Query parameters.
     * operationId: oneClicks_list
     * @example
     * for await (const row of client.op_1Clicks.listAll()) {}
     */
    listAll: (query?: { type?: "droplet" | "kubernetes" }) => AsyncGenerator<unknown>;
  };

    this.op_1Clicks = {
    list: (query, opts) => listFn(query, opts),
    listAll: (query?: { type?: "droplet" | "kubernetes" }) => listAllOneClicks_listFn(query),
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
```

