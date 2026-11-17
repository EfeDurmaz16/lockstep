/**
 * Spec input from a path or an http(s) URL, the same way for every command.
 *
 * `run` used to be the only command that fetched a URL; `inspect URL` and
 * `generate URL` resolved the URL as a relative file path and failed with
 * "not found". The CLI now prefetches every URL argument that names a spec, before
 * dispatch, and the synchronous loaders read the fetched text from here. The source
 * name stays the URL, so reports and generated docs name what the user passed.
 */
import { lookup } from "node:dns/promises";
import { existsSync, readFileSync, statSync } from "node:fs";
import { BlockList, isIP } from "node:net";

export interface FetchedSpec {
  /** The URL the user passed. */
  url: string;
  /** Where redirects ended. */
  finalUrl: string;
  status: number;
  contentType?: string;
  text: string;
}

/** Where a spec URL came from. A typed argument is the user's own choice; a project file may come from a pull request. */
export type SpecUrlOrigin = "argument" | "project";

export interface FetchSpecOptions {
  timeoutMs?: number;
  maxBytes?: number;
  fetchImpl?: typeof fetch;
  /**
   * Refuse loopback, private, link-local and other non-public hosts, and redirects to
   * them. On for api.spec read from a project file unless --allow-private-spec-url.
   */
  publicHostsOnly?: boolean;
  origin?: SpecUrlOrigin;
  /** Host name to addresses. Tests replace it; the default asks the system resolver. */
  resolveHost?: (host: string) => Promise<string[]>;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;
const MAX_REDIRECTS = 10;

export const ALLOW_PRIVATE_SPEC_URL_FLAG = "--allow-private-spec-url";

/**
 * Addresses a spec URL from a project file may not reach: this host, private networks,
 * link-local (cloud metadata at 169.254.169.254), carrier NAT, benchmarking, multicast,
 * reserved, and IPv4-mapped IPv6 (which reaches the same IPv4 hosts).
 */
const NON_PUBLIC_V4: [string, number][] = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4],
];
/** IPv4-mapped (::ffff:0:0/96) is refused whole: a spec host never needs it. */
const NON_PUBLIC_V6: [string, number][] = [["::", 128], ["::1", 128], ["::ffff:0:0", 96], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]];

// Two lists: a BlockList that holds an IPv6 rule for ::ffff:0:0/96 also matches every
// IPv4 address against it, which would refuse every public IPv4 host.
function blockList(nets: [string, number][], type: "ipv4" | "ipv6"): BlockList {
  const list = new BlockList();
  for (const [net, bits] of nets) list.addSubnet(net, bits, type);
  return list;
}
const BLOCKED_V4 = blockList(NON_PUBLIC_V4, "ipv4");
const BLOCKED_V6 = blockList(NON_PUBLIC_V6, "ipv6");

export function isNonPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return BLOCKED_V4.check(address, "ipv4");
  if (family === 6) return BLOCKED_V6.check(address, "ipv6");
  return false;
}

async function systemResolve(host: string): Promise<string[]> {
  return (await lookup(host, { all: true, verbatim: true })).map((entry) => entry.address);
}

/** Thrown when a project-file spec URL, or a redirect from it, names a non-public host. */
export class PrivateSpecUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PrivateSpecUrlError";
  }
}

async function assertPublicHost(url: URL, context: { first: string; redirect: boolean; origin: SpecUrlOrigin; resolveHost: (host: string) => Promise<string[]> }): Promise<void> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  let addresses: string[];
  if (host === "localhost" || host.endsWith(".localhost")) {
    addresses = ["127.0.0.1"];
  } else if (isIP(host)) {
    addresses = [host];
  } else {
    try {
      addresses = await context.resolveHost(host);
    } catch (error) {
      throw new Error(`could not resolve ${host} for ${context.first}: ${fetchCause(error)}. Check the URL and the network, or download the spec and pass the file.`);
    }
  }
  const blocked = addresses.find(isNonPublicAddress);
  if (blocked === undefined) return;
  const where = host === blocked ? blocked : `${host} (${blocked})`;
  const who = context.origin === "project" ? `api.spec in lockstep.yaml is ${context.first}` : `the spec URL ${context.first}`;
  const what = context.redirect ? `, which redirected to ${displayUrl(url.toString())} at ${where}` : `, at ${where}`;
  throw new PrivateSpecUrlError(
    `${who}${what}: a loopback, private or link-local address. ` +
      "Lockstep fetches a spec URL named in a project file only from a public host, so a lockstep.yaml in a pull request cannot make CI read an internal service. " +
      `Pass the URL as an argument, or add ${ALLOW_PRIVATE_SPEC_URL_FLAG}.`,
  );
}

