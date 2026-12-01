// The routes view of a docs site (design PR 9 section 5, step M6): the DocsExtraction shape that routes/fleet.ts,
// routes/command.ts, recover/command.ts, read/reference.ts and PR 2's probe consume. src/routes/docs.ts is a shim
// over this file. extractDocs reads a local site through the site layer, or one page through the policy fetcher,
// and takes endpoints with extractDocsText: verb-and-path mentions and curl samples, with where each sat (code,
// heading, table, list, block, prose). Markdown and plain text are read as text; HTML is read through parse5
// (docs/adapters/html.ts, the one HTML reader: DECISIONS.md 2026-12-01). The one converter from a DocsModel to
// endpoint rows is triangulate/consensus.ts referenceFromDocsModel.
import { existsSync } from "node:fs";
import { asVerb, cleanPath, routeShape, unifyHoles, type HttpVerb } from "../../match/route.js";
import { memoryFactStore } from "../../org/store.js";
import type { FetchLike } from "../../routes/registry.js";
import { createRuntimeContext } from "../../runtime/context.js";
import { createPageFetcher, crawlBudget, type FetchedText, type PageFetcher } from "../site/fetcher.js";
import { LEGACY_TEXT_EXTENSIONS, readLocalDocs } from "../site/local.js";
import { elements, htmlParserReady, parseHtml, type HtmlElement, type HtmlNode, type HtmlPage } from "../adapters/html.js";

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
  await htmlParserReady();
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

// ---------------------------------------------------------------- the endpoint reader

const AUTH_PARAMS = /^(api_?key|key|token|access_?token|auth|signature|sig)$/i;
const CURL_START = /\bcurl\s+-|\bcurl\s+["']?https?:/g;
const VERB_PATH = /(?<![A-Za-z_-])(GET|POST|PUT|PATCH|DELETE|HEAD)[ \t`*|:]+((?:https?:\/\/[^\s"'`<>|)]+)|(?:\/[A-Za-z0-9_{}:<>[\].~%-]+)+\/?(?:\?[^\s"'`<>|)]*)?)/g;

/** A path segment that is an example value rather than a name: 123, 0196f1f4cd4d79b2, 231456789, a UUID. */
function isExampleValue(segment: string, previous: string | undefined): boolean {
  if (/^\{.*\}$/.test(segment)) return false;
  // Any number is an example id (/users/123), except a version right after api (/rest/api/2/issue).
  if (/^\d+$/.test(segment)) return !/^(api|rest|version|v)$/i.test(previous ?? "");
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(segment)) return true;
  if (/^[0-9a-f]{16,}$/i.test(segment) && /\d/.test(segment)) return true;
  return segment.length >= 20 && /\d/.test(segment) && /^[A-Za-z0-9_-]+$/.test(segment);
}

function normalizeDocPath(raw: string): { path: string; query: string[]; host?: string } | undefined {
  let text = raw.replace(/[.,;:)\]]+$/, "");
  let host: string | undefined;
  const url = /^https?:\/\/([^/?#]+)(.*)$/i.exec(text);
  if (url) {
    host = url[1]!.toLowerCase();
    text = url[2] || "/";
  }
  text = unifyHoles(text.replace(/#.*$/, ""));
  const cleaned = cleanPath(text);
  if (!cleaned || cleaned.kind !== "absolute") return undefined;
  const path = cleaned.path
    .split("/")
    .map((segment, index, all) => (isExampleValue(segment, all[index - 1]) ? "{id}" : segment))
    .join("/");
  return { path, query: cleaned.query.filter((name) => !AUTH_PARAMS.test(name)), ...(host ? { host } : {}) };
}

function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let index = 0; index < offset && index < text.length; index += 1) if (text.charCodeAt(index) === 10) line += 1;
  return line;
}

function bodyKeys(data: string): string[] {
  const trimmed = data.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? Object.keys(parsed) : [];
    } catch {
      return [...trimmed.matchAll(/"([A-Za-z_][A-Za-z0-9_]*)"\s*:/g)].map((match) => match[1]!);
    }
  }
  return trimmed
    .split("&")
    .map((pair) => pair.split("=")[0] ?? "")
    .map((key) => key.replace(/\[.*$/, ""))
    .filter((key) => /^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key) && !AUTH_PARAMS.test(key));
}

