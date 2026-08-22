export declare abstract class Methods {
    readonly admin: {
        apps: {
approved: {
                /**
                 * @description List approved apps for an org or workspace.
                 * @see {@link https://api.example.com `admin.apps.approved.list` API reference}.
                 */
                list: MethodWithRequiredArgument<AdminAppsApprovedListArguments, AdminAppsApprovedListResponse>;
            };
            /**
             * @description Clear an app resolution.
             * @see {@link https://api.example.com
        };
    };
}

    abstract readonly code: ErrorCode;
    constructor(message: string, options?: ErrorOptions);
}
export declare class WebAPIPlatformError extends VendorError {
    readonly code = ErrorCode.PlatformError;
    readonly data: WebAPICallResult & {
        error: string;
    };
    constructor(result: WebAPICallResult & {
        error: string;
    });
}
export declare class WebAPIRequestError extends VendorError {
    readonly code = ErrorCode.RequestError;
    readonly original: Error;
    constructor(original: Error);
}
export declare class WebAPIHTTPError extends VendorError {
    readonly code = ErrorCode.HTTPError;
    readonly statusCode: number;
    readonly statusMessage: string;
    readonly headers: Record<string, string>;
    readonly body?: any;
    constructor(statusCode: number, statusMessage: string, headers: Record<string, string>, body?: any);
}
export declare class WebAPIRateLimitedError extends VendorError {
    readonly code = ErrorCode.RateLimitedError;
    readonly retryAfter: number;
    constructor(retryAfter: number);
}
