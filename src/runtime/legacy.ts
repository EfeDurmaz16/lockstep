/**
 * The bridge for code written before the runtime existed. Called once at the CLI entry, after
 * bootstrapRuntime, it makes two process-wide changes:
 *
 * - process.env is cut down to the allowlisted view, so a legacy file that spreads process.env into
 *   a child passes only allowed names, and NODE_OPTIONS or PYTHONPATH never reach a child.
 * - the global fetch is wrapped with the runtime's address rules: loopback only when the first URL
 *   is loopback (localhost, 127.0.0.0/8 or [::1]); IPv6 forms of an IPv4 address, unspecified,
 *   link-local, metadata, multicast and reserved addresses refused; private addresses only with
 *   --allow-private-hosts; a token over plain http to a host that is not loopback refused; redirects
 *   followed by hand, each hop checked again, credential headers dropped when the origin changes.
 *
 * New code never relies on this: it takes a RuntimeContext. The address check here resolves a name
 * before the request and the request resolves it again, so a name that answers public first and
 * private second is not stopped here (PolicyFetch, which connects to the address it checked, is).
 */
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { classifyAddress, type AddressClass } from "./address.js";
import type { RuntimeContext } from "./context.js";
import { isLoopbackHost } from "./credentials.js";
import { addressAllowed, addressRefusal, literalAddressRefusal, NetRefused, ORIGIN_BOUND_HEADERS, redirectBecomesGet, REDIRECT_STATUSES, shownUrl, type AddressRules } from "./net.js";

export interface LegacyGuardOptions {
  allowPrivateHosts: boolean;
  /** Test seam: every address a host name resolves to. Default dns.lookup with all: true. Never reachable from argv or env. */
  lookup?: (host: string) => Promise<string[]>;
  /** Test seam: the address classifier. Default classifyAddress. Never reachable from argv or env. */
  classify?: (address: string, host: string) => AddressClass;
  /** Where the one-line refusal goes. Default process.stderr. */
  stderr?: { write(text: string): unknown };
  /** Redirect hops followed per request. Default 5. */
  maxRedirects?: number;
}

type FetchFn = typeof globalThis.fetch;
type FetchInput = Parameters<FetchFn>[0];
type FetchOptions = NonNullable<Parameters<FetchFn>[1]>;

let active: { undo: () => void } | undefined;

async function resolveAll(host: string): Promise<string[]> {
  return (await dnsLookup(host, { all: true, verbatim: true })).map((entry) => entry.address);
}

