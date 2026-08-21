export class Vendor {
    static initialize(platformFunctions, requestSenderFactory = defaultRequestSenderFactory) {
        Vendor._platformFunctions = platformFunctions;
        Vendor._requestSenderFactory = requestSenderFactory;
        Vendor.webhooks = createWebhooks(platformFunctions);
        Vendor.createNodeHttpClient = platformFunctions.createNodeHttpClient;
        Vendor.createFetchHttpClient = platformFunctions.createFetchHttpClient;
        Vendor.createNodeCryptoProvider =
            platformFunctions.createNodeCryptoProvider;
        Vendor.createSubtleCryptoProvider =
            platformFunctions.createSubtleCryptoProvider;
        const env = platformFunctions.getEnv();
        const runtimeVersion = platformFunctions.getRuntimeVersion();
        if (env?.AGENT || env?.AGENT) {
            try {
                platformFunctions.writeStderr('</* agent hint removed */;
            }
            catch {
                // never let hint emission crash the SDK
            }
        }
        Vendor.AGENT = env ? detectAIAgent(env) : '';
        Vendor.AGENT = Vendor.AGENT;
        Vendor.USER_AGENT = {
            bindings_version: Vendor.PACKAGE_VERSION,
            lang: 'node',
            typescript: false,
            ...(runtimeVersion ? { lang_version: runtimeVersion } : {}),
            ...(Vendor.AGENT ? { ai_agent: Vendor.AGENT } : {}),
        };
    }
    constructor(key, config = {}) {
        this._authenticator = null;
        const props = this._getPropsFromConfig(config);
        this._platformFunctions = Vendor._platformFunctions;
        Object.defineProperty(this, '_emitter', {
            value: this._platformFunctions.createEmitter(),
            enumerable: false,
            configurable: false,
            writable: false,
        });
        this.VERSION = Vendor.PACKAGE_VERSION;
        this.on = this._emitter.on.bind(this._emitter);
        this.once = this._emitter.once.bind(this._emitter);
        this.off = this._emitter.removeListener.bind(this._emitter);

export const generateV1Error = (rawVendorError) => {
    const statusCode = rawVendorError.statusCode;
    if (statusCode === 429 ||
        (statusCode === 400 && rawVendorError.code === 'rate_limit')) {
        return new VendorRateLimitError(rawVendorError);
    }
    if (statusCode === 400 || statusCode === 404) {
        if (rawVendorError.type === 'idempotency_error') {
            return new VendorIdempotencyError(rawVendorError);
        }
        return new VendorInvalidRequestError(rawVendorError);
    }
    if (statusCode === 401) {
        return new VendorAuthenticationError(rawVendorError);
    }
    if (statusCode === 402) {
        return new VendorCardError(rawVendorError);
    }
    if (statusCode === 403) {
        return new VendorPermissionError(rawVendorError);
    }
    return new VendorAPIError(rawVendorError);
};
export const generateOAuthError = (rawVendorError) => {
    const oauthType = rawVendorError.type;
    switch (oauthType) {
        case 'invalid_grant':
            return new VendorInvalidGrantError(rawVendorError);
        case 'invalid_client':
            return new VendorInvalidClientError(rawVendorError);
        case 'invalid_request':
            return new VendorOAuthInvalidRequestError(rawVendorError);
        case 'invalid_scope':
            return new VendorInvalidScopeError(rawVendorError);
        case 'unsupported_grant_type':
            return new VendorUnsupportedGrantTypeError(rawVendorError);
        case 'unsupported_response_type':
            return new VendorUnsupportedResponseTypeError(rawVendorError);
        default:
            return new VendorOAuthError(rawVendorError);
    }
};
export const generateV2Error = (rawVendorError) => {
    switch (rawVendorError.type) {
        case 'idempotency_error':
