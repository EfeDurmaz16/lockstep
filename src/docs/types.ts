// The docs model: what a docs site is made of once it is read (pages, code blocks, tab groups, example
// groups bound to operations) and how each block was lowered to a plain description of the request it
// sends. Types only, plus docValueToJson. Design PR 9 section 3.4. Stage D1 builds the model (model.ts),
// the adapters fill the raw form (adapters/types.ts), the judges read it (judge/types.ts).
import type { OperationKey } from "../match/key.js";
import type { LanguageId } from "../lang.js";
import type { Digest, Dialect } from "../source/document.js";
import type { JsonValue } from "../source/json.js";
import type { Confidence } from "../findings/types.js";

export type Platform = "mintlify" | "fern" | "readme" | "docusaurus" | "redoc" | "markdoc" | "generic";
/** How one page's text was obtained. A page may have several. */
export type Rendition = "llms-full" | "md-twin" | "accept-md" | "html" | "local-file" | "spec-samples";
export type PageKind = "reference-generated" | "reference-hand" | "guide" | "changelog" | "other";

export interface PageRef {
  /** Canonical; for a local site, the path relative to the root. */
  url: string;
  kind: PageKind;
  /** URL of the markdown twin when one answered. */
  mdTwin?: string;
  /** Of the rendition that was extracted. */
  hash?: Digest;
  foundBy: Array<"llms" | "llms-full" | "sitemap" | "link-walk" | "local" | "user">;
}

export interface SpecLink {
  url: string;
  foundBy: "llms" | "html-index" | "redoc-spec-url" | "scalar-data-url" | "swagger-ui" | "page-link" | "user";
  /** Decided from the bytes, never from the extension: a ".json" URL may be an HTML index (Brevo). */
  sniffed: "openapi" | "swagger" | "html-index" | "not-a-spec";
  dialect?: Dialect;
  sha256?: Digest;
  operations?: number;
  title?: string;
  version?: string;
}

export interface CrawlBudget {
  /** Default 2,000; --max-pages raises it to at most 10,000. */
  maxPages: number;
  /** Default 400 MiB for the run. */
  maxBytes: number;
  /** Default 1,200,000. */
  wallMs: number;
  /** Default 4, never above 4. */
  perHostConcurrency: number;
  /** Default 0; robots Crawl-delay overrides it upward. */
  minIntervalMs: number;
  /** A stored page younger than this is used with no request (a warm run). Default 0: every page is revalidated. */
  reuseFreshMs?: number;
}

export interface SiteManifest {
  schema: "lockstep.site/v1";
  origin: string;
  /** Path prefix the crawl stays under. */
  scope: string;
  platform: Platform;
  /** What made detectPlatform decide. */
  fingerprint: string[];
  robots: { fetched: boolean; crawlDelayMs?: number; disallowed: number };
  llms: { index?: string; nested: string[]; full?: { url: string; pages: number } };
  sitemaps: string[];
  specs: SpecLink[];
  pages: PageRef[];
  budget: CrawlBudget;
  skipped: Array<{ url: string; reason: "robots" | "out-of-scope" | "budget" | "not-html-or-markdown" | "fetch-failed"; detail?: string }>;
  complete: boolean;
  stoppedBy?: "pages" | "bytes" | "wall" | "rate-limit" | "network";
}

export interface Anchor {
  /** PageRef.url */
  page: string;
  headingPath: string[];
  /** Index of the block under its heading path, counted per tab label. Stable when lines move. */
  ordinal: number;
  tab?: { group: string; label: string; flavor?: string };
  /** 1-based, in the rendition; for people, never for identity. */
  line?: number;
  rendition: Rendition;
}

/** PLAN fixes api, install, app-code, response-sample. "other" is config, plain text and output that is not a response. */
export type BlockKind = "api" | "install" | "app-code" | "response-sample" | "other";
/** PLAN fixes api, localhost, third-party. "unknown" is a host that cannot be classified because no API host is known. */
export type HostClass = "api" | "localhost" | "third-party" | "unknown";
export interface Hole {
  raw: string;
  kind: "credential" | "id" | "value" | "host";
  name?: string;
  start: number;
  end: number;
}

