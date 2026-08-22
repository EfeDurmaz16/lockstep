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
     * @example
     * await client.organizationAdminApiKeys.list()
     */
    list: (query?: AdminApiKeysListParams, opts?: RequestOptions) => Promise<ApiKeyList>;
    /**
     * Create an organization admin API key
     * @param body Request body.
     * @example
     * await client.organizationAdminApiKeys.create({ ... })
     */
    create: (body: AdminApiKeysCreateBody, opts?: RequestOptions) => Promise<AdminApiKeyCreateResponse>;
    /**
     * Retrieve a single organization API key
     * @param key_id Path parameter.
     */
    get: (key_id: string, opts?: RequestOptions) => Promise<AdminApiKey>;
    /**
     * Delete an organization admin API key
     * @param key_id Path parameter.
     */
    delete: (key_id: string, opts?: RequestOptions) => Promise<{
  id: string;
  object: "organization.admin_api_key.deleted";
  deleted: boolean;
}>;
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

## Pair 2

### Sample A

```ts
accountsAccessAppsPolicies: {
    /**
     * List Access application policies
     * @param app_id Path parameter.
     * @param account_id Path parameter.
     * @param query Query parameters.
     */
    list: (app_id: string, account_id: string, query?: AccessApplicationScopedPoliciesListParams, opts?: RequestOptions) => Promise<access_response_collection_8>;
    /**
     * Get an Access application policy
     * @param app_id Path parameter.
     * @param policy_id Path parameter.
     * @param account_id Path parameter.
     */
    get: (app_id: string, policy_id: string, account_id: string, opts?: RequestOptions) => Promise<access_single_response_9>;
    /**
     * Update an Access application policy
     * @param app_id Path parameter.
     * @param policy_id Path parameter.
     * @param account_id Path parameter.
     * @param body Request body.
     */
    update: (app_id: string, policy_id: string, account_id: string, body: access_app_policy_request | access_base_policy_req, opts?: RequestOptions) => Promise<access_single_response_9>;
    /**
     * Delete an Access application policy
     * @param app_id Path parameter.
     * @param policy_id Path parameter.
     * @param account_id Path parameter.
     */
    delete: (app_id: string, policy_id: string, account_id: string, opts?: RequestOptions) => Promise<unknown>;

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

## Pair 3

### Sample A

```ts
environmentsWork: {
    /**
     * Acknowledge Work
     * @param environment_id Path parameter.
     * @param work_id Path parameter.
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
     * @example
     * await client.benefitGrants.list()
     */
    list: (query?: BenefitGrantsListParams, opts?: RequestOptions) => Promise<ListResource_BenefitGrant>;
    /**
     * List Benefit Grants (all pages)
     * @param query Query parameters.
     * @example
     * for await (const row of client.benefitGrants.paginate()) {}
     */
    paginate: (query?: BenefitGrantsListParams) => AsyncGenerator<BenefitGrant>;
    /**
    * @deprecated Use paginate. Kept for one version.
     * List Benefit Grants (all pages)
     * @param query Query parameters.
     * @example
     * for await (const row of client.benefitGrants.listAll()) {}
     */
    listAll: (query?: BenefitGrantsListParams) => AsyncGenerator<BenefitGrant>;
  };

    this.benefitGrants = {
    list: (query, opts) => listFn(query, opts),
    paginate: (query?: BenefitGrantsListParams) => paginateBenefit_grants_listFn(query),
    listAll: (query?: BenefitGrantsListParams) => listAllBenefit_grants_listFn(query),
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

## Pair 5

### Sample A

```ts
accessGroups: {
    /**
     * Reads an access group
     * @param idOrName Path parameter.
     * @param query Query parameters.
     */
    get: (idOrName: string, query?: AccessGroupsGetParams, opts?: RequestOptions) => Promise<{
  teamPermissions?: Array<"AiGatewayApiKeyOwnedBySelf" | "AiGatewayBudgetManager" | "AiGatewayCredits" | "AiGatewaySettings" | "ConnectorManager" | "CreateProject" | "EnvVariableManager" | "EnvironmentManager" | "FullProductionDeployment" | "IntegrationManager" | "OrgAdmin" | "OrgViewer" | "UsageViewer" | "V0Builder" | "V0Chatter" | "V0Viewer" | "WorkflowDecryptor">;
  entitlements?: Array<"v0">;
  isDsyncManaged: boolean;
  name: string;
  createdAt: string;
  teamId: string;
  updatedAt: string;
  accessGroupId: string;
  membersCount: number;
  projectsCount: number;
  teamRoles?: Array<string>;
}>;
    /**
     * Update an access group
     * @param idOrName Path parameter.
     * @param body Request body.
     * @param query Query parameters.
     */
    accessGroups: (idOrName: string, body: AccessGroupsAccessGroupsBody, query?: AccessGroupsAccessGroupsParams, opts?: RequestOptions) => Promise<{
  entitlements: Array<"v0">;
  name: string;
  createdAt: string;
  teamId: string;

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
export declare class AccessGroups extends ClientSDK {
    /**
     * Reads an access group
     *
     * @remarks
     * Allows to read an access group
     */
    readAccessGroup(request: ReadAccessGroupRequest, options?: RequestOptions): Promise<ReadAccessGroupResponseBody>;
    /**
     * Update an access group
     *
     * @remarks
     * Allows to update an access group metadata
     */
    updateAccessGroup(request: UpdateAccessGroupRequest, options?: RequestOptions): Promise<UpdateAccessGroupResponseBody>;
    /**
     * Deletes an access group
     *
     * @remarks
     * Allows to delete an access group
     */
    deleteAccessGroup(request: DeleteAccessGroupRequest, options?: RequestOptions): Promise<void>;
    /**
     * List members of an access group
     *
     * @remarks
     * List members of an access group
     */
    listAccessGroupMembers(request: ListAccessGroupMembersRequest, options?: RequestOptions): Promise<ListAccessGroupMembersResponseBody>;
    /**

export declare class HTTPClientError extends Error {
    /** The underlying cause of the error. */
    readonly cause: unknown;
    name: string;
    constructor(message: string, opts?: {
        cause?: unknown;
    });
}
export declare class UnexpectedClientError extends HTTPClientError {
    name: string;
}
/**
 * An error that is raised when any inputs used to create a request are invalid.
 */
export declare class InvalidRequestError extends HTTPClientError {
    name: string;
}
/**
 * An error that is raised when a HTTP request was aborted by the client error.
 */
export declare class RequestAbortedError extends HTTPClientError {
    readonly name = "RequestAbortedError";
}
/**
 * An error that is raised when a HTTP request timed out due to an AbortSignal
 * signal timeout.
 */
```

