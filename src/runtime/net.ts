/**
 * PolicyFetch: the one network module for new code. Every request goes out through node:http or
 * node:https from here, with the address, scheme, method, host, redirect and body rules checked on
 * every hop before a socket opens.
 *
 * - The socket connects to the address guardedLookup checked, so DNS rebinding cannot move it.
 * - Literal IP hosts are classified here, because node:net does not call `lookup` for them.
 * - Loopback is reached only when the first URL is loopback (localhost, 127.0.0.0/8 or [::1]); an
 *   IPv6 form that embeds an IPv4 address is refused unless that address is public.
 * - A credential is sent on hop 0 or not at all after the origin changes.
 * - The body cap counts decompressed bytes, so a gzip bomb stops at the cap.
 * - One socket per request (agent off), no proxy, HTTP/1.1 only.
 */
import { request as httpRequest, type IncomingMessage, type OutgoingHttpHeaders } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { pipeline } from "node:stream/promises";
import { Readable, type Transform } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { ADDRESS_CLASS_WORDS, AddressRefused, classifyAddress, embeddedIPv4, guardedLookup, type AddressClass } from "./address.js";
import { CredentialRefused, isLoopbackHost, type CredentialStore } from "./credentials.js";

export interface NetPolicy {
  /** "read-only": only GET and HEAD leave. "read-write": any method, but a method other than GET and HEAD only to hosts in writeHosts. */
  mode: "read-only" | "read-write";
  writeHosts?: readonly string[];
  /** "same-origin": follow up to maxRedirects hops inside the origin. "public": also follow to another public origin,
   *  with credential headers removed. "none": return the 3xx. Default "public". */
  redirects: "none" | "same-origin" | "public";
  /** Default 5. */
  maxRedirects: number;
  /** Loopback is allowed only when the first URL is loopback. private needs this flag. link-local and metadata never. */
  allowPrivate: boolean;
  /** https only, except http to loopback. Default true. */
  httpsOnly: boolean;
  /** Default 20 MiB, counted after decompression. */
  maxBodyBytes: number;
  /** Default 30_000, the whole exchange including redirects. */
  timeoutMs: number;
  /** Hosts this fetch may talk to. Absent means any public host. */
  allowHosts?: readonly string[];
}

export const DEFAULT_NET_POLICY: NetPolicy = {
  mode: "read-only",
  redirects: "public",
  maxRedirects: 5,
  allowPrivate: false,
  httpsOnly: true,
  maxBodyBytes: 20 * 1024 * 1024,
  timeoutMs: 30_000,
};

export type NetRefusedCode = "scheme" | "address" | "host" | "method" | "redirect" | "too-large" | "timeout" | "credential";

export class NetRefused extends Error {
  readonly code: NetRefusedCode;
  /** The URL refused, without any user name or password. */
  readonly url: string;
  readonly detail: string;
  constructor(code: NetRefusedCode, url: string, detail: string, options?: { cause?: unknown }) {
    super(`refused: ${detail}`, options);
    this.name = "NetRefused";
    this.code = code;
    this.url = url;
    this.detail = detail;
  }
}

export interface FetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  /** Name of a credential in the store. Sent as Authorization: Bearer unless `credentialHeader` is given. */
  credential?: string;
  credentialHeader?: string;
  policy?: Partial<NetPolicy>;
  signal?: AbortSignal;
  /** Sent as If-None-Match when given. */
  etag?: string;
}

export interface FetchResult {
  /** The final URL. */
  url: string;
  status: number;
  /** Lower-case names; repeats joined with ", ". */
  headers: Record<string, string>;
  /** Capped; never more than maxBodyBytes. */
  body: Uint8Array;
  hops: Array<{ url: string; status: number; credentialSent: boolean }>;
  text(): string;
  /** Throws on invalid JSON. */
  json(): unknown;
}

export type PolicyFetch = (url: string, init?: FetchInit) => Promise<FetchResult>;

export interface PolicyFetchDeps {
  credentials: CredentialStore;
  base?: Partial<NetPolicy>;
  /** The whole User-Agent value, "lockstep/<version>". */
  userAgent: string;
  /** Test seam: the resolver behind guardedLookup. Never reachable from argv or env. */
  lookup?: LookupFunction;
  /** Test seam: the address classifier, for names and literals alike. Never reachable from argv or env. */
  classify?: (address: string, host: string) => AddressClass;
}