/** A JSON value in which a hole stands where a placeholder was. Tagged, so a real key named "hole" cannot be confused with one. */
export type DocValue =
  | { t: "lit"; v: string | number | boolean | null }
  /** Index into DocBlock.holes. */
  | { t: "hole"; hole: number }
  | { t: "arr"; items: DocValue[] }
  | { t: "obj"; fields: Array<[key: string, value: DocValue]> };

/** A JSON value as a DocValue with no holes. Hole finding is holes.ts' job, on the lowered value. */
export function docValueFromJson(value: JsonValue): DocValue {
  if (value === null || typeof value !== "object") return { t: "lit", v: value };
  if (Array.isArray(value)) return { t: "arr", items: value.map(docValueFromJson) };
  return { t: "obj", fields: Object.entries(value).map(([key, field]) => [key, docValueFromJson(field)]) };
}

/**
 * The JSON value a DocValue stands for once its holes are filled. Undefined when any hole inside it has no
 * value: a partly filled request is not a request the docs show, so it is never built. Object keys keep their
 * written order; a key written twice keeps the last value, as JSON.parse does.
 */
export function docValueToJson(value: DocValue, fill: (hole: number) => JsonValue | undefined): JsonValue | undefined {
  switch (value.t) {
    case "lit":
      return value.v;
    case "hole":
      return fill(value.hole);
    case "arr": {
      const items: JsonValue[] = [];
      for (const item of value.items) {
        const json = docValueToJson(item, fill);
        if (json === undefined) return undefined;
        items.push(json);
      }
      return items;
    }
    case "obj": {
      const out: { [key: string]: JsonValue } = {};
      for (const [key, field] of value.fields) {
        const json = docValueToJson(field, fill);
        if (json === undefined) return undefined;
        // defineProperty, so a key named "__proto__" is an own field and not the prototype.
        Object.defineProperty(out, key, { value: json, enumerable: true, writable: true, configurable: true });
      }
      return out;
    }
  }
}

export interface Span {
  start: number;
  end: number;
}

export interface WireCall {
  kind: "wire";
  method: string;
  host?: string;
  path: string;
  query: Array<[name: string, value: DocValue]>;
  headers: Array<[name: string, value: DocValue]>;
  body?: { encoding: "json" | "form" | "multipart" | "text"; value: DocValue; fields: string[] };
  /** Set when the request has a body the docs do not show (curl -d @file, a heredoc on stdin): only the route
   *  and the parameters are judged, never the body or its content type. */
  bodyUnread?: string;
  /** "curl", "http", "script" (fetch or requests inside a script), or "reader:<template id>". */
  via: string;
  /** Response fields the block reads from this call's JSON body (lower/reads.ts), judged like a response sample. */
  responseReads?: string[][];
  span: Span;
}

export interface SdkCall {
  kind: "sdk";
  language: LanguageId;
  /** The import the client came from. */
  package: string;
  /** ["emails", "send"] */
  chain: string[];
  args: DocValue[];
  /** Keyword arguments, or the keys of a single object argument. */
  named: Record<string, DocValue>;
  resolved?: { callPath: string; operation?: OperationKey; requestFact?: string };
  /** The call passes a spread (`**params`, `*args`, `...rest`) whose keys were not read: no argument is missing. */
  spread?: boolean;
  /** Response fields the block reads from the value this call returned (lower/reads.ts). */
  responseReads?: string[][];
  span: Span;
}

export interface CliCall {
  kind: "cli";
  bin: string;
  command: string[];
  flags: Array<[name: string, value: DocValue | true]>;
  positionals: DocValue[];
  resolved?: { entry: string; operation?: OperationKey };
  span: Span;
}

export interface ResponseSample {
  kind: "response";
  status?: number;
  value: DocValue;
  /** Holds "..." or a comment: fields may be missing on purpose. */
  partial: boolean;
  span: Span;
}

export type NotLoweredReason = "language-out-of-scope" | "no-reader-matched" | "parse-failed" | "no-call-found" | "fragment-too-small";
export interface NotLowered {
  kind: "none";
  reason: NotLoweredReason;
  detail: string;
}
export type Lowered = WireCall | SdkCall | CliCall | ResponseSample | NotLowered;

