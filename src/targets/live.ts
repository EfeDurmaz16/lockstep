/**
 * The live target: a real API at a base URL. It sends one request the proxy has already admitted
 * and gives back what the API said. It is not the gate (that is `admit`, in the proxy); it is the
 * second lock behind it: the request leaves through PolicyFetch with the run's mode, so a write
 * in a read-only run is refused here too, and it can only reach the host of the base URL.
 *
 * Scope cuts (DESIGN 8): C5 the response is buffered (20 MiB, 30 s) and an SSE answer is not
 * forwarded; C12 HTTP/1.1 only, no corporate proxy. Redirects are returned, never followed.
 */
import type { WireRequest } from "../wirekit/exchange.js";
import type { Respond } from "../wirekit/script.js";
import { NetRefused } from "../runtime/net.js";
import type { RuntimeContext } from "../runtime/context.js";
import { REFUSED_HEADER, hostListed, refusedRespond } from "./policy.js";
import type { Target, TargetHealth, TargetSpec } from "./types.js";

export const LIVE_MAX_BODY_BYTES = 20 * 1024 * 1024;
export const LIVE_TIMEOUT_MS = 30_000;

/**
 * Request headers that belong to one connection, or that PolicyFetch sets itself: it writes Host
 * and Content-Length from the URL and the body, and it asks for gzip or brotli and decodes the
 * answer, so the subject's own Accept-Encoding is not passed on.
 */
const REQUEST_DROP: ReadonlySet<string> = new Set(["connection", "keep-alive", "proxy-connection", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "host", "content-length", "expect", "accept-encoding"]);
/**
 * Response headers not handed back: per-connection ones, the encoding PolicyFetch already undid,
 * Set-Cookie (no cookie jar is built from a live API), and the proxy's own refusal header, so an
 * API cannot make its answer read as "not sent".
 */
const RESPONSE_DROP: ReadonlySet<string> = new Set(["connection", "keep-alive", "proxy-connection", "proxy-authenticate", "te", "trailer", "transfer-encoding", "upgrade", "content-encoding", "content-length", "set-cookie", "set-cookie2", REFUSED_HEADER]);

/** One value per name, as PolicyFetch takes them: repeats joined with ", " (a cookie with "; "). Names a Connection header lists are dropped with it. */
export function forwardHeaders(headers: WireRequest["headers"]): Record<string, string> {
  const listed = new Set(headers.filter(([name]) => name.toLowerCase() === "connection").flatMap(([, value]) => value.split(",").map((item) => item.trim().toLowerCase())).filter(Boolean));
  const out: Record<string, string> = {};
  for (const [rawName, value] of headers) {
    const name = rawName.toLowerCase();
    if (REQUEST_DROP.has(name) || listed.has(name)) continue;
    out[name] = name in out ? `${out[name]}${name === "cookie" ? "; " : ", "}${value}` : value;
  }
  return out;
}

/**
 * The URL a request goes to: the base URL (its path kept, a trailing slash dropped) followed by
 * the request path and query as they are. `path` is relative to the base URL: the proxy has
 * already taken the session's own base path off it. Throws when the result would not be that
 * path on that origin.
 */
export function upstreamUrl(baseUrl: string, path: string, query: string): string {
  const base = new URL(baseUrl);
  if (base.username || base.password) throw new Error("the base URL carries a user name or password");
  if (!path.startsWith("/") || path.includes("\\") || path.includes("#")) throw new Error("the request path is not a plain absolute path");
  const prefix = base.pathname.replace(/\/+$/, "");
  const url = new URL(`${base.origin}${prefix}${path}${query ? `?${query}` : ""}`);
  const count = (text: string): number => text.split("/").length;
  if (url.origin !== base.origin || count(url.pathname) !== count(`${prefix}${path}`)) throw new Error("the request path does not stay under the base URL");
  return url.href;
}

function isEventStream(contentType: string | undefined): boolean {
  return (contentType ?? "").split(";")[0]!.trim().toLowerCase() === "text/event-stream";
}

