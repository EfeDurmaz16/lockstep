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
        baseName: string;
        type: string;
        format: string;
    }>;
    static getAttributeTypeMap(): {
        name: string;
        baseName: string;
        type: string;
        format: string;
    }[];