/**
 * What the author of a block asks of the judges (design 3.6). Declared here because DocBlock carries it;
 * fence.ts (stage D1) implements parseFenceContract over this type and re-exports it.
 */
export interface FenceContract {
  /** auto: the judges decide. static: never run. compile, run: the author asks for it. skip: not judged, counted as skipped by contract. */
  check: "auto" | "static" | "compile" | "run" | "skip";
  /** The example is meant to fail. A failure that matches is "ok"; a pass is a finding. */
  expect?: { fails?: true; status?: number; error?: string };
  operation?: OperationKey;
  /** Blocks of one session share imports and setup. */
  session?: string;
  output?: "exact" | "shape" | "ellipsis";
  /** Keys that were not understood: reported once per page at severity info. */
  unknownKeys: string[];
  source: "info-string" | "comment" | "foreign" | "title-marker" | "default";
}

export interface DocBlock {
  /** "db_" + first 16 hex of sha256 over [page, headingPath, tab label, flavor, ordinal]. No line, no code text. */
  id: string;
  /** "<file or url>:<line>": the v1 id, kept for the report (section 3.9). */
  legacyId: string;
  anchor: Anchor;
  /** The fence token as written, lower case ("bash", "ts", "node"). */
  lang: string;
  language?: LanguageId;
  syntax: "curl" | "http" | "shell" | "json" | "code" | "text";
  title?: string;
  code: string;
  kind: BlockKind;
  hostClass: HostClass;
  holes: Hole[];
  /** PLAN writes one lowered value; a script may hold several calls, so this is a list. Never empty: an unreadable block holds one NotLowered. */
  lowered: Lowered[];
  contract: FenceContract;
}

export interface TabGroup {
  id: string;
  page: string;
  headingPath: string[];
  blocks: DocBlock[];
  source: "platform-tabs" | "code-group" | "adjacent-fences" | "spec-samples" | "single";
  /** The operation the platform binds the group to, as the page states it (adapters RawGroup.operation). */
  operation?: OperationKey;
}

export interface BindingEvidence {
  by: "frontmatter" | "x-codeSamples" | "sdk-resolved" | "cli-resolved" | "url" | "tab-group" | "heading" | "prose-verb" | "adjacency";
  confidence: Confidence;
  detail?: string;
}

export interface ExampleGroup {
  id: string;
  /** How the adapter grouped the blocks (TabGroup.source); absent on groups built by hand. */
  source?: TabGroup["source"];
  operation?: OperationKey;
  binding: BindingEvidence[];
  requests: DocBlock[];
  responses: DocBlock[];
  /** False when the best binding evidence is "prose-verb" or "adjacency" alone. Findings on such a group are capped at low. */
  canGate: boolean;
}

/** Moved unchanged from v1 docs-check types.ts: parameter rows and endpoint mentions outside code. */
export interface EndpointRef {
  method: string;
  path: string;
  file: string;
  line: number;
  /** page-data: the platform's own page data names the operation (a ReadMe ssr-props api, a Fern endpoint island). */
  source: "frontmatter" | "page-data" | "heading" | "prose";
}
export interface ParamDoc {
  file: string;
  line: number;
  name: string;
  location?: "path" | "query" | "header" | "body" | "response";
  required?: boolean;
  type?: string;
  nested: boolean;
  style: "table" | "component" | "bold" | "list";
  endpoint?: EndpointRef;
  description?: string;
}

export interface DocsModel {
  schema: "lockstep.docs-model/v1";
  site: SiteManifest;
  groups: ExampleGroup[];
  /** Every block, in page order, including blocks in no group. */
  blocks: DocBlock[];
  params: ParamDoc[];
  endpoints: EndpointRef[];
  /** Per page: blocks extracted, the platform's own count when it has one, and whether the count check passed. */
  extraction: Array<{ page: string; adapter: Platform; blocks: number; platformCount?: number; ok: boolean; note?: string }>;
  apiHosts: string[];
  /** "<spec template> {<param>}" slots the site's request examples fill with an id (bind.ts idSlotsOf). */
  idSlots?: string[];
  stats: { pages: number; blocks: number; apiRelevant: number; lowered: number; outOfScopeLanguage: number; ms: number };
}
