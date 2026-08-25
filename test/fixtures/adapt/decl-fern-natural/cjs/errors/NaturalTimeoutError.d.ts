import * as errors from "./index.js";
export declare class NaturalTimeoutError extends errors.NaturalError {
    constructor(message: string, opts?: {
        cause?: unknown;
    });
}
