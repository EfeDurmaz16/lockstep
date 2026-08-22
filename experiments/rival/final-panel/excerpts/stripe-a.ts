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
