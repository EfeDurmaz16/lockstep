export { VendorAPIResponseError, isVendorAPIResponseError } from '@Vendor/shared/error';
export type TokenCarrier = 'header' | 'cookie';
export declare const TokenVerificationErrorCode: {
    InvalidSecretKey: string;
};
export type TokenVerificationErrorCode = (typeof TokenVerificationErrorCode)[keyof typeof TokenVerificationErrorCode];
export declare const TokenVerificationErrorReason: {
    TokenExpired: string;
    TokenInvalid: string;
    TokenInvalidAlgorithm: string;
    TokenInvalidAuthorizedParties: string;
    TokenInvalidSignature: string;
    TokenNotActiveYet: string;
    TokenIatInTheFuture: string;
    TokenVerificationFailed: string;
    InvalidSecretKey: string;
    LocalJWKMissing: string;
    RemoteJWKFailedToLoad: string;
    RemoteJWKInvalid: string;
    RemoteJWKMissing: string;
    JWKFailedToResolve: string;
    JWKKidMismatch: string;
};
export type TokenVerificationErrorReason = (typeof TokenVerificationErrorReason)[keyof typeof TokenVerificationErrorReason];
export declare const TokenVerificationErrorAction: {
    ContactSupport: string;
    EnsureVendorJWT: string;
    SetVendorJWTKey: string;
    SetVendorSecretKey: string;
    EnsureClockSync: string;

export declare class ActorToken {
    readonly id: string;
    readonly status: ActorTokenStatus;
    readonly userId: string;
    readonly actor: Record<string, unknown> | null;
    readonly token: string | null | undefined;
    readonly url: string | null | undefined;
    readonly createdAt: number;
    readonly updatedAt: number;
    constructor(id: string, status: ActorTokenStatus, userId: string, actor: Record<string, unknown> | null, token: string | null | undefined, url: string | null | undefined, createdAt: number, updatedAt: number);
    static fromJSON(data: ActorTokenJSON): ActorToken;
}
