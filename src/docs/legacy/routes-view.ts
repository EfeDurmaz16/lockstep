// The routes view of a docs site (design PR 9 section 5, step M6): the DocsExtraction shape that routes/fleet.ts,
// routes/command.ts, recover/command.ts, read/reference.ts and PR 2's probe consume, built from the new docs
// model instead of a second reader. src/routes/docs.ts becomes a shim over this file (stage F2); until then both
// exist and nothing imports this one but its test.
// Stage F2: the shim is in place. extractDocs reads a local site through the new site layer, or one page through
// the policy fetcher, and takes endpoints with the v1 text reader (text-reader.ts); toDocsExtraction is the
// model-based view, kept for callers that already hold a DocsModel.
import { existsSync } from "node:fs";
import { asVerb, cleanPath, routeShape, unifyHoles, type HttpVerb } from "../../match/route.js";
import { memoryFactStore } from "../../org/store.js";
import type { FetchLike } from "../../routes/registry.js";
import { createRuntimeContext } from "../../runtime/context.js";
import { hostName, isLocalHost } from "../hosts.js";
import { createPageFetcher, crawlBudget, type FetchedText, type PageFetcher } from "../site/fetcher.js";
import { LEGACY_TEXT_EXTENSIONS, readLocalDocs } from "../site/local.js";
import type { DocsModel, EndpointRef, WireCall } from "../types.js";
import { extractDocsText } from "./text-reader.js";

/** The 12 fields of src/routes/docs.ts:11-33, unchanged. */
export interface DocumentedEndpoint {
  verb: HttpVerb;
  path: string;
  shape: string;
  query: string[];
  body: string[];
  /** File path relative to the docs root, or the URL that was fetched. */
  file: string;
  line: number;
  /** The text the endpoint was read from, trimmed. */
  snippet: string;
  notation: "verb-path" | "curl";
  /**
   * Where the text sat. "prose" is a verb and path in the middle of a sentence ("We removed GET
   * /legacy/users" in a changelog): weaker evidence than a code sample, a heading or a table row.
   */
  context: DocContext;
  /** In HTML, the nearest preceding heading ("Create a user") or id (#create-user): minified pages put everything on one line. */
  anchor?: string;
  /** Host named by the sample, when it had one. */
  host?: string;
}

/** "block": the endpoint opens its own line or element (a div, a list-free line), not a sentence. */
export type DocContext = "code" | "heading" | "table" | "list" | "block" | "prose";

export interface DocsExtraction {
  source: string;
  filesRead: number;
  endpoints: DocumentedEndpoint[];
  hosts: string[];
  notes: string[];
}

