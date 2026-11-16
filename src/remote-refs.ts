import { parse as parseYaml } from "yaml";
import { rewriteRef } from "./overlay.js";

/**
 * Fetches the documents a spec names with `$ref: https://...`, ahead of
 * parsing. `parseOpenApi` is synchronous and never touches the network; it is
 * handed the result as `ParseOptions.remoteDocs` and inlines from it.
 *
 * The network is opt-in (`--fetch-refs`), because a spec is input, and a spec
 * that can make the compiler issue requests is a spec that can probe whatever
 * the machine can reach. The limits below bound what one spec can cost.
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
}

export interface RemoteRefFailure {
  url: string;
  reason: string;
}

export interface RemoteRefResult {
  /** Parsed documents keyed by absolute URL without fragment. */
  docs: Record<string, unknown>;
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
  const docs: Record<string, unknown> = {};
  const failures: RemoteRefFailure[] = [];
  const queue = new Set<string>();
  const done = new Set<string>();
  remoteTargets(doc, undefined, options.refs, queue);

  while (queue.size) {
    const url = queue.values().next().value as string;
    queue.delete(url);
    if (done.has(url)) continue;
    done.add(url);
    if (Object.keys(docs).length >= maxDocuments) {
      failures.push({ url, reason: `not fetched: the limit of ${maxDocuments} remote documents was reached` });
      continue;
    }
    const refused = allowedUrl(new URL(url));
    if (refused) {
      failures.push({ url, reason: `not fetched: ${refused}` });
      continue;
    }
    try {
      const response = await fetchImpl(url, {
        headers: { accept: "application/json, application/yaml, text/yaml, */*", "user-agent": "lockstep" },
        redirect: "follow",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        failures.push({ url, reason: `HTTP ${response.status}` });
        continue;
      }
      const text = await response.text();
      if (Buffer.byteLength(text, "utf8") > maxBytes) {
        failures.push({ url, reason: `larger than ${maxBytes} bytes` });
        continue;
      }
      const parsed = parseDocument(text);
      docs[url] = parsed;
      const next = new Set<string>();
      remoteTargets(parsed, url, options.refs, next);
      for (const target of next) if (!done.has(target)) queue.add(target);
    } catch (error) {
      failures.push({ url, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return { docs, failures };
}
