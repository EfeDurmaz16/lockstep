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
    }
}
/**
