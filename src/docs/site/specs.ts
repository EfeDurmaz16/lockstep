// Spec discovery (design PR 9 section 4.1): candidate URLs from llms.txt, from the start page and from
// the user, each fetched once and sniffed by its bytes. A ".json" URL may be an HTML page (Brevo's
// openapi.json is an index of the per-product specs, MEASURED), so the extension never decides.
// YAML is read through src/source (parseSpecText); nothing here imports a YAML library.
import { contentDigest, dialectOf, parseSpecText } from "../../source/document.js";
import { isRecord } from "../../source/json.js";
import { PATH_ITEM_METHODS } from "../../source/keywords.js";
import type { SpecLink } from "../types.js";
import { isFetchFailure, type PageFetcher } from "./fetcher.js";

/** Most candidate URLs fetched per site, html-index links included. */
export const MAX_SPEC_CANDIDATES = 30;
/** Largest spec file read. */
export const MAX_SPEC_BYTES = 20 * 1024 * 1024;
const SPEC_ACCEPT = "application/json, application/yaml, text/yaml, application/vnd.oai.openapi, text/html;q=0.5, */*;q=0.1";
const SPEC_FILE = /\.(json|ya?ml)$/i;

export type SpecFoundBy = SpecLink["foundBy"];
export interface SpecCandidate {
  url: string;
  foundBy: SpecFoundBy;
}

export type SpecSniff =
  | { sniffed: "openapi" | "swagger"; root: Record<string, unknown> }
  | { sniffed: "html-index"; links: string[] }
  | { sniffed: "not-a-spec" };

