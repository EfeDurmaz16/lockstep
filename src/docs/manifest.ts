// The site manifest (design PR 9 section 4.1): probe a docs site once (robots.txt, llms.txt and the
// indexes it nests, llms-full.txt, sitemaps, the start page, spec links), then plan which pages to read,
// what kind each is, and what was skipped and why. streamPages then fetches the planned pages in
// manifest order, a few at a time, so memory holds one page text per slot and not the whole site.
import { contentDigest } from "../source/document.js";
import type { FetchedPage } from "./adapters/types.js";
import { crawlBudget, isCrawlFetcher, isFetchFailure, type FetchedText, type PageFetcher, type Robots } from "./site/fetcher.js";
import { parseLlmsIndex, splitLlmsFull, type LlmsIndex } from "./site/llms.js";
import { detectPlatform, PLATFORM_PROBE_BYTES } from "./site/platform.js";
import { parseRobots, robotsAllows } from "./site/robots.js";
import { sitemapsFromRobots, walkSitemaps } from "./site/sitemap.js";
import { discoverSpecsDetailed, specLinksInHtml, type SpecCandidate } from "./site/specs.js";
import type { CrawlBudget, PageKind, PageRef, Rendition, SiteManifest } from "./types.js";

export interface ManifestOptions {
  budget?: Partial<CrawlBudget>;
  scope?: string;
  userSpecs?: string[];
  offline?: boolean;
}

type Skipped = SiteManifest["skipped"][number];

/** llms.txt files read per site, the top index included, and how deep nesting is followed (design 4.1). */
export const MAX_LLMS_FILES = 20;
export const MAX_LLMS_DEPTH = 2;
/** Page renditions fetched at once by streamPages: the per-host ceiling, so a slot never waits on a page that is not next. */
const STREAM_WINDOW = 4;

const NON_PAGE = /\.(png|jpe?g|gif|svg|webp|ico|pdf|zip|gz|tgz|mp4|mp3|webm|woff2?|ttf|otf|eot|css|js|mjs|map|xml|rss|atom|csv|wasm)$/i;
const SPEC_FILE = /\.(json|ya?ml)$/i;
const MARKDOWN_SUFFIX = /\.(md|mdx)$/i;

const HTML_ACCEPT = "text/html, application/xhtml+xml;q=0.9, */*;q=0.1";
const MARKDOWN_ACCEPT = "text/markdown, text/plain;q=0.9, */*;q=0.1";
const TEXT_ACCEPT = "text/plain, text/markdown;q=0.9, */*;q=0.1";
const XML_ACCEPT = "application/xml, text/xml;q=0.9, */*;q=0.1";

/** The path prefix a crawl from `start` stays under (moved from v1 docs-check source.ts scopeOf). */
export function scopeOf(start: URL): string {
  const path = start.pathname;
  if (path.endsWith("/")) return path;
  const last = path.split("/").pop() ?? "";
  if (/\.(md|mdx|txt|html?)$/i.test(last)) return path.slice(0, path.length - last.length);
  return `${path}/`;
}

export function inScope(url: URL, origin: string, scope: string): boolean {
  if (url.origin !== origin) return false;
  const path = url.pathname;
  return path.startsWith(scope) || `${path}/` === scope;
}

/**
 * The one identity of a page across llms.txt, llms-full.txt and sitemaps: no fragment, no query, no
 * ".md" twin suffix, no trailing slash (except the root).
 */
export function canonicalPageUrl(raw: string | URL): string {
  const url = new URL(typeof raw === "string" ? raw : raw.href);
  url.hash = "";
  url.search = "";
  let path = url.pathname.replace(MARKDOWN_SUFFIX, "");
  if (path.endsWith("/index")) path = path.slice(0, -"index".length);
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  url.pathname = path || "/";
  return url.href;
}