/** Statuses whose Location is followed. Shared with the legacy guard. */
export const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
const SAFE_METHODS = new Set(["GET", "HEAD"]);
/** Headers removed whenever a redirect changes the origin, whatever their value. Shared with the legacy guard. */
export const ORIGIN_BOUND_HEADERS: readonly string[] = ["authorization", "proxy-authorization", "cookie"];

/** The URL as text without a user name or password, for messages and results. */
export function shownUrl(url: URL): string {
  if (!url.username && !url.password) return url.href;
  const copy = new URL(url.href);
  copy.username = "";
  copy.password = "";
  return copy.href;
}

/** A 303 (except after HEAD), or a 301 or 302 after POST, turns the next hop into a GET with no body. */
export function redirectBecomesGet(status: number, method: string): boolean {
  return status === 303 ? method !== "HEAD" : (status === 301 || status === 302) && method === "POST";
}

/** Which address classes a request may reach: public always, loopback only when the first URL was loopback, private only when allowed. */
export interface AddressRules {
  firstIsLoopback: boolean;
  allowPrivate: boolean;
}

export function addressAllowed(cls: AddressClass, rules: AddressRules): boolean {
  return cls === "public" || (cls === "loopback" && rules.firstIsLoopback) || (cls === "private" && rules.allowPrivate);
}

/** The refusal for an address the rules do not allow. `subject` is "<url> is" for a literal host and "<name> resolves to <address>," for a name. */
export function addressRefusal(shown: string, subject: string, cls: AddressClass, options: { cause?: unknown } = {}): NetRefused {
  const detail =
    cls === "loopback"
      ? `${subject} ${ADDRESS_CLASS_WORDS[cls]} and the first URL was not loopback`
      : `${subject} ${ADDRESS_CLASS_WORDS[cls]}, not a public host${cls === "private" ? " (--allow-private-hosts allows it)" : ""}`;
  return new NetRefused("address", shown, detail, options);
}

/** The refusal for a literal IP host (node:net never calls lookup for one), or undefined. An IPv6 form of a non-public IPv4 address is always refused. */
export function literalAddressRefusal(shown: string, address: string, cls: AddressClass, rules: AddressRules): NetRefused | undefined {
  const embedded = embeddedIPv4(address);
  if (embedded !== undefined && cls !== "public") return new NetRefused("address", shown, `${shown} is ${ADDRESS_CLASS_WORDS[cls]} (an IPv6 form of ${embedded}), not a public host`);
  return addressAllowed(cls, rules) ? undefined : addressRefusal(shown, `${shown} is`, cls);
}

function definedOnly<T extends object>(value: Partial<T> | undefined): Partial<T> {
  const out: Partial<T> = {};
  for (const [key, item] of Object.entries(value ?? {})) if (item !== undefined) (out as Record<string, unknown>)[key] = item;
  return out;
}

function hostListed(list: readonly string[], url: URL): boolean {
  const names = new Set([url.hostname.toLowerCase(), url.host.toLowerCase(), url.hostname.toLowerCase().replace(/^\[|\]$/g, "")]);
  return list.some((entry) => names.has(entry.toLowerCase()));
}

function decoderFor(encoding: string): Transform | undefined {
  const name = encoding.trim().toLowerCase();
  if (name === "gzip" || name === "x-gzip") return createGunzip();
  if (name === "br") return createBrotliDecompress();
  if (name === "deflate") return createInflate();
  return undefined;
}

function joinedHeaders(raw: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const name = raw[i]!.toLowerCase();
    out[name] = name in out ? `${out[name]}, ${raw[i + 1]!}` : raw[i + 1]!;
  }
  return out;
}

function withoutHeader(headers: Record<string, string>, name: string): void {
  for (const key of Object.keys(headers)) if (key.toLowerCase() === name.toLowerCase()) delete headers[key];
}

