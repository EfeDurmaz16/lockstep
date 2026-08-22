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
export declare function playAudio(input: NodeJS.ReadableStream | Response | File): Promise<void>;
type RecordAudioOptions = {
    /** Stops recording when aborted and resolves with the audio captured so far. */
    signal?: AbortSignal;
    /** Zero-based audio-input device number passed to FFmpeg; defaults to `0`. */
    device?: number;
    /** Positive recording duration in milliseconds; nonpositive values disable the timeout. */
    timeout?: number;
};
/**
 * Records microphone audio into a mono, 24 kHz WAV `File` named `audio.wav`.
 *
 * This helper is supported only in Node.js-compatible runtimes and requires
 * the `ffmpeg` executable from FFmpeg to be available on `PATH`. Recording
 * continues until the FFmpeg process exits, the supplied signal is aborted, or
 * a positive timeout elapses. Aborting or timing out finalizes and returns the
 * audio captured so far instead of rejecting.
 *
 * @param options Audio-input device, optional abort signal, and recording timeout.
 * @returns The captured WAV file with MIME type `audio/wav`.
 * @throws {Error} If recording is unsupported, `ffmpeg` cannot start, or the
 * recording process exits unsuccessfully before an intentional stop.
 */
export declare function recordAudio(options?: RecordAudioOptions): Promise<File>;
export {};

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
audio: {
  input?: {
  transcription?: {
  model: string;
} | unknown;
  noise_reduction?: {
  type: "near_field" | "far_field";
} | unknown;
};
  output?: {
  language?: string;
};
};

    this.audio = {
    voiceConsents: (consent_id, body, opts) => voiceConsentsFn(consent_id, body, opts),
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
account: {
  id?: string;
  name?: string;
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
export * from "./accounts/index.js";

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
files: {
    /**
     * List Files
     * @param query Query parameters.
     * @example
     * await client.files.list()
     */
    list: (query?: FilesListParams, headers?: { "Vendor-version"?: string | number | boolean; "x-api-key"?: string | number | boolean }, opts?: RequestOptions) => Promise<FileListResponse>;
    /**
     * Upload File
     * @param body Request body.
     * @example
     * await client.files.create({ ... })
     */
    create: (body: FilesCreateBody, headers?: { "Vendor-version"?: string | number | boolean }, opts?: RequestOptions) => Promise<FileMetadataSchema>;
    /**
     * Get File Metadata
     * @param file_id Path parameter.
     */
    get_file_metadata_v1_files_file_id_get: (file_id: string, headers?: { "Vendor-version"?: string | number | boolean; "x-api-key"?: string | number | boolean }, opts?: RequestOptions) => Promise<FileMetadataSchema>;
    /**
     * Delete File
     * @param file_id Path parameter.
     */
    delete_file_v1_files_file_id_delete: (file_id: string, headers?: { "Vendor-version"?: string | number | boolean; "x-api-key"?: string | number | boolean }, opts?: RequestOptions) => Promise<FileDeleteResponse>;
    /**
     * Get File Metadata
     * @param file_id Path parameter.
     */
    beta_get_file_metadata_v1_files_file_id_get: (file_id: string, headers?: { "Vendor-beta"?: string | number | boolean; "Vendor-version"?: string | number | boolean; "x-api-key"?: string | number | boolean }, opts?: RequestOptions) => Promise<BetaFileMetadataSchema>;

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
export declare class Files extends APIResource {
    /**
     * List Files
     *
     * @example
     * ```ts
     * // Automatically fetches more pages as needed.
     * for await (const betaFileMetadata of client.beta.files.list()) {
     *   // ...
     * }
     * ```
     */
    list(params?: FileListParams | null | undefined, options?: RequestOptions): PagePromise<BetaFileMetadataPage, BetaFileMetadata>;
    /**
     * Delete File
     *
     * @example
     * ```ts
     * const betaDeletedFile = await client.beta.files.delete(
     *   'file_id',
     * );
     * ```
     */
    delete(fileID: string, params?: FileDeleteParams | null | undefined, options?: RequestOptions): APIPromise<BetaDeletedFile>;
    /**
     * Download File
     *
     * @example
     * ```ts
     * const response = await client.beta.files.download(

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

## Pair 6

### Sample A

```ts
audioIsolation: {
    /**
     * Audio Isolation
     * @param body Request body.
     * @example
     * await client.audioIsolation.create({ ... })
     */
    create: (body: Body_Audio_Isolation_v1_audio_isolation_post, headers?: { "xi-api-key"?: string | number | boolean }, opts?: RequestOptions) => Promise<unknown>;
  };

    this.audioIsolation = {
    create: (body, headers, opts) => createFn(body, headers, opts),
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
export declare namespace AudioIsolationClient {
    type Options = BaseClientOptions;
    interface RequestOptions extends BaseRequestOptions {
    }
}
export declare class AudioIsolationClient {
    protected readonly _options: NormalizedClientOptions<AudioIsolationClient.Options>;
    constructor(options?: AudioIsolationClient.Options);
    /**
     * Removes background noise from audio.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     */
    convert(request: Vendor.BodyAudioIsolationV1AudioIsolationPost, requestOptions?: AudioIsolationClient.RequestOptions): core.HttpResponsePromise<ReadableStream<Uint8Array>>;
    private __convert;
    /**
     * Returns a list of all your audio isolation generations.
     *
     * @param {Vendor.AudioIsolationListRequest} request
     * @param {AudioIsolationClient.RequestOptions} requestOptions - Request-specific configuration.
     *
     * @throws {@link Vendor.UnprocessableEntityError}
     * @throws {@link errors.VendorError}
     * @throws {@link errors.VendorTimeoutError}
     *
     * @example
     *     await client.audioIsolation.list({
     *         pageSize: 1,

export declare class BadRequestError extends errors.VendorError {
    constructor(body?: unknown, rawResponse?: core.RawResponse);
}
```

## Pair 7

### Sample A

```ts
export interface Account {
    /**
     * Unique identifier for the object.
     */
    id: string;
    /**
     * String representing the object's type. Objects of the same type share the same value.
     */
    object: 'account';
    /**
     * Business information about the account.
     */
    business_profile?: Account.BusinessProfile | null;
    /**
     * The business type.
     */
    business_type?: Account.BusinessType | null;
    capabilities?: Account.Capabilities;
    /**
     * Whether the account can process charges.
     */
    charges_enabled: boolean;
    company?: Account.Company;
    controller?: Account.Controller;
    /**
     * The account's country.
     */
    country?: string;
    /**
     * Time at which the account was connected. Measured in seconds since the Unix epoch.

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
account: {
    /**
     * Retrieve account
     * @param query Query parameters.
     * @example
     * await client.account.list()
     */
    list: (body?: Record<string, unknown>, query?: AccountListParams, opts?: RequestOptions) => Promise<account>;
    /**
     * Retrieve account (all pages)
     * @param query Query parameters.
     * @example
     * for await (const row of client.account.paginate()) {}
     */
    paginate: (query?: AccountListParams) => AsyncGenerator<unknown>;
    /**
    * @deprecated Use paginate. Kept for one version.
     * Retrieve account (all pages)
     * @param query Query parameters.
     * @example
     * for await (const row of client.account.listAll()) {}
     */
    listAll: (query?: AccountListParams) => AsyncGenerator<unknown>;
  };

    this.account = {
    list: (body, query, opts) => listFn(body, query, opts),
    paginate: (query?: AccountListParams) => paginateGetAccountFn(query),
    listAll: (query?: AccountListParams) => listAllGetAccountFn(query),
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

