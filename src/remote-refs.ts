import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { parseYaml } from "./source/yaml.js";
import { rewriteRef } from "./overlay.js";

/**
 * Fetches the documents a spec names with `$ref: https://...`, ahead of
 * parsing. `parseOpenApi` is synchronous and never touches the network; it is
 * handed the result as `ParseOptions.remoteDocs` and inlines from it.
 *
 * The network is opt-in (`--fetch-refs`), because a spec is input, and a spec
 * that can make the compiler issue requests is a spec that can probe whatever
 * the machine can reach. A hosted bot runs this on customer specs, and what it
 * reads is inlined into a kit and a pull request, so the policy is checked on
 * every hop, not only on the URL the spec wrote:
 *
 * - https, or plain http to a loopback name the spec itself wrote (a local mock);
 * - no credentials in the URL;
 * - redirects followed by hand, at most `maxRedirects`, each hop checked again;
 * - a host that resolves to a private, loopback, link-local or otherwise
 *   non-public address is refused, unless the spec wrote a loopback name and
 *   the hop stays on it, or `allowPrivateHosts` is set;
 * - the body is read as a stream and abandoned at `maxBytes`.
 *
 * The address check runs before the request, so a host that answers DNS with
 * a public address and then a private one (rebinding) is not covered.
 */

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface RemoteRefOptions {
  /** Injected in tests. Defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /** `overlay.refs` prefix map. A ref it rewrites is local and is not fetched. */
  refs?: Record<string, string>;
  /** Stop after this many documents. Default 32. */
  maxDocuments?: number;
  /** Refuse a document larger than this. Default 16 MiB. */
  maxBytes?: number;
  /** Per-request timeout. Default 15 s. */
  timeoutMs?: number;
  /** Redirect hops followed per document. Default 5. */
  maxRedirects?: number;
  /** Fetch from hosts that resolve to private or loopback addresses. Default false. */
  allowPrivateHosts?: boolean;
  /** Injected in tests. Every address a host name resolves to. Defaults to `dns.lookup(host, { all: true })`. */
  lookupImpl?: (host: string) => Promise<string[]>;
}

export interface RemoteRefFailure {
  url: string;
  reason: string;
}

export interface RemoteRefResult {
  /**
   * Parsed documents keyed by absolute URL without fragment: the URL the
   * document was finally served from, and also every URL that redirected to it.
   */
  docs: Record<string, unknown>;
  /** Requested URL -> the URL it was served from, for each document that redirected. Relative refs inside resolve against the latter. */
  redirects: Record<string, string>;
  /** URLs that were named and not read. Each one stays a `$ref` and becomes an omission at parse. */
  failures: RemoteRefFailure[];
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** https anywhere; plain http only to loopback, where a local mock or dev server lives. */
function allowedUrl(url: URL): string | undefined {
  if (url.username || url.password) return "URL carries credentials";
  if (url.protocol === "https:") return undefined;
  if (url.protocol === "http:" && LOOPBACK.has(url.hostname)) return undefined;
  return url.protocol === "http:" ? "plain http is only fetched from loopback" : `scheme ${url.protocol} is not fetched`;
}

function ipv4Parts(address: string): number[] | undefined {
  const parts = address.split(".").map(Number);
  return parts.length === 4 && parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255) ? parts : undefined;
}

/** Why an address is not a public unicast address, or nothing when it is. */
export function nonPublicAddress(address: string): string | undefined {
  const bare = address.replace(/^\[|\]$/g, "").toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(bare)?.[1];
  const v4 = ipv4Parts(mapped ?? bare);
  if (v4) {
    const [a, b] = v4 as [number, number, number, number];
    if (a === 0) return "unspecified";
    if (a === 127) return "loopback";
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return "private";
    if (a === 169 && b === 254) return "link-local";
    if (a === 100 && b >= 64 && b <= 127) return "shared (CGNAT)";
    if (a >= 224) return "multicast or reserved";
    return undefined;
  }
  if (isIP(bare) !== 6) return "not an IP address";
  if (bare === "::" ) return "unspecified";
  if (bare === "::1") return "loopback";
  if (/^fe[89ab]/.test(bare)) return "link-local";
  if (/^f[cd]/.test(bare)) return "private";
  if (/^ff/.test(bare)) return "multicast";
  return undefined;
}

async function defaultLookup(host: string): Promise<string[]> {
  return (await lookup(host, { all: true, verbatim: true })).map((entry) => entry.address);
}

/**
 * Why one hop must not be requested. `fromLoopback` is true when the spec
 * itself named a loopback host and every hop so far stayed on loopback.
 */
async function refusedHop(
  url: URL,
  fromLoopback: boolean,
  options: { allowPrivateHosts: boolean; lookupImpl: (host: string) => Promise<string[]> },
): Promise<string | undefined> {
  const refused = allowedUrl(url);
  if (refused) return refused;
  if (options.allowPrivateHosts) return undefined;
  if (LOOPBACK.has(url.hostname)) return fromLoopback ? undefined : "redirect to a loopback host";
  const host = url.hostname.replace(/^\[|\]$/g, "");
  let addresses: string[];
  try {
    addresses = isIP(host) ? [host] : await options.lookupImpl(host);
  } catch (error) {
    return `host ${host} does not resolve (${error instanceof Error ? error.message : String(error)})`;
  }
  if (!addresses.length) return `host ${host} does not resolve`;
  for (const address of addresses) {
    const why = nonPublicAddress(address);
    if (why) return `host ${host} resolves to a ${why} address (${address}); pass allowPrivateHosts to read it`;
  }
  return undefined;
}