/** Moved unchanged from src/routes/docs.ts: credentials in a sample are never kept in a snippet. */
export function redactSecrets(text: string): string {
  return text
    .replace(/((?:-H|--header)[=\s]+["']?\s*(?:authorization|x-api-key|api-key|x-auth-token|cookie)\s*:\s*)(?:(bearer|basic|token)\s+)?[^"'\s]+/gi, (_all, head: string, scheme?: string) => `${head}${scheme ? `${scheme} ` : ""}REDACTED`)
    .replace(/((?:-u|--user)[=\s]+["']?)[^"'\s]+/g, "$1REDACTED")
    .replace(/\b(bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 REDACTED")
    .replace(/([?&](?:api_?key|key|token|access_?token|auth|signature|sig|secret|password)=)[^&\s"'#]+/gi, "$1REDACTED")
    .replace(/(https?:\/\/)[^/\s:@"']+:[^/\s@"']+@/gi, "$1REDACTED@")
    .replace(/\b(sk|pk|rk)_(live|test)_[A-Za-z0-9]{8,}/g, "$1_$2_REDACTED");
}

/** Query keys that carry a credential: left out of the endpoint's query list (as src/routes/docs.ts did). */
const AUTH_PARAMS = /^(api_?key|key|token|access_?token|auth|signature|sig)$/i;

function endpointOfCall(call: WireCall, file: string, line: number, code: string, heading: string | undefined): DocumentedEndpoint | undefined {
  const verb = asVerb(call.method);
  const clean = cleanPath(unifyHoles(call.path));
  if (!verb || !clean) return undefined;
  const snippet = code.slice(call.span.start, call.span.end) || code;
  return {
    verb,
    path: clean.path,
    shape: routeShape(verb, clean.path),
    query: [...new Set([...call.query.map(([name]) => name), ...clean.query])].filter((name) => !AUTH_PARAMS.test(name)).sort(),
    body: [...(call.body?.fields ?? [])].sort(),
    file,
    line,
    snippet: redactSecrets(snippet.replace(/\s+/g, " ").trim()).slice(0, 200),
    notation: "curl",
    context: "code",
    ...(heading ? { anchor: heading } : {}),
    ...(call.host ? { host: hostName(call.host) } : {}),
  };
}

/** On this machine: what hosts.ts calls local, less the reserved test names (*.test, *.local) docs use for an API. */
function onThisMachine(host: string): boolean {
  return isLocalHost(host) && !/\.(test|local)$/.test(hostName(host));
}

function endpointOfRef(ref: EndpointRef): DocumentedEndpoint | undefined {
  const verb = asVerb(ref.method);
  const clean = cleanPath(unifyHoles(ref.path));
  if (!verb || !clean) return undefined;
  return {
    verb,
    path: clean.path,
    shape: routeShape(verb, clean.path),
    query: clean.query.filter((name) => !AUTH_PARAMS.test(name)).sort(),
    body: [],
    file: ref.file,
    line: ref.line,
    snippet: `${verb} ${ref.path}`,
    notation: "verb-path",
    context: ref.source === "prose" ? "prose" : "heading",
  };
}

/**
 * endpoints: one per WireCall in a block with hostClass api or unknown (notation "curl", context "code"), and one
 * per EndpointRef (notation "verb-path"; context "prose" for prose, else "heading"). Calls to this machine (loopback
 * and private addresses) or to another company's API are left out; a reserved test name (api.acme.test) is kept. Sorted by file, line and shape; duplicates (same shape, line, notation) kept once.
 */
export function toDocsExtraction(model: DocsModel, source: string = model.site.origin): DocsExtraction {
  const endpoints: DocumentedEndpoint[] = [];
  for (const block of model.blocks) {
    if (block.hostClass === "third-party") continue;
    for (const call of block.lowered) {
      if (call.kind !== "wire") continue;
      // hosts.ts files reserved test names (*.test, *.local) under localhost; the routes view keeps them and leaves
      // out only loopback and private addresses, as src/routes/docs.ts did.
      if (block.hostClass === "localhost" && (call.host === undefined || onThisMachine(call.host))) continue;
      const line = (block.anchor.line ?? 1) + block.code.slice(0, call.span.start).split("\n").length - 1;
      const endpoint = endpointOfCall(call, block.anchor.page, line, block.code, block.anchor.headingPath.at(-1));
      if (endpoint) endpoints.push(endpoint);
    }
  }
  for (const ref of model.endpoints) {
    const endpoint = endpointOfRef(ref);
    if (endpoint) endpoints.push(endpoint);
  }
  const seen = new Set<string>();
  const unique = endpoints.filter((endpoint) => {
    const key = `${endpoint.file}|${endpoint.shape}|${endpoint.line}|${endpoint.notation}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  unique.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || a.shape.localeCompare(b.shape)));
  const hosts = [...new Set(unique.map((endpoint) => endpoint.host).filter((host): host is string => host !== undefined).map(hostName))].sort();
  const notes = model.site.complete ? [] : [`the docs crawl stopped early (${model.site.stoppedBy ?? "a limit"}); endpoints on pages after that point were not read`];
  return { source, filesRead: model.stats.pages, endpoints: unique, hosts, notes };
}

/** The extractDocs budget: fleet-report/FR-11 allows 60 s per org. */
export const ROUTES_VIEW_BUDGET = { maxPages: 300, wallMs: 45_000 } as const;
const MAX_PAGE_BYTES = 2 * 1024 * 1024;

/** A PageFetcher over an injected FetchLike (tests, and the fleet's transport). Sequential, one host, no cache. */
function fetchLikeFetcher(fetchImpl: FetchLike, deadline: number): PageFetcher {
  const stats = { requests: 0, notModified: 0, bytes: 0, failed: 0, perHostPeak: 1 };
  return {
    async get(url, options = {}) {
      if (Date.now() > deadline) return { url, failed: "wall budget spent" };
      stats.requests += 1;
      try {
        const response = await fetchImpl(url, { headers: { accept: options.accept ?? "text/html, text/markdown, text/plain;q=0.9, */*;q=0.5", "user-agent": "lockstep-fleet (read-only docs fetch)" }, signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())) });
        const buffer = new Uint8Array(await response.arrayBuffer());
        const capped = buffer.subarray(0, options.maxBytes ?? MAX_PAGE_BYTES);
        stats.bytes += capped.byteLength;
        const text = new TextDecoder().decode(capped);
        const fetched: FetchedText = { url, status: response.status, contentType: response.headers?.get("content-type") ?? "", text, fromCache: false, bytes: capped.byteLength };
        if (!response.ok) stats.failed += 1;
        return fetched;
      } catch (error) {
        stats.failed += 1;
        return { url, failed: error instanceof Error ? error.message : String(error) };
      }
    },
    stats: () => ({ ...stats }),
  };
}

/**
 * Same signature as src/routes/docs.ts extractDocs. A folder or file is read as a local site. A URL is one page
 * and one GET within 45 s: with a FetchLike (tests, the fleet) the fetcher is built on it, without one on a
 * default runtime context (no environment, no credentials, read-only policy).
 */
export async function extractDocs(source: string, fetchImpl?: FetchLike): Promise<DocsExtraction> {
  if (/^https?:\/\//i.test(source)) {
    // A URL is one page and one GET, as the v1 reader did: callers (org probe, fleet, recover) name the page
    // they mean, and a refused or failed request is an error with its reason, never an empty result.
    const deadline = Date.now() + ROUTES_VIEW_BUDGET.wallMs;
    const fetcher = fetchImpl
      ? fetchLikeFetcher(fetchImpl, deadline)
      : (() => {
          const ctx = createRuntimeContext({ processEnv: {} });
          return createPageFetcher(ctx, memoryFactStore(() => ctx.now()), crawlBudget(ROUTES_VIEW_BUDGET));
        })();
    const page = await fetcher.get(source, { accept: "text/html, text/markdown, text/plain;q=0.9, */*;q=0.5" });
    if ("failed" in page) {
      // The policy fetch writes "<kind>: <detail>"; every kind but a timeout or a network error is a refusal.
      const refused = !/^(timeout|network)\b/i.test(page.failed);
      throw new Error(`docs: ${source} ${refused ? "refused: " : ""}${page.failed}`);
    }
    if (page.status < 200 || page.status >= 300) throw new Error(`docs: ${source} answered HTTP ${page.status}`);
    const endpoints = extractDocsText(page.text, source);
    const hosts = [...new Set(endpoints.map((endpoint) => endpoint.host).filter((host): host is string => host !== undefined))].sort();
    const notes = ["Docs were read from one page with one GET. Pages that load their content with JavaScript, or docs split over many pages, are only partly seen; pass a folder of saved pages or Markdown for full coverage."];
    return { source, filesRead: 1, endpoints, hosts, notes };
  }
  if (!existsSync(source)) throw new Error(`docs: ${source} does not exist`);
  // The v1 extension set: Markdown, MDX and HTML, and the plain-text formats (.txt, .rst, .adoc) v1 also read.
  const endpoints: DocumentedEndpoint[] = [];
  let filesRead = 0;
  for (const file of readLocalDocs(source, { plainText: LEGACY_TEXT_EXTENSIONS })) {
    filesRead += 1;
    endpoints.push(...extractDocsText(file.text, file.file));
  }
  const hosts = [...new Set(endpoints.map((endpoint) => endpoint.host).filter((host): host is string => host !== undefined))].sort();
  return { source, filesRead, endpoints, hosts, notes: [] };
}