function parseCurl(command: string): { verb: HttpVerb; url: string; body: string[] } | undefined {
  const flat = command.replace(/\\\r?\n/g, " ").replace(/\s+/g, " ");
  // The request URL is the one outside any data flag: -d "webhookURL=http://..." is a value, not the target.
  const withoutData = flat.replace(/(?:^|\s)(-d|--data(?:-raw|-binary|-urlencode)?|-F|--form|-H|--header)[=\s]+(?:"(?:[^"\\]|\\.)*"|'[^']*'|\S+)/g, " ");
  const url = /https?:\/\/[^\s"'`<>]+/.exec(withoutData)?.[0];
  if (!url) return undefined;
  const explicit = /(?:^|\s)(?:-X\s*|--request[=\s]+)["']?([A-Za-z]+)/.exec(flat)?.[1];
  const body: string[] = [];
  let hasData = false;
  for (const match of flat.matchAll(/(?:^|\s)(-d|--data(?:-raw|-binary|-urlencode)?|-F|--form)[=\s]+(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+))/g)) {
    hasData = true;
    body.push(...bodyKeys((match[2] ?? match[3] ?? match[4] ?? "").replace(/\\"/g, '"')));
  }
  let verb = asVerb(explicit);
  if (!verb) verb = /(?:^|\s)(-G|--get)(\s|$)/.test(flat) ? "GET" : hasData ? "POST" : /(?:^|\s)(-I|--head)(\s|$)/.test(flat) ? "HEAD" : "GET";
  return { verb, url, body: [...new Set(body)] };
}

/** Where a curl command that starts at `start` ends: an unescaped newline, a Markdown fence, or 4000 characters. */
function curlEnd(text: string, start: number, limit = text.length): number {
  let end = start;
  while (end < limit) {
    const ch = text[end]!;
    if (ch === "\n" && text[end - 1] !== "\\" && !(text[end - 1] === "\r" && text[end - 2] === "\\")) break;
    if (text.startsWith("```", end)) break;
    end += 1;
    if (end - start > 4000) break;
  }
  return end;
}

type Add = (endpoint: DocumentedEndpoint) => void;

function addCurl(add: Add, command: string, file: string, line: number, anchor: string | undefined): void {
  const parsed = parseCurl(command);
  if (!parsed) return;
  const normal = normalizeDocPath(parsed.url);
  if (!normal) return;
  add({
    verb: parsed.verb,
    path: normal.path,
    shape: routeShape(parsed.verb, normal.path),
    query: normal.query,
    body: parsed.body,
    file,
    line,
    snippet: redactSecrets(command.replace(/\s+/g, " ").trim()).slice(0, 200),
    notation: "curl",
    context: "code",
    ...(anchor ? { anchor } : {}),
    ...(normal.host ? { host: normal.host } : {}),
  });
}

function addVerbPath(add: Add, match: RegExpMatchArray, file: string, line: number, where: { context: DocContext; anchor?: string }): void {
  const verb = asVerb(match[1]);
  if (!verb) return;
  const normal = normalizeDocPath(match[2]!.replace(/[`*]+$/, ""));
  if (!normal) return;
  add({
    verb,
    path: normal.path,
    shape: routeShape(verb, normal.path),
    query: normal.query,
    body: [],
    file,
    line,
    snippet: redactSecrets(match[0].replace(/\s+/g, " ").trim()).slice(0, 200),
    notation: "verb-path",
    context: where.context,
    ...(where.anchor ? { anchor: where.anchor } : {}),
    ...(normal.host ? { host: normal.host } : {}),
  });
}

/** Extract documented endpoints from one document's text. HTML goes through parse5 (await htmlParserReady() first, as extractDocs does); anything else is read as text. */
export function extractDocsText(text: string, file: string): DocumentedEndpoint[] {
  const isHtml = /\.html?$/i.test(file) || /^\s*<(!doctype|html)/i.test(text) || /<\/(code|pre|script|div)>/i.test(text);
  const out: DocumentedEndpoint[] = [];
  const seen = new Set<string>();
  const add: Add = (endpoint) => {
    const key = `${endpoint.shape}|${endpoint.line}|${endpoint.notation}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(endpoint);
  };
  if (isHtml) readHtmlEndpoints(text, file, add);
  else readTextEndpoints(text, file, add);
  return out.sort((a, b) => a.line - b.line || a.shape.localeCompare(b.shape));
}

function readTextEndpoints(text: string, file: string, add: Add): void {
  for (const match of text.matchAll(CURL_START)) {
    const start = match.index;
    addCurl(add, text.slice(start, curlEnd(text, start)), file, lineAt(text, start), undefined);
  }
  const fences = fencedLines(text);
  for (const match of text.matchAll(VERB_PATH)) {
    addVerbPath(add, match, file, lineAt(text, match.index), { context: markdownContext(text, match.index, match[0], fences) });
  }
}

/** Line numbers (1-based) that sit inside a fenced code block. */
function fencedLines(text: string): Set<number> {
  const inside = new Set<number>();
  let open = false;
  text.split("\n").forEach((line, index) => {
    if (/^\s{0,3}(```|~~~)/.test(line)) {
      inside.add(index + 1);
      open = !open;
    } else if (open) inside.add(index + 1);
  });
  return inside;
}

/** Text before the match on its line, with list, quote and emphasis markers removed, is empty: the line starts with the endpoint. */
function startsLine(before: string): boolean {
  return before.replace(/^\s*(?:>\s*)*(?:[-*+]|\d+[.)])?\s*(?:\*\*|__|\*|_)?\s*$/, "") === "";
}

function markdownContext(text: string, offset: number, matched: string, fences: Set<number>): DocContext {
  const lineStart = text.lastIndexOf("\n", offset - 1) + 1;
  const lineEnd = text.indexOf("\n", offset);
  const line = text.slice(lineStart, lineEnd === -1 ? undefined : lineEnd);
  const before = text.slice(lineStart, offset);
  if (fences.has(lineAt(text, offset)) || /^( {4}|\t)/.test(line)) return "code";
  if ((before.match(/`/g)?.length ?? 0) % 2 === 1 || matched.includes("`")) return "code";
  if (/^\s{0,3}#{1,6}\s/.test(line)) return "heading";
  if (/^\s*\|/.test(line)) return "table";
  if (startsLine(before)) return /^\s*(?:[-*+]|\d+[.)])\s/.test(line) ? "list" : "block";
  return "prose";
}

// ---------------------------------------------------------------- HTML, through parse5

/** Elements whose text parse5 keeps raw: their text is parsed again as HTML, so a sample in a template is read. */
const RAW_HOST = /^(script|noscript)$/;
const CODE_TAG = /^(code|pre|kbd|tt|samp)$/;
const CURL_CONTAINER = /^(code|pre)$/;
const TEXT_BLOCK = /^(p|li|dd|blockquote)$/;
/** Elements that start a new line where they open and close: a line of a highlighted block is often one of these. */
const LINE_BREAKING = /^(br|div|p|li|tr|table|ul|ol|dl|dt|dd|pre|blockquote|h[1-6]|section|article|header|footer)$/;
const ENTITY_AT = /&(?:#[xX][0-9a-fA-F]+|#[0-9]+|[A-Za-z][A-Za-z0-9]*);?/y;

/**
 * For each character of `decoded` (a text node as parse5 gives it), its offset in `raw` (the node's source).
 * parse5 decodes entities, turns CRLF into LF and drops the newline after `<pre>`; the walk steps over each.
 */
function alignOffsets(decoded: string, raw: string): Int32Array {
  const map = new Int32Array(decoded.length + 1);
  let i = 0;
  let j = 0;
  while (i < decoded.length) {
    const at = Math.min(j, raw.length);
    if (j < raw.length && raw[j] !== decoded[i]) {
      if (raw[j] === "\r" && raw[j + 1] === "\n") {
        j += 1;
        continue;
      }
      if (raw[j] === "\n" && decoded[i] !== "\n") {
        j += 1;
        continue;
      }
    }
    if (raw[j] === "&") {
      ENTITY_AT.lastIndex = j;
      const entity = ENTITY_AT.exec(raw)?.[0];
      if (entity && entity.length > 1 && !decoded.startsWith(entity, i)) {
        const width = (decoded.codePointAt(i) ?? 0) > 0xffff ? 2 : 1;
        for (let k = 0; k < width && i < decoded.length; k += 1) map[i++] = at;
        j += entity.length;
        continue;
      }
    }
    map[i++] = at;
    j += 1;
  }
  map[decoded.length] = Math.min(j, raw.length);
  return map;
}

/** One text node of the page in document order: its decoded text, the elements around it, and its page offsets. */
interface Piece {
  text: string;
  /** Innermost first, through the script or noscript element a re-parsed text sat in. */
  ancestors: HtmlElement[];
  /** Inside a script element: read for curl samples only, as v1 blanked scripts before reading verbs. */
  inScript: boolean;
  /** A `<br>` or a block element stood between this piece and the one before it. */
  breakBefore: boolean;
  /** Offset in the page of character `index` of `text`. */
  pageOffset(index: number): number;
}

/** An attribute value that holds a curl sample (island props, copy buttons), with the page offset of its element. */
interface AttributeSample {
  value: string;
  offset: number;
}

function htmlPieces(page: HtmlPage): { pieces: Piece[]; attributes: AttributeSample[] } {
  const pieces: Piece[] = [];
  const attributes: AttributeSample[] = [];
  let breakBefore = false;
  const walk = (element: HtmlElement, source: string, ancestors: HtmlElement[], inScript: boolean, toPage: (offset: number) => number): void => {
    for (const node of element.children as HtmlNode[]) {
      if (node.kind === "element") {
        for (const value of Object.values(node.attrs)) if (value.includes("curl")) attributes.push({ value, offset: toPage(node.start) });
        const block = LINE_BREAKING.test(node.tag);
        if (block) breakBefore = true;
        walk(node, source, [node, ...ancestors], inScript, toPage);
        if (block) breakBefore = true;
        continue;
      }
      let map: Int32Array | undefined;
      const local = (index: number): number => node.start + (map ??= alignOffsets(node.text, source.slice(node.start, node.end)))[Math.min(index, node.text.length)]!;
      if (RAW_HOST.test(element.tag)) {
        // A script or noscript holds raw text: parse it as HTML and read its text nodes in place.
        const inner = parseHtml(node.text);
        walk(inner.root, node.text, ancestors, inScript || element.tag === "script", (offset) => toPage(local(offset)));
        continue;
      }
      pieces.push({ text: node.text, ancestors, inScript, breakBefore, pageOffset: (index) => toPage(local(index)) });
      breakBefore = false;
    }
  };
  walk(page.root, page.text, [], false, (offset) => offset);
  return { pieces, attributes };
}

/**
 * The nearest preceding heading or id at each page offset. An element with an id names the text after its start
 * tag; a heading names the text after its end tag, by its id or its words. Script ids count only for curl
 * samples, as v1 blanked scripts before reading verbs.
 */
function anchorsOf(page: HtmlPage, withScripts: boolean): (offset: number) => string | undefined {
  const events: Array<{ at: number; value: (previous: string | undefined) => string | undefined }> = [];
  for (const element of elements(page.root)) {
    if (element.tag === "script" && !withScripts) continue;
    const id = element.attrs.id;
    if (/^h[1-6]$/.test(element.tag)) {
      const heading = allText(element).replace(/\s+/g, " ").trim();
      const named = id ? `#${id}` : heading ? `"${heading.slice(0, 80)}"` : undefined;
      events.push({ at: Math.max(element.start, element.end - 1), value: (previous) => named ?? previous });
    } else if (id) events.push({ at: element.start, value: () => `#${id}` });
  }
  events.sort((a, b) => a.at - b.at);
  const offsets: number[] = [];
  const anchors: Array<string | undefined> = [];
  let anchor: string | undefined;
  for (const event of events) {
    anchor = event.value(anchor);
    offsets.push(event.at);
    anchors.push(anchor);
  }
  return (offset) => {
    let lo = 0;
    let hi = offsets.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (offsets[mid]! < offset) lo = mid + 1;
      else hi = mid;
    }
    return lo === 0 ? undefined : anchors[lo - 1];
  };
}

/** Every text node under an element, joined by spaces where tags were. */
function allText(element: HtmlElement): string {
  const parts: string[] = [];
  const visit = (node: HtmlNode): void => {
    if (node.kind === "text") parts.push(node.text);
    else for (const child of node.children) visit(child);
  };
  visit(element);
  return parts.join(" ");
}

function codeOf(piece: Piece): HtmlElement | undefined {
  return piece.ancestors.find((element) => CURL_CONTAINER.test(element.tag));
}

/**
 * Pieces joined as a reader sees them, with the start of each piece in the joined text. Inside one code or pre
 * element highlighter spans join with nothing and a line break with a newline; anywhere else a tag is a space.
 */
function joinPieces(pieces: Piece[]): { text: string; starts: number[] } {
  const starts: number[] = [];
  let text = "";
  let previous: Piece | undefined;
  for (const piece of pieces) {
    if (previous) {
      const code = codeOf(piece);
      text += code && code === codeOf(previous) ? (piece.breakBefore ? "\n" : "") : " ";
    }
    starts.push(text.length);
    text += piece.text;
    previous = piece;
  }
  return { text, starts };
}

function pieceIndexAt(starts: number[], index: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid]! <= index) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function readHtmlEndpoints(text: string, file: string, add: Add): void {
  const page = parseHtml(text);
  const { pieces, attributes } = htmlPieces(page);

  // curl samples, scripts and attribute values included (a sample inside <script type="text/template"> or in an
  // island's props counts). A command ends at its code or pre element, at the end of its script, or where it ends in text.
  const curlAnchor = anchorsOf(page, true);
  const containerOf = (piece: Piece): HtmlElement | undefined => piece.ancestors.find((element) => CURL_CONTAINER.test(element.tag) || RAW_HOST.test(element.tag));
  for (let first = 0; first < pieces.length; ) {
    const container = containerOf(pieces[first]!);
    let last = first + 1;
    while (last < pieces.length && containerOf(pieces[last]!) === container) last += 1;
    const run = pieces.slice(first, last);
    first = last;
    const joined = joinPieces(run);
    if (!joined.text.includes("curl")) continue;
    for (const match of joined.text.matchAll(CURL_START)) {
      const piece = pieceIndexAt(joined.starts, match.index);
      const offset = run[piece]!.pageOffset(match.index - joined.starts[piece]!);
      addCurl(add, joined.text.slice(match.index, curlEnd(joined.text, match.index)), file, page.lineAt(offset), curlAnchor(offset));
    }
  }
  for (const attribute of attributes) {
    for (const match of attribute.value.matchAll(CURL_START)) {
      const line = page.lineAt(attribute.offset) + lineAt(attribute.value, match.index) - 1;
      addCurl(add, attribute.value.slice(match.index, curlEnd(attribute.value, match.index)), file, line, curlAnchor(attribute.offset));
    }
  }

  // Verb and path mentions, outside scripts, with where each sat.
  const visible = pieces.filter((piece) => !piece.inScript);
  const joined = joinPieces(visible);
  const verbAnchor = anchorsOf(page, false);
  for (const match of joined.text.matchAll(VERB_PATH)) {
    const index = pieceIndexAt(joined.starts, match.index);
    const piece = visible[index]!;
    const offset = piece.pageOffset(match.index - joined.starts[index]!);
    const anchor = verbAnchor(offset);
    addVerbPath(add, match, file, page.lineAt(offset), { context: htmlContext(visible, joined, index, match.index), ...(anchor ? { anchor } : {}) });
  }
}

/** Where a verb-path mention sat, from the elements around it. Text before it in its paragraph or list item makes it prose. */
function htmlContext(pieces: Piece[], joined: { text: string; starts: number[] }, index: number, at: number): DocContext {
  const ancestors = pieces[index]!.ancestors;
  const inside = (pattern: RegExp): boolean => ancestors.some((element) => pattern.test(element.tag));
  if (inside(CODE_TAG)) return "code";
  if (inside(/^h[1-6]$/)) return "heading";
  if (inside(/^(td|th)$/)) return "table";
  const block = ancestors.find((element) => TEXT_BLOCK.test(element.tag));
  if (block) {
    let first = index;
    while (first > 0 && pieces[first - 1]!.ancestors.includes(block)) first -= 1;
    if (/[A-Za-z]/.test(joined.text.slice(joined.starts[first]!, at))) return "prose";
  }
  return inside(/^(li|dd)$/) ? "list" : "block";
}