/** A body that can be sent again on a 307 or 308 hop. A stream is read once. */
function replayable(body: unknown): boolean {
  if (body === undefined || body === null) return true;
  if (typeof body === "string" || body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return true;
  if (body instanceof URLSearchParams || body instanceof Blob || body instanceof FormData) return true;
  return false;
}

/** The global fetch, wrapped with the address and redirect rules above. */
export function createGuardedFetch(original: FetchFn, runtime: RuntimeContext, options: LegacyGuardOptions): FetchFn {
  const lookupAll = options.lookup ?? resolveAll;
  const classify = options.classify ?? ((address: string) => classifyAddress(address));
  const stderr = options.stderr ?? process.stderr;
  const maxRedirects = options.maxRedirects ?? 5;
  const told = new Set<string>();

  const refusal = (refused: NetRefused): TypeError => {
    if (!told.has(refused.url)) {
      told.add(refused.url);
      stderr.write(`lockstep: refused ${refused.url}: ${refused.detail}\n`);
    }
    return new TypeError(refused.message, { cause: refused });
  };

  /** Why this hop must not be sent, or undefined. */
  const verdict = async (target: URL, firstIsLoopback: boolean, carriesSecret: boolean): Promise<NetRefused | undefined> => {
    const shown = shownUrl(target);
    if (target.protocol !== "http:" && target.protocol !== "https:") return new NetRefused("scheme", shown, `${shown} uses ${target.protocol} and only http and https are fetched`);
    const rules: AddressRules = { firstIsLoopback, allowPrivate: options.allowPrivateHosts };
    const host = target.hostname.replace(/^\[|\]$/g, "");
    let found: Array<{ address: string; cls: AddressClass }>;
    if (isIP(host)) {
      const cls = classify(host, host);
      const refused = literalAddressRefusal(shown, host, cls, rules);
      if (refused) return refused;
      found = [{ address: host, cls }];
    } else if (isLoopbackHost(target.hostname)) {
      found = [{ address: host, cls: "loopback" }];
    } else {
      let addresses: string[] = [];
      try {
        addresses = await lookupAll(host);
      } catch {
        // A name that does not resolve fails in the request itself, with its own error.
      }
      found = addresses.map((address) => ({ address, cls: classify(address, host) }));
    }
    for (const { address, cls } of found) {
      if (!addressAllowed(cls, rules)) return addressRefusal(shown, isIP(host) ? `${shown} is` : `${target.hostname} resolves to ${address},`, cls);
    }
    const loopback = found.length > 0 && found.every((item) => item.cls === "loopback");
    if (target.protocol === "http:" && !loopback && carriesSecret) return new NetRefused("credential", shown, `a token over plain http to ${target.host}; use https or a loopback address`);
    return undefined;
  };

  const guardedGlobalFetch = async (input: FetchInput, init?: FetchOptions): Promise<Response> => {
    const request = input instanceof Request ? input : undefined;
    let url: URL;
    try {
      url = new URL(request ? request.url : input instanceof URL ? input.href : String(input));
    } catch {
      return original(input, init);
    }
    const headers = new Headers(request?.headers);
    if (init?.headers) new Headers(init.headers).forEach((value, name) => headers.set(name, value));
    const carriesSecret = (): boolean => {
      let found = false;
      headers.forEach((value, name) => {
        if (runtime.creds.isSecretHeader(name, value)) found = true;
      });
      return found;
    };
    const bare = url.hostname.replace(/^\[|\]$/g, "");
    const firstIsLoopback = isLoopbackHost(url.hostname) && (!isIP(bare) || classify(bare, bare) === "loopback");
    const first = await verdict(url, firstIsLoopback, carriesSecret());
    if (first) throw refusal(first);
    const mode = init?.redirect ?? request?.redirect ?? "follow";
    // The caller follows hops itself (or wants none): it sees every Location and checks it.
    if (mode !== "follow") return original(input, init);

    let method = (init?.method ?? request?.method ?? "GET").toUpperCase();
    let body: FetchOptions["body"] = init?.body;
    const streamed = (request !== undefined && request.body !== null && init?.body === undefined) || !replayable(init?.body);
    let response = await original(input, { ...init, redirect: "manual" });
    for (let hop = 0; ; hop += 1) {
      const location = response.headers.get("location");
      if (!REDIRECT_STATUSES.has(response.status) || !location) {
        if (hop > 0) {
          Object.defineProperty(response, "url", { value: url.href });
          Object.defineProperty(response, "redirected", { value: true });
        }
        return response;
      }
      const shown = shownUrl(url);
      await response.body?.cancel().catch(() => undefined);
      if (hop >= maxRedirects) throw refusal(new NetRefused("redirect", shown, `${shown} redirected more than ${maxRedirects} times`));
      let next: URL;
      try {
        next = new URL(location, url);
      } catch {
        throw refusal(new NetRefused("redirect", shown, `${shown} redirected to a Location that is not a URL`));
      }
      if (next.origin !== url.origin) {
        for (const name of ORIGIN_BOUND_HEADERS) headers.delete(name);
        for (const [name, value] of [...headers]) if (runtime.creds.isSecretHeader(name, value)) headers.delete(name);
      }
      const status = response.status;
      if (redirectBecomesGet(status, method)) {
        method = "GET";
        body = undefined;
        headers.delete("content-type");
        headers.delete("content-length");
      } else if ((status === 307 || status === 308) && method !== "GET" && method !== "HEAD" && streamed) {
        throw refusal(new NetRefused("redirect", shown, `${shown} redirected a request with a streamed body, which cannot be sent twice`));
      }
      const refused = await verdict(next, firstIsLoopback, carriesSecret());
      if (refused) throw refusal(refused);
      url = next;
      const signal = init?.signal ?? request?.signal;
      response = await original(url.href, { ...init, method, headers, body, redirect: "manual", ...(signal ? { signal } : {}) });
    }
  };
  return guardedGlobalFetch as FetchFn;
}

/** Called once from cli.ts after bootstrapRuntime. Idempotent. Returns a function that undoes it (tests). */
export function installLegacyGuards(runtime: RuntimeContext, options: LegacyGuardOptions): () => void {
  if (active) return active.undo;
  const before = { ...process.env };
  for (const name of Object.keys(process.env)) if (!runtime.env.has(name)) delete process.env[name];
  for (const name of runtime.env.names()) process.env[name] = runtime.env.get(name)!;
  const original = globalThis.fetch;
  globalThis.fetch = createGuardedFetch(original, runtime, options);
  const undo = (): void => {
    globalThis.fetch = original;
    for (const name of Object.keys(process.env)) if (!(name in before)) delete process.env[name];
    for (const [name, value] of Object.entries(before)) if (value !== undefined) process.env[name] = value;
    active = undefined;
  };
  active = { undo };
  return undo;
}
