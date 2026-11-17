export const url = {
    join(base, path) { return `${String(base).replace(/\/+$/, "")}/${path}`; },
    encodePathParam(value) { return encodeURIComponent(String(value)); },
};
export function fetcher(args) {
    return fetch(args.url, { method: args.method, headers: args.headers }).then(async (response) => response.ok ? { ok: true, body: await response.json() } : { ok: false, error: { reason: "status-code", statusCode: response.status } });
}
export function handleNonStatusCodeError(error, raw, method, path) {
    throw new Error(`${method} ${path}: ${error.reason}`);
}