/** The body as text, abandoned once it passes `maxBytes`. `undefined` when it did. */
async function readCapped(response: Response, maxBytes: number): Promise<string | undefined> {
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel();
    return undefined;
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function withoutFragment(url: URL): string {
  const copy = new URL(url.href);
  copy.hash = "";
  return copy.href;
}

/** Every `$ref` in `node` that resolves to an http(s) URL, given the URL of the document it sits in. */
function remoteTargets(node: unknown, baseUrl: string | undefined, refs: Record<string, string> | undefined, out: Set<string>): void {
  if (Array.isArray(node)) {
    for (const item of node) remoteTargets(item, baseUrl, refs, out);
    return;
  }
  if (!isRecord(node)) return;
  if (typeof node.$ref === "string" && !node.$ref.startsWith("#")) {
    const ref = node.$ref;
    const mapped = refs && Object.keys(refs).length ? rewriteRef(ref, refs) : ref;
    // A prefix the overlay maps to a local folder is the customer saying "do not fetch this".
    if (mapped === ref) {
      try {
        const url = /^https?:\/\//i.test(ref) ? new URL(ref) : baseUrl ? new URL(ref, baseUrl) : undefined;
        if (url) out.add(withoutFragment(url));
      } catch {
        // Not a URL: parse names it as an unresolved file ref.
      }
    }
  }
  for (const value of Object.values(node)) remoteTargets(value, baseUrl, refs, out);
}

function parseDocument(text: string): unknown {
  return text.trimStart().startsWith("{") ? JSON.parse(text) : parseYaml(text);
}

/**
 * Breadth-first over the remote documents reachable from `doc`. Never throws:
 * a URL that cannot be read is a failure row, and parse turns the `$ref` it
 * left behind into an omission.
 */
export async function fetchRemoteRefs(doc: unknown, options: RemoteRefOptions = {}): Promise<RemoteRefResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxDocuments = options.maxDocuments ?? 32;
  const maxBytes = options.maxBytes ?? 16 * 1024 * 1024;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const maxRedirects = options.maxRedirects ?? 5;
  const hopOptions = { allowPrivateHosts: options.allowPrivateHosts ?? false, lookupImpl: options.lookupImpl ?? defaultLookup };
  const docs: Record<string, unknown> = {};
  const redirects: Record<string, string> = {};
  const failures: RemoteRefFailure[] = [];
  const queue = new Set<string>();
  const done = new Set<string>();
  let fetched = 0;
  remoteTargets(doc, undefined, options.refs, queue);

  while (queue.size) {
    const requested = queue.values().next().value as string;
    queue.delete(requested);
    if (done.has(requested)) continue;
    done.add(requested);
    if (fetched >= maxDocuments) {
      failures.push({ url: requested, reason: `not fetched: the limit of ${maxDocuments} remote documents was reached` });
      continue;
    }
    try {
      let url = new URL(requested);
      const fromLoopback = LOOPBACK.has(url.hostname);
      let response: Response | undefined;
      let failure: string | undefined;
      for (let hop = 0; ; hop++) {
        const refused = await refusedHop(url, fromLoopback, hopOptions);
        if (refused) {
          failure = hop ? `not fetched: redirected to ${url.href}: ${refused}` : `not fetched: ${refused}`;
          break;
        }
        if (hop > 0 && done.has(withoutFragment(url)) && docs[withoutFragment(url)] !== undefined) break;
        response = await fetchImpl(url.href, {
          headers: { accept: "application/json, application/yaml, text/yaml, */*", "user-agent": "lockstep" },
          redirect: "manual",
          signal: AbortSignal.timeout(timeoutMs),
        });
        const location = response.headers.get("location");
        if (!REDIRECT_STATUSES.has(response.status) || !location) break;
        await response.body?.cancel();
        response = undefined;
        if (hop >= maxRedirects) {
          failure = `not fetched: more than ${maxRedirects} redirects`;
          break;
        }
        url = new URL(location, url);
      }
      if (failure) {
        failures.push({ url: requested, reason: failure });
        continue;
      }
      const served = withoutFragment(url);
      if (served !== requested) redirects[requested] = served;
      // Another ref already led to the document this one redirected to.
      if (!response && docs[served] !== undefined) {
        docs[requested] = docs[served];
        continue;
      }
      if (!response) continue;
      if (!response.ok) {
        await response.body?.cancel();
        failures.push({ url: requested, reason: `HTTP ${response.status}` });
        continue;
      }
      fetched++;
      const text = await readCapped(response, maxBytes);
      if (text === undefined) {
        failures.push({ url: requested, reason: `larger than ${maxBytes} bytes` });
        continue;
      }
      const parsed = parseDocument(text);
      docs[served] = parsed;
      docs[requested] = parsed;
      done.add(served);
      const next = new Set<string>();
      // Relative refs mean the URL the document was served from.
      remoteTargets(parsed, served, options.refs, next);
      for (const target of next) if (!done.has(target)) queue.add(target);
    } catch (error) {
      failures.push({ url: requested, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return { docs, redirects, failures };
}
