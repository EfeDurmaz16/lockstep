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
     */
    accept: (quote: string, body: AcceptAcceptBody, opts?: RequestOptions) => Promise<quote>;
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
     * @example
     * await client.accounts.get()
     */
    get: (query?: Api20100401accountGetParams, opts?: RequestOptions) => Promise<{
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
     * @example
     * await client.accounts.accounts({ ... })
     */
    accounts: (body: Api20100401accountAccountsBody, opts?: RequestOptions) => Promise<api_v2010_account>;
    /**
     * Modify the properties of a given Account
     * @param Sid Path parameter.
     * @param body Request body.
     */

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