/**
 * `runtime.http` and `runtime.creds` are the only authority used. Not deterministic; writable
 * only when the policy opens writes to the host of the base URL; a response that breaks the
 * contract is the API's.
 */
export function liveTarget(spec: Extract<TargetSpec, { kind: "live" }>, runtime: RuntimeContext): Target {
  let host = "";
  let problem: string | undefined;
  try {
    const base = new URL(spec.baseUrl);
    host = base.host;
    if (base.protocol !== "http:" && base.protocol !== "https:") problem = `${base.protocol} is not http or https`;
    else if (base.username || base.password) problem = "the base URL carries a user name or password";
    else if (base.search || base.hash) problem = "the base URL carries a query or a fragment";
  } catch {
    problem = "the base URL is not a URL";
  }
  const writable = !problem && spec.policy.mode === "sandbox-writes" && hostListed(spec.policy.hostAllow, host);

  return {
    spec,
    deterministic: false,
    writable,
    responseBlame: "api",
    async respond(request): Promise<Respond> {
      if (problem) return refusedRespond("network", problem);
      let url: string;
      try {
        url = upstreamUrl(spec.baseUrl, request.path, request.query);
      } catch (error) {
        return refusedRespond("network", error instanceof Error ? error.message : String(error));
      }
      try {
        const result = await runtime.http(url, {
          method: request.method,
          headers: forwardHeaders(request.headers),
          ...(request.bodyBytes > 0 ? { body: new Uint8Array(Buffer.from(request.bodyBase64, "base64")) } : {}),
          policy: {
            mode: spec.policy.mode === "sandbox-writes" ? "read-write" : "read-only",
            writeHosts: spec.policy.mode === "sandbox-writes" ? spec.policy.hostAllow : [],
            redirects: "none",
            allowHosts: [host],
            maxBodyBytes: LIVE_MAX_BODY_BYTES,
            timeoutMs: LIVE_TIMEOUT_MS,
          },
        });
        if (isEventStream(result.headers["content-type"])) return refusedRespond("streaming-live", "the API answered with an event stream, which is not forwarded from a live target");
        if (!Number.isInteger(result.status) || result.status < 200 || result.status > 599) return refusedRespond("network", `the API answered with status ${result.status}`);
        const headers: Record<string, string> = {};
        for (const [name, value] of Object.entries(result.headers)) if (!RESPONSE_DROP.has(name) && /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) headers[name] = value;
        return { status: result.status, headers, ...(result.body.byteLength ? { body: { base64: Buffer.from(result.body.buffer, result.body.byteOffset, result.body.byteLength).toString("base64") } } : {}) };
      } catch (error) {
        const detail = error instanceof NetRefused ? `${error.code}: ${error.detail}` : `the request failed: ${error instanceof Error ? error.message : String(error)}`;
        // A refusal names the URL, and an API key may sit in its query.
        return refusedRespond("network", runtime.creds.redact(detail));
      }
    },
    /**
     * Sends nothing: a request to a live API passes `admit` first, and a probe of the base URL is
     * not an operation of the contract. It answers what can be known without a request: the URL
     * is usable and every named credential is in the store and may go to this origin. Whether the
     * API is reachable shows on the first admitted request (a 599 with reason "network").
     */
    async health(): Promise<TargetHealth> {
      if (problem) return { ok: false, detail: problem };
      for (const ref of spec.credentials) {
        if (!runtime.creds.get(ref.env)) return { ok: false, detail: `no credential named ${ref.env} for scheme ${ref.scheme}` };
        try {
          runtime.creds.authorize(ref.env, spec.baseUrl, "raw");
        } catch (error) {
          return { ok: false, detail: runtime.creds.redact(error instanceof Error ? error.message : String(error)) };
        }
      }
      return { ok: true, detail: `${host}, ${spec.policy.mode}${writable ? ", writes allowed" : ""}; no request sent` };
    },
    async close(): Promise<void> {},
  };
}