function hrefs(html: string, base: URL): string[] {
  const out: string[] = [];
  for (const match of html.matchAll(/<a\b[^>]*?\bhref\s*=\s*(["'])(.*?)\1/gis)) {
    try {
      const url = new URL(match[2]!.replace(/&amp;/g, "&"), base);
      url.hash = "";
      out.push(url.href);
    } catch {
      /* not a URL */
    }
  }
  return out;
}

function looksHtml(text: string, contentType: string): boolean {
  return /html/i.test(contentType) || /^\s*<(!doctype|html|head|body)\b/i.test(text);
}

/** Decides from the bytes what a fetched candidate is. `base` resolves the links of an HTML index. */
export function sniffSpec(text: string, contentType: string, base: URL): SpecSniff {
  const head = text.trimStart();
  let root: unknown;
  if (head.startsWith("{")) {
    try {
      root = JSON.parse(head);
    } catch {
      root = undefined;
    }
  } else if (/^(openapi|swagger)\s*:/m.test(text.slice(0, 65_536)) && !looksHtml(text, contentType)) {
    try {
      root = parseSpecText(text);
    } catch {
      root = undefined;
    }
  }
  if (isRecord(root)) {
    if (typeof root.openapi === "string") return { sniffed: "openapi", root };
    if (typeof root.swagger === "string") return { sniffed: "swagger", root };
  }
  if (looksHtml(text, contentType)) {
    const links = [...new Set(hrefs(text, base).filter((href) => SPEC_FILE.test(new URL(href).pathname)))];
    if (links.length) return { sniffed: "html-index", links };
  }
  return { sniffed: "not-a-spec" };
}

function operationCount(root: Record<string, unknown>): number {
  let count = 0;
  if (!isRecord(root.paths)) return 0;
  for (const item of Object.values(root.paths)) {
    if (!isRecord(item)) continue;
    for (const method of PATH_ITEM_METHODS) if (isRecord(item[method])) count += 1;
  }
  return count;
}

export interface SpecDiscovery {
  specs: SpecLink[];
  /** Candidates that could not be fetched, with the reason. */
  failed: Array<{ url: string; detail: string }>;
  /** Candidates left out because MAX_SPEC_CANDIDATES was reached. */
  dropped: string[];
}

function candidateOf(value: string | SpecCandidate): SpecCandidate {
  return typeof value === "string" ? { url: value, foundBy: "user" } : value;
}

/**
 * Fetches each candidate once (at most 30, 20 MiB each) and sniffs it. The links of an HTML index found
 * among the given candidates are added as candidates once; an index found among those links is listed
 * and not expanded again.
 */
export async function discoverSpecsDetailed(candidates: readonly (string | SpecCandidate)[], fetcher: PageFetcher): Promise<SpecDiscovery> {
  const queue: Array<SpecCandidate & { expand: boolean }> = candidates.map((value) => ({ ...candidateOf(value), expand: true }));
  const seen = new Set<string>();
  const out: SpecDiscovery = { specs: [], failed: [], dropped: [] };
  let fetched = 0;
  while (queue.length) {
    const next = queue.shift()!;
    let key: string;
    try {
      const url = new URL(next.url);
      url.hash = "";
      key = url.href;
    } catch {
      out.failed.push({ url: next.url, detail: "not a URL" });
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    if (fetched >= MAX_SPEC_CANDIDATES) {
      out.dropped.push(key);
      continue;
    }
    fetched += 1;
    const answer = await fetcher.get(key, { accept: SPEC_ACCEPT, maxBytes: MAX_SPEC_BYTES });
    if (isFetchFailure(answer)) {
      out.failed.push({ url: key, detail: answer.failed });
      continue;
    }
    const sniff = sniffSpec(answer.text, answer.contentType, new URL(answer.url));
    const link: SpecLink = { url: key, foundBy: next.foundBy, sniffed: sniff.sniffed, sha256: contentDigest(answer.text) };
    if (sniff.sniffed === "openapi" || sniff.sniffed === "swagger") {
      link.dialect = dialectOf(sniff.root);
      link.operations = operationCount(sniff.root);
      const info = isRecord(sniff.root.info) ? sniff.root.info : undefined;
      if (typeof info?.title === "string") link.title = info.title;
      if (typeof info?.version === "string") link.version = info.version;
    } else if (sniff.sniffed === "html-index" && next.expand) {
      for (const child of sniff.links) queue.push({ url: child, foundBy: "html-index", expand: false });
    }
    out.specs.push(link);
  }
  return out;
}

export async function discoverSpecs(candidates: readonly (string | SpecCandidate)[], fetcher: PageFetcher): Promise<SpecLink[]> {
  return (await discoverSpecsDetailed(candidates, fetcher)).specs;
}

/**
 * Spec links a docs page names in its HTML: Redoc's spec-url and Redoc.init, Scalar's data-url, Swagger
 * UI's url option, a <link> with an OpenAPI media type, and anchors to a spec-looking file.
 */
export function specLinksInHtml(html: string, base: URL): SpecCandidate[] {
  const out: SpecCandidate[] = [];
  const seen = new Set<string>();
  const add = (raw: string | undefined, foundBy: SpecFoundBy): void => {
    if (!raw) return;
    try {
      const url = new URL(raw.replace(/&amp;/g, "&"), base);
      if (url.protocol !== "https:" && url.protocol !== "http:") return;
      url.hash = "";
      if (seen.has(url.href)) return;
      seen.add(url.href);
      out.push({ url: url.href, foundBy });
    } catch {
      /* not a URL */
    }
  };
  for (const match of html.matchAll(/<redoc\b[^>]*\bspec-url\s*=\s*(["'])(.*?)\1/gis)) add(match[2], "redoc-spec-url");
  for (const match of html.matchAll(/Redoc\.init\(\s*(["'])(.*?)\1/g)) add(match[2], "redoc-spec-url");
  for (const match of html.matchAll(/<script\b[^>]*\bid\s*=\s*["']api-reference["'][^>]*>/gi)) {
    add(/\bdata-url\s*=\s*(["'])(.*?)\1/i.exec(match[0])?.[2], "scalar-data-url");
  }
  for (const match of html.matchAll(/SwaggerUI(?:Bundle)?\(\s*\{[^}]*?\burl\s*:\s*(["'])(.*?)\1/gs)) add(match[2], "swagger-ui");
  for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = match[0];
    if (!/\btype\s*=\s*["'][^"']*(openapi|swagger)[^"']*["']/i.test(tag)) continue;
    add(/\bhref\s*=\s*(["'])(.*?)\1/i.exec(tag)?.[2], "page-link");
  }
  for (const href of hrefs(html, base)) {
    const path = new URL(href).pathname;
    if (SPEC_FILE.test(path) && /(openapi|swagger|api-?spec|api-docs)/i.test(path)) add(href, "page-link");
  }
  return out;
}
