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
     * The ID of the subscription that granted this benefit.
     */
    subscriptionId: string | null;
    /**
     * The ID of the order that granted this benefit.
     */
    orderId: string | null;
    /**
     * The ID of the customer concerned by this grant.
     */
