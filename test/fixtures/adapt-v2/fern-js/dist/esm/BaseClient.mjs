const TOKEN_PARAM = "token";
export function normalizeClientOptionsWithAuth(options) {
    const normalized = Object.assign({}, options);
    normalized.headers = { Authorization: `Bearer ${options[TOKEN_PARAM]}` };
    normalized.baseUrl = options.baseUrl;
    return normalized;
}
