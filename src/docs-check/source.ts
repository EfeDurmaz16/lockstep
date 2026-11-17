import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import type { CrawlStats, DocFormat, DocPage } from "./types.js";

const DOC_EXTENSIONS: Record<string, DocFormat> = {
  ".md": "markdown",
  ".markdown": "markdown",
  ".mdx": "mdx",
  ".html": "html",
  ".htm": "html",
};

const SKIP_DIRS = new Set(["node_modules", ".git", ".next", ".turbo", ".cache", "dist", "build", "vendor"]);

/** Read every Markdown, MDX and HTML file under a folder, or one file. Paths are relative to the root. */
export function readLocalDocs(target: string): DocPage[] {
  const root = resolve(target);
  const stat = statSync(root);
  if (stat.isFile()) {
    const format = DOC_EXTENSIONS[extname(root).toLowerCase()];
    if (!format) throw new Error(`${target} is not a .md, .mdx or .html file`);
    return [{ file: target, text: readFileSync(root, "utf8"), format }];
  }
  const pages: DocPage[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith(".") && entry.isDirectory()) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(full);
        continue;
      }
      const format = DOC_EXTENSIONS[extname(entry.name).toLowerCase()];
      if (format) pages.push({ file: relative(root, full), text: readFileSync(full, "utf8"), format });
    }
  };
  walk(root);
  return pages;
}

export interface CrawlOptions {
  maxPages: number;
  /** Pause between requests to one host, in milliseconds. */
  delayMs: number;
  timeoutMs: number;
  maxBytes: number;
  userAgent: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export const DEFAULT_CRAWL: CrawlOptions = {
  maxPages: 50,
  delayMs: 500,
  timeoutMs: 15_000,
  maxBytes: 2_000_000,
  userAgent: "lockstep-docs-check/0.2",
};

interface RobotsRule {
  allow: boolean;
  path: string;
}

export interface Robots {
  rules: RobotsRule[];
  crawlDelayMs?: number;
}

/**
 * The group for our user agent if one exists, else the `*` group. Longest
 * matching path wins; Allow wins a tie. `*` and `$` in paths are honored.
 */
export function parseRobots(text: string, agent: string): Robots {
  const groups: { agents: string[]; rules: RobotsRule[]; delay?: number }[] = [];
  let current: { agents: string[]; rules: RobotsRule[]; delay?: number } | undefined;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if (key === "disallow" && value) current.rules.push({ allow: false, path: value });
    if (key === "allow" && value) current.rules.push({ allow: true, path: value });
    if (key === "crawl-delay" && Number.isFinite(Number(value))) current.delay = Number(value) * 1000;
  }
  const product = agent.split("/")[0]!.toLowerCase();
  const mine = groups.find((group) => group.agents.some((name) => name !== "*" && product.includes(name)));
  const chosen = mine ?? groups.find((group) => group.agents.includes("*"));
  return { rules: chosen?.rules ?? [], crawlDelayMs: chosen?.delay };
}