export function isSpecUrl(value: string | undefined): value is string {
  return typeof value === "string" && /^https?:\/\//i.test(value);
}

/** A URL safe to print: no userinfo, query values elided. Specs behind tokens leak in CI logs otherwise. */
export function displayUrl(value: string): string {
  try {
    const url = new URL(value);
    url.username = "";
    url.password = "";
    for (const key of [...url.searchParams.keys()]) url.searchParams.set(key, "...");
    return url.toString().replace(/%2E%2E%2E/g, "...");
  } catch {
    return value;
  }
}

function fetchCause(error: unknown): string {
  if (error instanceof Error) {
    const cause = (error as Error & { cause?: { code?: string; message?: string } }).cause;
    if (cause?.code) return cause.code;
    if (cause?.message) return cause.message;
    return error.message;
  }
  return String(error);
}

/** A runtime message may quote the URL it refused. Print the safe form instead. */
function withoutRawUrl(message: string, url: string, shown: string): string {
  return url && url !== shown ? message.split(url).join(shown) : message;
}

/**
 * The body, read as a stream with a running count. content-length is checked first,
 * but a chunked response has none, and reading it whole would buffer any size.
 */
async function readCapped(response: Response, maxBytes: number, shown: string): Promise<Buffer> {
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`GET ${shown} is ${declared} bytes, over the ${maxBytes} byte limit for a spec.`);
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error(`GET ${shown} sent more than ${maxBytes} bytes, over the limit for a spec.`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** GET a spec URL without credentials. Every failure says which URL and why. */
export async function fetchSpecText(url: string, options: FetchSpecOptions = {}): Promise<FetchedSpec> {
  if (!isSpecUrl(url)) throw new Error(`${url} is not an http(s) URL`);
  const shown = displayUrl(url);
  let start: URL;
  try {
    start = new URL(url);
  } catch {
    throw new Error(`${shown} is not a valid URL.`);
  }
  // fetch refuses these and quotes the whole URL, password included, in its message.
  if (start.username || start.password) {
    throw new Error(`${shown}: spec URLs with embedded credentials are not supported. Download the spec and pass the file.`);
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const doFetch = options.fetchImpl ?? fetch;
  const signal = AbortSignal.timeout(timeoutMs);
  const init: RequestInit = {
    headers: {
      accept: "application/vnd.oai.openapi+json, application/json, application/yaml, text/yaml, text/plain;q=0.9, */*;q=0.5",
      "user-agent": "lockstep",
    },
    signal,
  };
  let response: Response;
  let finalUrl = url;
  try {
    if (!options.publicHostsOnly) {
      response = await doFetch(url, { ...init, redirect: "follow" });
      finalUrl = response.url || url;
    } else {
      // Follow redirects by hand, so every hop is checked before it is requested.
      let current = start;
      for (let hop = 0; ; hop += 1) {
        await assertPublicHost(current, { first: shown, redirect: hop > 0, origin: options.origin ?? "argument", resolveHost: options.resolveHost ?? systemResolve });
        response = await doFetch(current.toString(), { ...init, redirect: "manual" });
        const location = response.headers.get("location");
        if (response.status < 300 || response.status >= 400 || response.status === 304 || !location) break;
        await response.body?.cancel().catch(() => undefined);
        if (hop >= MAX_REDIRECTS) throw new Error(`GET ${shown} redirected more than ${MAX_REDIRECTS} times.`);
        const next = new URL(location, current);
        if (next.protocol !== "http:" && next.protocol !== "https:") {
          throw new Error(`GET ${shown} redirected to a ${next.protocol} URL; Lockstep follows only http(s).`);
        }
        if (next.username || next.password) {
          throw new Error(`GET ${shown} redirected to a URL with embedded credentials, which Lockstep does not follow.`);
        }
        current = next;
      }
      finalUrl = current.toString();
    }
  } catch (error) {
    if (error instanceof PrivateSpecUrlError) throw error;
    const name = error instanceof Error ? error.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
      throw new Error(`GET ${shown} timed out after ${Math.round(timeoutMs / 1000)}s.`);
    }
    if (error instanceof Error && /^(?:GET |could not resolve )/.test(error.message)) throw error;
    throw new Error(`could not fetch ${shown}: ${withoutRawUrl(fetchCause(error), url, shown)}. Check the URL and the network, or download the spec and pass the file.`);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(
      `GET ${shown} returned HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ""}. ` +
        "Lockstep fetches a spec URL without credentials; if it needs auth, download it and pass the file.",
    );
  }
  const buffer = await readCapped(response, maxBytes, shown);
  return {
    url,
    finalUrl,
    status: response.status,
    contentType: response.headers.get("content-type") ?? undefined,
    text: buffer.toString("utf8"),
  };
}

/**
 * Which arguments name a spec, per command. Positional indexes count the command's
 * positionals; flags name a value flag. Commands not listed take no spec argument.
 */
const SPEC_POSITIONALS: Record<string, number[]> = {
  inspect: [0],
  analyze: [0],
  generate: [0],
  polish: [0],
  upgrade: [0],
  check: [0],
  propose: [0],
  serve: [0],
  trust: [0],
  diff: [0, 1],
  regenerate: [0, 1],
  ingest: [0],
  "compare-raw": [0],
};

const SPEC_FLAGS: Record<string, string[]> = {
  adapt: ["--spec"],
};

/** Commands that prefetch a spec URL argument. `run` fetches its own. */
export function specUrlCommands(): string[] {
  return [...Object.keys(SPEC_POSITIONALS), ...Object.keys(SPEC_FLAGS)];
}

/**
 * True when the command will read api.spec from lockstep.yaml because no spec was
 * passed. diff and regenerate fall back to evolve.before/after, which stay paths.
 */
export function usesProjectSpec(command: string, positionals: string[], flagValue: (name: string) => string | undefined): boolean {
  const flags = SPEC_FLAGS[command];
  if (flags) return flags.every((flag) => flagValue(flag) === undefined);
  if (command === "diff" || command === "regenerate") return false;
  const index = SPEC_POSITIONALS[command]?.[0];
  return index !== undefined && positionals[index] === undefined;
}

export function specUrlArgs(command: string, positionals: string[], flagValue: (name: string) => string | undefined): string[] {
  const out: string[] = [];
  for (const index of SPEC_POSITIONALS[command] ?? []) {
    const value = positionals[index];
    if (isSpecUrl(value) && !out.includes(value)) out.push(value);
  }
  for (const flag of SPEC_FLAGS[command] ?? []) {
    const value = flagValue(flag);
    if (isSpecUrl(value) && !out.includes(value)) out.push(value);
  }
  return out;
}

/** Spec text by path or prefetched URL. One instance per CLI run, owned by the caller. */
export class SpecSources {
  private readonly fetched = new Map<string, FetchedSpec>();

  constructor(private readonly options: FetchSpecOptions = {}) {}

  /** Fetch each URL once. `options` adds per-call rules, such as public hosts only for api.spec. */
  async prefetch(urls: string[], options: Pick<FetchSpecOptions, "publicHostsOnly" | "origin"> = {}): Promise<void> {
    for (const url of urls) {
      if (!this.fetched.has(url)) this.fetched.set(url, await fetchSpecText(url, { ...this.options, ...options }));
    }
  }

  remote(ref: string): FetchedSpec | undefined {
    return this.fetched.get(ref);
  }

  has(ref: string): boolean {
    return isSpecUrl(ref) ? this.fetched.has(ref) : existsSync(ref);
  }

  /** Text of a spec reference. A missing file names the fix; an unfetched URL is a bug in the caller. */
  read(ref: string): string {
    if (isSpecUrl(ref)) {
      const hit = this.fetched.get(ref);
      if (!hit) throw new Error(`${displayUrl(ref)} was not fetched. This command does not take a spec URL here.`);
      return hit.text;
    }
    if (!existsSync(ref)) {
      throw new Error(`${ref} not found. Set api.spec in lockstep.yaml or pass the OpenAPI or GraphQL path or URL.`);
    }
    if (statSync(ref).isDirectory()) {
      throw new Error(`${ref} is a directory. Pass the OpenAPI or GraphQL file inside it.`);
    }
    const text = readFileSync(ref, "utf8");
    // JSON.parse throws on a byte order mark, which Windows editors write.
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  }

  /**
   * The error to show when a fetched body did not parse. A body the sniffer could not
   * name (a config file, an internal page) is described by size and content type: a
   * parser message would quote its first line, and that text is not ours to print.
   */
  describeUnparsed(ref: string, sniffLabel: string, error: unknown): Error {
    const hit = this.fetched.get(ref);
    if (!hit) return error instanceof Error ? error : new Error(String(error));
    const bytes = Buffer.byteLength(hit.text, "utf8");
    const type = hit.contentType ? `, content-type ${hit.contentType.split(";")[0]!.trim()}` : "";
    return new Error(
      `${displayUrl(ref)} is not a spec Lockstep reads: ${sniffLabel}, ${bytes} bytes${type}. ` +
        "Lockstep reads OpenAPI 3.x, Swagger 2.0 and GraphQL SDL.",
    );
  }

  /** Content type the server declared, for the format sniffer. */
  contentType(ref: string): string | undefined {
    return this.fetched.get(ref)?.contentType;
  }
}
