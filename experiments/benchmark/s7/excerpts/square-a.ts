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