function robotsPattern(path: string): RegExp {
  const anchored = path.endsWith("$");
  const body = (anchored ? path.slice(0, -1) : path)
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${body}${anchored ? "$" : ""}`);
}

export function robotsAllows(robots: Robots, pathWithQuery: string): boolean {
  let best: RobotsRule | undefined;
  for (const rule of robots.rules) {
    if (!robotsPattern(rule.path).test(pathWithQuery)) continue;
    if (!best || rule.path.length > best.path.length || (rule.path.length === best.path.length && rule.allow)) best = rule;
  }
  return best ? best.allow : true;
}

/** Links in an llms.txt index: Markdown links and bare URLs. */
export function llmsLinks(text: string, base: URL): string[] {
  const out: string[] = [];
  for (const match of text.matchAll(/\]\((\S+?)\)|(?:^|\s)(https?:\/\/\S+)/gm)) {
    const raw = (match[1] ?? match[2] ?? "").replace(/[),.]+$/, "");
    try {
      out.push(new URL(raw, base).toString());
    } catch {
      /* not a URL */
    }
  }
  return out;
}

const BINARY = /\.(png|jpe?g|gif|svg|webp|ico|pdf|zip|gz|tgz|mp4|mp3|woff2?|ttf|css|js|json|xml|yaml|yml)$/i;

/** Same-origin `href`s from an HTML page, without fragments or queries. */
export function htmlLinks(html: string, base: URL): string[] {
  const out: string[] = [];
  for (const match of html.matchAll(/<a\b[^>]*?\bhref\s*=\s*(["'])(.*?)\1/gis)) {
    const href = match[2] ?? "";
    if (!href || href.startsWith("#") || /^(mailto|javascript|tel):/i.test(href)) continue;
    try {
      const url = new URL(href.replace(/&amp;/g, "&"), base);
      url.hash = "";
      url.search = "";
      out.push(url.toString());
    } catch {
      /* skip */
    }
  }
  return out;
}

function scopeOf(start: URL): string {
  const path = start.pathname;
  if (path.endsWith("/")) return path;
  const last = path.split("/").pop() ?? "";
  if (/\.(md|mdx|txt|html?)$/i.test(last)) return path.slice(0, path.length - last.length);
  return `${path}/`;
}

function inScope(url: URL, origin: string, scope: string): boolean {
  if (url.origin !== origin) return false;
  const path = url.pathname;
  return path.startsWith(scope) || `${path}/` === scope;
}

function formatFor(url: URL, contentType: string): DocFormat | undefined {
  const type = contentType.toLowerCase();
  if (/\.mdx$/i.test(url.pathname)) return "mdx";
  if (/\.(md|markdown)$/i.test(url.pathname) || type.includes("markdown")) return "markdown";
  if (type.includes("html")) return "html";
  if (type.includes("text/plain") && /\.(md|txt)$/i.test(url.pathname)) return "markdown";
  return undefined;
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const MAX_HOPS = 5;

/** Read a body up to `maxBytes`, cancelling the stream past it. Undefined when the cap is exceeded. */
async function readCapped(response: Response, maxBytes: number): Promise<string | undefined> {
  if (!response.body) {
    const text = await response.text();
    return Buffer.byteLength(text) > maxBytes ? undefined : text;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Polite crawl of a public docs site. One request at a time with a pause,
 * robots.txt obeyed (Crawl-delay included), same origin and path prefix only
 * (re-checked on every redirect hop, so a redirect never leaves the scope), a
 * request budget of twice the page cap plus five, and a byte cap enforced
 * while the body streams in. An llms.txt index is preferred over link
 * following because it names every page in one request.
 */
export async function crawlDocs(start: string, options: Partial<CrawlOptions> = {}): Promise<{ pages: DocPage[]; stats: CrawlStats }> {
  const opts = { ...DEFAULT_CRAWL, ...options };
  const doFetch = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const startUrl = new URL(start);
  if (startUrl.protocol !== "https:" && startUrl.protocol !== "http:") throw new Error(`refusing ${startUrl.protocol} URL`);
  const origin = startUrl.origin;
  const scope = scopeOf(startUrl);
  const stats: CrawlStats = { start, fetched: 0, skippedByRobots: 0, failed: [], limitHit: false };
  const budget = opts.maxPages * 2 + 5;
  let requests = 0;
  let lastRequest = 0;
  let delay = opts.delayMs;
  let robots: Robots = { rules: [] };

  /**
   * One GET with redirects followed by hand. `scoped` pages must stay in the
   * docs scope and robots.txt on every hop; robots.txt itself may redirect anywhere
   * (RFC 9309), since it only ever narrows the crawl.
   */
  const get = async (url: string, scoped: boolean): Promise<{ status: number; type: string; text: string; url: string } | undefined> => {
    let current = new URL(url);
    for (let hop = 0; hop <= MAX_HOPS; hop += 1) {
      if (requests >= budget) {
        stats.limitHit = true;
        return undefined;
      }
      requests += 1;
      const wait = lastRequest + delay - Date.now();
      if (lastRequest && wait > 0) await sleep(wait);
      lastRequest = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
      try {
        const response = await doFetch(current.toString(), {
          headers: { "user-agent": opts.userAgent, accept: "text/markdown, text/html;q=0.9, text/plain;q=0.8" },
          redirect: "manual",
          signal: controller.signal,
        });
        const location = response.headers.get("location");
        if (REDIRECTS.has(response.status) && location) {
          await response.body?.cancel().catch(() => undefined);
          const next = new URL(location, current);
          next.hash = "";
          if (next.protocol !== "https:" && next.protocol !== "http:") {
            stats.failed.push({ url, reason: `redirects to a ${next.protocol} URL` });
            return undefined;
          }
          if (scoped && !inScope(next, origin, scope)) {
            stats.failed.push({ url, reason: `redirects to ${next.toString()}, outside ${origin}${scope}` });
            return undefined;
          }
          if (scoped && !robotsAllows(robots, next.pathname + next.search)) {
            stats.skippedByRobots += 1;
            return undefined;
          }
          current = next;
          continue;
        }
        const length = Number(response.headers.get("content-length") ?? "0");
        const text = length > opts.maxBytes ? undefined : await readCapped(response, opts.maxBytes);
        if (text === undefined) {
          await response.body?.cancel().catch(() => undefined);
          stats.failed.push({ url, reason: `larger than ${opts.maxBytes} bytes` });
          return undefined;
        }
        return { status: response.status, type: response.headers.get("content-type") ?? "", text, url: current.toString() };
      } catch (error) {
        stats.failed.push({ url, reason: error instanceof Error ? error.message : String(error) });
        return undefined;
      } finally {
        clearTimeout(timer);
      }
    }
    stats.failed.push({ url, reason: `more than ${MAX_HOPS} redirects` });
    return undefined;
  };

  const robotsResponse = await get(`${origin}/robots.txt`, false);
  if (robotsResponse && robotsResponse.status === 200) robots = parseRobots(robotsResponse.text, opts.userAgent);
  if (robots.crawlDelayMs !== undefined) delay = Math.min(Math.max(delay, robots.crawlDelayMs), 10_000);
  const allowed = (url: URL) => robotsAllows(robots, url.pathname + url.search);

  let queue: string[] = [];
  let followLinks = true;
  const indexCandidates: string[] = [];
  if (/llms(-full)?\.txt$/i.test(startUrl.pathname)) indexCandidates.push(startUrl.toString());
  else {
    let dir = scope;
    while (dir) {
      indexCandidates.push(`${origin}${dir}llms.txt`);
      if (dir === "/") break;
      dir = dir.replace(/[^/]*\/$/, "");
    }
  }
  for (const candidate of indexCandidates) {
    const url = new URL(candidate);
    if (!allowed(url)) continue;
    const response = await get(candidate, true);
    if (!response || response.status !== 200 || /<html/i.test(response.text.slice(0, 500))) continue;
    const links = llmsLinks(response.text, new URL(response.url)).filter((link) => inScope(new URL(link), origin, scope));
    if (!links.length) continue;
    stats.index = candidate;
    queue = links;
    followLinks = false;
    break;
  }
  if (!queue.length) queue = [startUrl.toString()];

  const seen = new Set<string>();
  const pages: DocPage[] = [];
  while (queue.length) {
    const next = queue.shift()!;
    if (seen.has(next)) continue;
    seen.add(next);
    const url = new URL(next);
    if (!inScope(url, origin, scope) || BINARY.test(url.pathname)) continue;
    if (!allowed(url)) {
      stats.skippedByRobots += 1;
      continue;
    }
    if (pages.length >= opts.maxPages || requests >= budget) {
      stats.limitHit = true;
      break;
    }
    const response = await get(next, true);
    if (!response) {
      if (stats.limitHit) break;
      continue;
    }
    stats.fetched += 1;
    if (response.status !== 200) {
      stats.failed.push({ url: next, reason: `HTTP ${response.status}` });
      continue;
    }
    // A redirect inside the scope lands on another page: report it under the URL that served it, once.
    const final = new URL(response.url);
    if (response.url !== next && seen.has(response.url)) continue;
    seen.add(response.url);
    const format = formatFor(final, response.type);
    if (!format) continue;
    pages.push({ file: response.url, text: response.text, format });
    if (followLinks && format === "html") {
      for (const link of htmlLinks(response.text, final)) if (!seen.has(link)) queue.push(link);
    }
  }
  return { pages, stats };
}