/** The ".md" twin a page most likely has (9 of 10 measured sites serve one). */
export function markdownTwinOf(pageUrl: string): string {
  const url = new URL(pageUrl);
  url.pathname = url.pathname === "/" ? "/index.md" : `${url.pathname.replace(/\/$/, "")}.md`;
  return url.href;
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---/;

/**
 * The kind of a page from its path and, when known, its text. "reference-generated" needs a marker the
 * text carries (Mintlify's `openapi:` frontmatter); the adapters can raise a page to it later (C2).
 */
export function pageKindOf(url: string, text?: string): PageKind {
  let path: string;
  try {
    path = new URL(url, "file:///").pathname.toLowerCase();
  } catch {
    path = url.toLowerCase();
  }
  const segments = path.split("/").filter(Boolean).map((segment) => segment.replace(MARKDOWN_SUFFIX, "").replace(/\.html?$/, ""));
  if (segments.some((segment) => /^(changelog|changelogs|release-notes|releases|whats-new|what-s-new|updates)$/.test(segment))) return "changelog";
  const front = text !== undefined ? FRONTMATTER.exec(text.trimStart()) : null;
  if (front && /^openapi\s*:/m.test(front[1]!)) return "reference-generated";
  if (segments.some((segment) => /^(api-reference|reference|references|api|apis|rest|rest-api|endpoints)$/.test(segment))) return "reference-hand";
  if (segments.some((segment) => /^(blog|legal|terms|privacy|pricing|careers|about|press|jobs)$/.test(segment))) return "other";
  return "guide";
}

const KIND_ORDER: Record<PageKind, number> = { "reference-generated": 0, "reference-hand": 0, guide: 1, changelog: 2, other: 3 };

/** Same-origin hrefs of an HTML page, without fragment or query (the old crawler's link rule). */
function htmlLinks(html: string, base: URL): string[] {
  const out: string[] = [];
  for (const match of html.matchAll(/<a\b[^>]*?\bhref\s*=\s*(["'])(.*?)\1/gis)) {
    const href = match[2] ?? "";
    if (!href || href.startsWith("#") || /^(mailto|javascript|tel|data):/i.test(href)) continue;
    try {
      const url = new URL(href.replace(/&amp;/g, "&"), base);
      url.hash = "";
      url.search = "";
      out.push(url.href);
    } catch {
      /* skip */
    }
  }
  return out;
}

function looksHtml(text: string): boolean {
  return /^\s*<(!doctype|html|head|body)\b/i.test(text.slice(0, 512));
}

/** What probeSite learned beyond the manifest: the page texts llms-full.txt already carried, for streamPages. */
export interface SiteProbe {
  manifest: SiteManifest;
  /** Canonical page URL to its markdown, from a real llms-full.txt. */
  llmsFull: Map<string, string>;
  robots?: Robots;
}

interface PlannedPage {
  ref: PageRef;
  order: number;
}

/** Probe and plan (design 4.1). Everything is fetched through `fetcher`, which applies robots, pacing and budgets. */
export async function probeSite(start: string, fetcher: PageFetcher, options: ManifestOptions = {}): Promise<SiteProbe> {
  const budget = crawlBudget({ ...(isCrawlFetcher(fetcher) ? fetcher.budget : {}), ...(options.budget ?? {}) });
  const startUrl = new URL(start);
  startUrl.hash = "";
  if (startUrl.protocol !== "https:" && startUrl.protocol !== "http:") throw new Error(`refusing a ${startUrl.protocol} URL`);
  const origin = startUrl.origin;
  const startIsIndex = /(^|\/)llms(-full)?\.txt$/i.test(startUrl.pathname);
  const scope = options.scope ?? scopeOf(startUrl);
  const skipped: Skipped[] = [];
  const skippedUrls = new Set<string>();
  const skip = (url: string, reason: Skipped["reason"], detail?: string): void => {
    const key = `${reason} ${url}`;
    if (skippedUrls.has(key)) return;
    skippedUrls.add(key);
    skipped.push({ url, reason, ...(detail !== undefined ? { detail } : {}) });
  };
  const manifest: SiteManifest = {
    schema: "lockstep.site/v1",
    origin,
    scope,
    platform: "generic",
    fingerprint: [],
    robots: { fetched: false, disallowed: 0 },
    llms: { nested: [] },
    sitemaps: [],
    specs: [],
    pages: [],
    budget,
    skipped,
    complete: true,
  };
  const llmsFull = new Map<string, string>();
  const get = async (url: string, accept: string, maxBytes?: number): Promise<FetchedText | undefined> => {
    const answer = await fetcher.get(url, { accept, ...(maxBytes !== undefined ? { maxBytes } : {}) });
    return isFetchFailure(answer) ? undefined : answer;
  };

  // robots.txt: missing or 4xx allows all; 5xx or no answer stops the crawl (design 4.1).
  const robotsUrl = `${origin}/robots.txt`;
  const robotsAnswer = await fetcher.get(robotsUrl, { accept: TEXT_ACCEPT });
  let robots: Robots = { rules: [] };
  let robotsText = "";
  if (isFetchFailure(robotsAnswer)) {
    if (robotsAnswer.status === undefined || robotsAnswer.status >= 500 || robotsAnswer.status === 429) {
      skip(robotsUrl, "fetch-failed", `robots unreachable: ${robotsAnswer.failed}`);
      manifest.complete = false;
      manifest.stoppedBy = isCrawlFetcher(fetcher) && fetcher.stoppedBy() === "rate-limit" ? "rate-limit" : "network";
      return { manifest, llmsFull };
    }
  } else if (!looksHtml(robotsAnswer.text)) {
    robotsText = robotsAnswer.text;
    robots = parseRobots(robotsText, isCrawlFetcher(fetcher) ? fetcher.userAgent : "lockstep-docs");
    manifest.robots.fetched = true;
    if (robots.crawlDelayMs !== undefined) manifest.robots.crawlDelayMs = robots.crawlDelayMs;
  }
  if (isCrawlFetcher(fetcher)) fetcher.setRobots(robots);
  const allowed = (url: URL): boolean => url.origin !== origin || robotsAllows(robots, url.pathname + url.search);
  /** Records a robots skip and answers false when robots.txt disallows the URL. */
  const permitted = (url: URL): boolean => {
    if (allowed(url)) return true;
    skip(url.href, "robots");
    return false;
  };

  // llms.txt: beside the scope, then at the origin; nested indexes breadth first, at most 20 files, depth 2.
  const indexCandidates = startIsIndex && !/llms-full\.txt$/i.test(startUrl.pathname)
    ? [startUrl.href]
    : [...new Set([`${origin}${scope}llms.txt`, `${origin}/llms.txt`])];
  let top: { url: string; text: string; index: LlmsIndex } | undefined;
  for (const candidate of indexCandidates) {
    if (!permitted(new URL(candidate))) continue;
    const answer = await get(candidate, TEXT_ACCEPT);
    if (!answer || looksHtml(answer.text)) continue;
    const index = parseLlmsIndex(answer.text, new URL(answer.url));
    if (!index.links.length && !index.nested.length && !index.specs.length) continue;
    top = { url: candidate, text: answer.text, index };
    break;
  }
  const indexes: Array<{ url: string; text: string; index: LlmsIndex }> = [];
  if (top) {
    manifest.llms.index = top.url;
    indexes.push(top);
    const queue = top.index.nested.map((url) => ({ url, depth: 1 }));
    const seen = new Set([top.url]);
    while (queue.length && indexes.length < MAX_LLMS_FILES) {
      const next = queue.shift()!;
      if (seen.has(next.url) || next.depth > MAX_LLMS_DEPTH) continue;
      seen.add(next.url);
      const url = new URL(next.url);
      if (url.origin !== origin) {
        skip(next.url, "out-of-scope", "nested llms.txt on another origin");
        continue;
      }
      if (!permitted(url)) continue;
      const answer = await get(next.url, TEXT_ACCEPT);
      if (!answer || looksHtml(answer.text)) {
        skip(next.url, "fetch-failed", "nested llms.txt did not answer");
        continue;
      }
      const index = parseLlmsIndex(answer.text, new URL(answer.url));
      indexes.push({ url: next.url, text: answer.text, index });
      manifest.llms.nested.push(next.url);
      for (const child of index.nested) queue.push({ url: child, depth: next.depth + 1 });
    }
  }

  // llms-full.txt beside each index, kept only when it splits into pages and is not the index again.
  for (const entry of indexes) {
    const fullUrl = entry.url.replace(/llms\.txt$/i, "llms-full.txt");
    if (!permitted(new URL(fullUrl))) continue;
    const answer = await get(fullUrl, TEXT_ACCEPT);
    if (!answer || looksHtml(answer.text)) continue;
    if (contentDigest(answer.text) === contentDigest(entry.text)) continue;
    const pages = splitLlmsFull(answer.text, new URL(answer.url));
    if (!pages) continue;
    let added = 0;
    for (const page of pages) {
      const key = canonicalPageUrl(page.url);
      if (llmsFull.has(key)) continue;
      llmsFull.set(key, page.markdown);
      added += 1;
    }
    if (!manifest.llms.full) manifest.llms.full = { url: fullUrl, pages: added };
  }

  // Sitemaps: robots.txt Sitemap lines, else /sitemap.xml; indexes followed, at most 50 files.
  const sitemapRoots = sitemapsFromRobots(robotsText);
  const walked = await walkSitemaps(sitemapRoots.length ? sitemapRoots : [`${origin}/sitemap.xml`], async (url) => {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return undefined;
    }
    if (parsed.origin === origin && !permitted(parsed)) return undefined;
    const answer = await get(url, XML_ACCEPT);
    return answer && /<(urlset|sitemapindex)\b/i.test(answer.text.slice(0, 4096)) ? answer.text : undefined;
  });
  manifest.sitemaps = walked.files;

  // The start page as HTML: headers and the first 256 KiB decide the platform and name spec links.
  const homeUrl = startIsIndex ? `${origin}${scope}` : startUrl.href;
  const home = permitted(new URL(homeUrl)) ? await get(homeUrl, HTML_ACCEPT) : undefined;
  const homeHtml = home && /html/i.test(home.contentType) ? home.text.slice(0, PLATFORM_PROBE_BYTES) : "";
  const detected = detectPlatform({ headers: home?.headers ?? {}, html: homeHtml, ...(top ? { llms: top.index } : {}) });
  manifest.platform = detected.platform;
  manifest.fingerprint = detected.fingerprint;

  // Plan: the union of llms-full pages, llms links in scope and sitemap URLs in scope, deduped canonically.
  const specCandidates: SpecCandidate[] = [];
  const planned = new Map<string, PlannedPage>();
  let order = 0;
  const consider = (raw: string, foundBy: PageRef["foundBy"][number], twin?: string): void => {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return;
    }
    url.hash = "";
    if (SPEC_FILE.test(url.pathname)) {
      specCandidates.push({ url: url.href, foundBy: foundBy === "llms" ? "llms" : "page-link" });
      return;
    }
    if (!inScope(url, origin, scope)) {
      if (foundBy !== "sitemap") skip(url.href, "out-of-scope");
      return;
    }
    if (NON_PAGE.test(url.pathname)) {
      skip(url.href, "not-html-or-markdown");
      return;
    }
    if (!permitted(url)) return;
    const key = canonicalPageUrl(url);
    const known = planned.get(key);
    if (known) {
      if (!known.ref.foundBy.includes(foundBy)) known.ref.foundBy.push(foundBy);
      if (twin && !known.ref.mdTwin) known.ref.mdTwin = twin;
      return;
    }
    const ref: PageRef = { url: key, kind: pageKindOf(key, llmsFull.get(key)), foundBy: [foundBy], ...(twin ? { mdTwin: twin } : {}) };
    planned.set(key, { ref, order: order++ });
  };
  for (const url of llmsFull.keys()) consider(url, "llms-full");
  for (const entry of indexes) {
    for (const link of entry.index.links) consider(link.url, "llms", MARKDOWN_SUFFIX.test(new URL(link.url).pathname) ? link.url : undefined);
    for (const spec of entry.index.specs) specCandidates.push({ url: spec, foundBy: "llms" });
  }
  for (const url of walked.urls) consider(url, "sitemap");

  if (!planned.size && !(isCrawlFetcher(fetcher) && fetcher.stoppedBy())) {
    // No index and no sitemap: walk links from the start page, same origin and scope, breadth first.
    const queue: string[] = [startUrl.href];
    const seen = new Set<string>();
    let firstHtml = home && /html/i.test(home.contentType) ? home : undefined;
    while (queue.length && planned.size < budget.maxPages) {
      const next = queue.shift()!;
      const key = canonicalPageUrl(next);
      if (seen.has(key)) continue;
      seen.add(key);
      const url = new URL(next);
      if (!inScope(url, origin, scope) || NON_PAGE.test(url.pathname) || SPEC_FILE.test(url.pathname)) {
        if (SPEC_FILE.test(url.pathname)) specCandidates.push({ url: url.href, foundBy: "page-link" });
        continue;
      }
      if (!permitted(url)) continue;
      const answer = next === startUrl.href && firstHtml ? firstHtml : await get(next, HTML_ACCEPT);
      firstHtml = undefined;
      if (!answer) {
        skip(next, "fetch-failed");
        if (isCrawlFetcher(fetcher) && fetcher.stoppedBy()) break;
        continue;
      }
      if (!/html|markdown|text\/plain/i.test(answer.contentType)) {
        skip(next, "not-html-or-markdown", answer.contentType);
        continue;
      }
      consider(next, "link-walk");
      if (/html/i.test(answer.contentType)) queue.push(...htmlLinks(answer.text, new URL(answer.url)));
    }
  }

  // Specs: llms.txt specs, spec links in the start page, spec-looking page links, and the user's.
  if (homeHtml) specCandidates.push(...specLinksInHtml(homeHtml, new URL(home!.url)));
  for (const url of options.userSpecs ?? []) specCandidates.push({ url, foundBy: "user" });
  const specs = await discoverSpecsDetailed(specCandidates, fetcher);
  manifest.specs = specs.specs;
  for (const failure of specs.failed) skip(failure.url, "fetch-failed", `spec candidate: ${failure.detail}`);
  for (const url of specs.dropped) skip(url, "budget", "more than 30 spec candidates");

  // Cut to maxPages: reference pages, then guides, then changelog, then other.
  const ordered = [...planned.values()].sort((a, b) => KIND_ORDER[a.ref.kind] - KIND_ORDER[b.ref.kind] || a.order - b.order);
  const kept = ordered.slice(0, budget.maxPages);
  for (const extra of ordered.slice(budget.maxPages)) skip(extra.ref.url, "budget");
  if (ordered.length > budget.maxPages) {
    manifest.complete = false;
    manifest.stoppedBy = "pages";
  }
  // Manifest order is discovery order among the kept pages, so the report reads like the site's own index.
  manifest.pages = kept.sort((a, b) => a.order - b.order).map((entry) => entry.ref);
  manifest.robots.disallowed = skipped.filter((entry) => entry.reason === "robots").length;
  const stop = isCrawlFetcher(fetcher) ? fetcher.stoppedBy() : undefined;
  if (stop) {
    manifest.complete = false;
    manifest.stoppedBy ??= stop;
  }
  return { manifest, llmsFull, robots };
}

export async function buildSiteManifest(start: string, fetcher: PageFetcher, options: ManifestOptions = {}): Promise<SiteManifest> {
  return (await probeSite(start, fetcher, options)).manifest;
}

const MARKDOWN_RENDITIONS: ReadonlySet<Rendition> = new Set(["llms-full", "md-twin", "accept-md"]);

function isMarkdownAnswer(answer: FetchedText): boolean {
  return !looksHtml(answer.text) && (/markdown|text\/plain|text\/x-markdown/i.test(answer.contentType) || answer.contentType === "");
}

/** Fetches the renditions one page needs. Markdown renditions are alternatives (the first that answers wins); "html" is always fetched when listed. */
async function fetchPage(ref: PageRef, wanted: readonly Rendition[], fetcher: PageFetcher, llmsFull: ReadonlyMap<string, string>): Promise<FetchedPage> {
  const renditions: FetchedPage["renditions"] = [];
  const out: PageRef = { ...ref, foundBy: [...ref.foundBy] };
  let markdown = false;
  for (const rendition of wanted) {
    if (MARKDOWN_RENDITIONS.has(rendition)) {
      if (markdown) continue;
      if (rendition === "llms-full") {
        const text = llmsFull.get(ref.url);
        if (text === undefined) continue;
        renditions.push({ rendition, url: ref.url, contentType: "text/markdown", text, hash: contentDigest(text) });
        markdown = true;
        continue;
      }
      const url = rendition === "md-twin" ? (ref.mdTwin ?? markdownTwinOf(ref.url)) : ref.url;
      const answer = await fetcher.get(url, { accept: MARKDOWN_ACCEPT });
      if (isFetchFailure(answer) || !isMarkdownAnswer(answer)) continue;
      renditions.push({ rendition, url: answer.url, contentType: answer.contentType, text: answer.text, hash: contentDigest(answer.text) });
      if (rendition === "md-twin") out.mdTwin = url;
      markdown = true;
      continue;
    }
    if (rendition === "html") {
      const answer = await fetcher.get(ref.url, { accept: HTML_ACCEPT });
      if (!isFetchFailure(answer)) renditions.push({ rendition, url: answer.url, contentType: answer.contentType, text: answer.text, hash: contentDigest(answer.text) });
    }
  }
  if (!renditions.length && !wanted.includes("html")) {
    // Nothing the adapter asked for answered: the HTML page is the last resort, so a page is never read as empty by mistake.
    const answer = await fetcher.get(ref.url, { accept: HTML_ACCEPT });
    if (!isFetchFailure(answer)) renditions.push({ rendition: "html", url: answer.url, contentType: answer.contentType, text: answer.text, hash: contentDigest(answer.text) });
  }
  if (renditions[0]) out.hash = renditions[0].hash;
  return { ref: out, renditions };
}

/** Default renditions when no adapter is given: llms-full, else the twin, else Accept negotiation; HTML as the last resort. */
export const DEFAULT_RENDITIONS: readonly Rendition[] = ["llms-full", "md-twin", "accept-md"];

/**
 * The planned pages in manifest order, each with the renditions `wants` asks for, at most 4 fetched
 * ahead. A page none of whose renditions answered is yielded with no renditions, so the caller can
 * record it as not read; it is never dropped.
 */
export async function* streamPages(probe: SiteProbe, fetcher: PageFetcher, wants: (ref: PageRef, site: SiteManifest) => readonly Rendition[] = () => DEFAULT_RENDITIONS): AsyncGenerator<FetchedPage> {
  const pages = probe.manifest.pages;
  const inFlight: Array<Promise<FetchedPage>> = [];
  let next = 0;
  const fill = (): void => {
    while (inFlight.length < STREAM_WINDOW && next < pages.length) {
      const ref = pages[next++]!;
      inFlight.push(fetchPage(ref, wants(ref, probe.manifest), fetcher, probe.llmsFull));
    }
  };
  fill();
  while (inFlight.length) {
    const page = await inFlight.shift()!;
    fill();
    yield page;
  }
}