export function createPolicyFetch(deps: PolicyFetchDeps): PolicyFetch {
  const classify = deps.classify ?? ((address: string) => classifyAddress(address));

  return async (rawUrl, init = {}) => {
    const policy: NetPolicy = { ...DEFAULT_NET_POLICY, ...definedOnly(deps.base), ...definedOnly(init.policy) };
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      throw new NetRefused("scheme", rawUrl, `${rawUrl} is not a URL`);
    }
    const firstIsLoopback = isLoopbackHost(url.hostname);
    const rules: AddressRules = { firstIsLoopback, allowPrivate: policy.allowPrivate };

    /** Every rule that can be checked before a socket opens. `shown` is the URL as the caller wrote it on hop 0. */
    const checkHop = (target: URL, method: string, shown: string): void => {
      if (target.protocol !== "http:" && target.protocol !== "https:") throw new NetRefused("scheme", shown, `${shown} uses ${target.protocol} and only http and https are fetched`);
      if (target.username || target.password) throw new NetRefused("credential", shown, `${shown} carries a user name or password in the URL`);
      const bare = target.hostname.replace(/^\[|\]$/g, "");
      if (isIP(bare)) {
        const refused = literalAddressRefusal(shown, bare, classify(bare, bare), rules);
        if (refused) throw refused;
      }
      if (target.protocol === "http:" && policy.httpsOnly && !(firstIsLoopback && isLoopbackHost(target.hostname))) {
        throw new NetRefused("scheme", shown, `${shown} is plain http; only https is fetched, except http to loopback`);
      }
      if (policy.allowHosts && !hostListed(policy.allowHosts, target)) throw new NetRefused("host", shown, `${target.host} is not one of the hosts this request may reach (${policy.allowHosts.join(", ")})`);
      if (!SAFE_METHODS.has(method)) {
        if (policy.mode === "read-only") throw new NetRefused("method", shown, `${method} ${shown} is a write, and this run is read-only (GET and HEAD only)`);
        if (!policy.writeHosts || !hostListed(policy.writeHosts, target)) throw new NetRefused("method", shown, `${method} ${shown} is a write to a host not in the write list`);
      }
    };

    const lookup = guardedLookup((cls) => addressAllowed(cls, rules), { lookup: deps.lookup, classify });
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, policy.timeoutMs);
    const onCallerAbort = (): void => controller.abort(init.signal?.reason);
    if (init.signal?.aborted) onCallerAbort();
    else init.signal?.addEventListener("abort", onCallerAbort, { once: true });

    const headers: Record<string, string> = { "user-agent": deps.userAgent, "accept-encoding": "gzip, br" };
    for (const [name, value] of Object.entries(init.headers ?? {})) {
      withoutHeader(headers, name);
      headers[name.toLowerCase()] = value;
    }
    if (init.etag !== undefined) headers["if-none-match"] = init.etag;
    const credentialHeader = (init.credentialHeader ?? "authorization").toLowerCase();
    let credentialLive = init.credential !== undefined;
    let method = (init.method ?? "GET").toUpperCase();
    let body = init.body;
    const hops: FetchResult["hops"] = [];

    /** One request on its own socket. Resolves with the response head; the body is read by the caller. */
    const openRequest = (target: URL, sendHeaders: OutgoingHttpHeaders): Promise<IncomingMessage> =>
      new Promise((resolve, reject) => {
        const request = (target.protocol === "https:" ? httpsRequest : httpRequest)({
          protocol: target.protocol,
          hostname: target.hostname.replace(/^\[|\]$/g, ""),
          port: target.port || undefined,
          path: `${target.pathname}${target.search}`,
          method,
          headers: sendHeaders,
          agent: false,
          lookup,
          signal: controller.signal,
        });
        request.once("response", resolve);
        request.once("error", reject);
        if (body !== undefined) request.end(body);
        else request.end();
      });

    const mapError = (error: unknown, target: URL): unknown => {
      if (error instanceof NetRefused) return error;
      const shown = shownUrl(target);
      if (error instanceof AddressRefused) return addressRefusal(shown, `${target.hostname} resolves to ${error.address},`, error.cls, { cause: error });
      if (timedOut) return new NetRefused("timeout", shown, `${shown} did not answer within ${policy.timeoutMs} ms`, { cause: error });
      return error;
    };

    const collectBody = async (response: IncomingMessage, target: URL): Promise<Uint8Array> => {
      const shown = shownUrl(target);
      const cap = policy.maxBodyBytes;
      const overCap = (): NetRefused => new NetRefused("too-large", shown, `the body of ${shown} is over the ${cap} byte cap`);
      const encoding = response.headers["content-encoding"] ?? "";
      const declared = Number(response.headers["content-length"]);
      if (!encoding && Number.isFinite(declared) && declared > cap) {
        response.destroy();
        throw overCap();
      }
      const chunks: Buffer[] = [];
      let total = 0;
      const sink = async (source: AsyncIterable<Buffer>): Promise<void> => {
        for await (const chunk of source) {
          total += chunk.length;
          if (total > cap) throw overCap();
          chunks.push(chunk);
        }
      };
      // A body that is not there is not decoded: a HEAD answer, a 204 or 304, and a zero-length body carry a
      // content-encoding with no bytes, and gunzip of nothing throws "unexpected end of file". So the decoder
      // starts only once the first byte has arrived.
      const raw = response[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
      const first = await raw.next();
      if (first.done) return new Uint8Array(0);
      const rest = async function* (): AsyncGenerator<Buffer> {
        yield first.value;
        for (let next = await raw.next(); !next.done; next = await raw.next()) yield next.value;
      };
      const decoder = decoderFor(encoding);
      try {
        if (decoder) await pipeline(Readable.from(rest()), decoder, sink);
        else await pipeline(Readable.from(rest()), sink);
      } catch (error) {
        // The cap or a decode error stopped reading: close the socket instead of leaving the rest unread.
        response.destroy();
        throw error;
      }
      return new Uint8Array(Buffer.concat(chunks, total));
    };

    try {
      for (let hop = 0; ; hop += 1) {
        const shown = hop === 0 && !url.username && !url.password ? rawUrl.trim() : shownUrl(url);
        checkHop(url, method, shown);
        const sendHeaders: Record<string, string> = { ...headers };
        let credentialSent = false;
        if (credentialLive) {
          try {
            sendHeaders[credentialHeader] = deps.credentials.authorize(init.credential!, url.href, init.credentialHeader ? "raw" : "bearer");
            credentialSent = true;
          } catch (error) {
            if (hop === 0) {
              const detail = error instanceof CredentialRefused ? error.message.replace(/^refused: /, "") : `credential ${init.credential} cannot be sent to ${url.origin}`;
              throw new NetRefused("credential", shownUrl(url), detail, { cause: error });
            }
            credentialLive = false;
          }
        }
        if (body !== undefined) sendHeaders["content-length"] = String(typeof body === "string" ? Buffer.byteLength(body) : body.byteLength);
        let response: IncomingMessage;
        try {
          response = await openRequest(url, sendHeaders);
        } catch (error) {
          throw mapError(error, url);
        }
        const status = response.statusCode ?? 0;
        hops.push({ url: shownUrl(url), status, credentialSent });
        const location = response.headers.location;
        if (REDIRECT_STATUSES.has(status) && location && policy.redirects !== "none") {
          response.destroy();
          if (hop >= policy.maxRedirects) throw new NetRefused("redirect", shown, `${shown} redirected more than ${policy.maxRedirects} times`);
          let next: URL;
          try {
            next = new URL(location, url);
          } catch {
            throw new NetRefused("redirect", shown, `${shown} redirected to a Location that is not a URL`);
          }
          if (next.origin !== url.origin) {
            if (policy.redirects === "same-origin") throw new NetRefused("redirect", shown, `${shown} redirected to another origin (${next.origin}) and this request follows same-origin redirects only`);
            credentialLive = false;
            for (const name of [...ORIGIN_BOUND_HEADERS, credentialHeader]) withoutHeader(headers, name);
            for (const [name, value] of Object.entries(headers)) if (deps.credentials.isSecretHeader(name, value)) delete headers[name];
          }
          if (redirectBecomesGet(status, method)) {
            method = "GET";
            body = undefined;
            withoutHeader(headers, "content-type");
          }
          url = next;
          continue;
        }
        let bytes: Uint8Array;
        try {
          bytes = await collectBody(response, url);
        } catch (error) {
          throw mapError(error, url);
        }
        const finalUrl = shownUrl(url);
        const asText = (): string => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8");
        return { url: finalUrl, status, headers: joinedHeaders(response.rawHeaders), body: bytes, hops, text: asText, json: () => JSON.parse(asText()) as unknown };
      }
    } finally {
      clearTimeout(timer);
      init.signal?.removeEventListener("abort", onCallerAbort);
    }
  };
}
