// The page fetcher: the narrow port the site reader depends on (design PR 9 sections 3.5 and 4.2).
// Interfaces by stage T0; createPageFetcher by stage C1.
//
// Every request goes out through RuntimeContext.http (PR 2 PolicyFetch) with a read-only policy,
// redirects kept inside the origin and only the URL's own host allowed. Per host at most 4 requests
// are in flight, and a Crawl-delay of d seconds means one request start per d seconds on that host
// in total, not per slot. A stored ETag (FactStore key {kind: "http", url}) turns the request into a
// conditional GET, and a 304 answers from the store. Five failures in a row stop the crawl.
import { performance } from "node:perf_hooks";
import { OfflineMiss, type FactStore, type StoreKey } from "../../org/store.js";
import type { RuntimeContext } from "../../runtime/context.js";
import { NetRefused, type FetchResult, type NetPolicy } from "../../runtime/net.js";
import type { CrawlBudget } from "../types.js";
import { robotsAllows } from "./robots.js";

export interface FetchedText {
  url: string;
  status: number;
  contentType: string;
  text: string;
  etag?: string;
  lastModified?: string;
  fromCache: boolean;
  bytes: number;
  /** Response headers, lower-case names, set-cookie left out. Added by stage C1 for detectPlatform; optional, so the legacy shim may omit it. */
  headers?: Record<string, string>;
}

/** The narrow port the site reader depends on. Production builds it on RuntimeContext.http; the legacy shim builds it on a FetchLike. */
export interface PageFetcher {
  get(url: string, options?: { accept?: string; maxBytes?: number }): Promise<FetchedText | { url: string; failed: string; status?: number }>;
  stats(): { requests: number; notModified: number; reused?: number; bytes: number; failed: number; perHostPeak: number };
}

/** robots.txt as read for one user agent. site/robots.ts parses it and re-exports this type. */
export interface Robots {
  rules: Array<{ allow: boolean; path: string }>;
  crawlDelayMs?: number;
}

/** Why a crawl stopped before its plan was done (the fetcher's share of SiteManifest.stoppedBy). */
export type CrawlStop = "bytes" | "wall" | "rate-limit" | "network";

/**
 * What createPageFetcher returns: a PageFetcher the manifest can also steer. robots.txt is read through
 * the fetcher itself, so its rules and Crawl-delay arrive after the fetcher exists (setRobots).
 */
export interface CrawlFetcher extends PageFetcher {
  /** "lockstep-docs/<version>", the agent robots.txt is read for. */
  readonly userAgent: string;
  /** The budget the fetcher enforces, clamped. The manifest plans pages against the same numbers. */
  readonly budget: Readonly<CrawlBudget>;
  setRobots(robots: Robots): void;
  /** Set once the crawl stopped on a budget or on five failures in a row; later gets fail without a request. */
  stoppedBy(): CrawlStop | undefined;
}

export function isCrawlFetcher(fetcher: PageFetcher): fetcher is CrawlFetcher {
  const candidate = fetcher as Partial<CrawlFetcher>;
  return typeof candidate.setRobots === "function" && typeof candidate.stoppedBy === "function";
}

/** True for the failure arm of PageFetcher.get. */
export function isFetchFailure(value: FetchedText | { url: string; failed: string; status?: number }): value is { url: string; failed: string; status?: number } {
  return "failed" in value;
}

const MIB = 1024 * 1024;
/** Hard ceiling on requests in flight per host (design decision D13). */
export const MAX_PER_HOST = 4;
/** --max-pages raises maxPages to at most this. */
export const MAX_PAGES_CEILING = 10_000;

export const DEFAULT_CRAWL_BUDGET: Readonly<CrawlBudget> = Object.freeze({
  maxPages: 2_000,
  maxBytes: 400 * MIB,
  wallMs: 1_200_000,
  perHostConcurrency: MAX_PER_HOST,
  minIntervalMs: 0,
});

/** The defaults with `partial` laid over them, clamped: concurrency 1 to 4, pages 1 to 10,000, nothing negative. */
export function crawlBudget(partial: Partial<CrawlBudget> = {}): CrawlBudget {
  const pick = (key: Exclude<keyof CrawlBudget, "reuseFreshMs">): number => {
    const value = partial[key];
    return typeof value === "number" && Number.isFinite(value) ? value : DEFAULT_CRAWL_BUDGET[key];
  };
  return {
    maxPages: Math.max(1, Math.min(MAX_PAGES_CEILING, Math.floor(pick("maxPages")))),
    maxBytes: Math.max(1, pick("maxBytes")),
    wallMs: Math.max(1, pick("wallMs")),
    perHostConcurrency: Math.max(1, Math.min(MAX_PER_HOST, Math.floor(pick("perHostConcurrency")))),
    minIntervalMs: Math.max(0, pick("minIntervalMs")),
    ...(typeof partial.reuseFreshMs === "number" && partial.reuseFreshMs > 0 ? { reuseFreshMs: partial.reuseFreshMs } : {}),
  };
}

/** Failures in a row on one host that stop the crawl. */
export const HOST_FAILURE_LIMIT = 5;
/** The longest Retry-After the fetcher waits. */
export const MAX_RETRY_AFTER_MS = 60_000;
const DEFAULT_PAGE_BYTES = 20 * MIB;
const REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_ACCEPT = "text/markdown, text/html;q=0.9, text/plain;q=0.8, */*;q=0.1";

/** What the store keeps per URL. Only 200 answers are stored. */
interface StoredPage {
  url: string;
  status: number;
  contentType: string;
  text: string;
  lastModified?: string;
  headers?: Record<string, string>;
}

interface HostState {
  active: number;
  waiters: Array<() => void>;
  /** performance.now() before which the next request on this host may not start. */
  nextStart: number;
  failuresInRow: number;
  rateLimitedInRow: number;
}

/** Retry-After as delta seconds or an HTTP date, in ms; undefined when absent or unreadable. */
export function retryAfterMs(value: string | undefined, nowMs: number): number | undefined {
  if (value === undefined) return undefined;
  const text = value.trim();
  if (/^\d+$/.test(text)) return Number(text) * 1000;
  const at = Date.parse(text);
  return Number.isFinite(at) ? Math.max(0, at - nowMs) : undefined;
}

const sleep = (ms: number): Promise<void> => (ms > 0 ? new Promise((done) => setTimeout(done, ms)) : Promise.resolve());

type Failure = { url: string; failed: string; status?: number };

export function createPageFetcher(ctx: RuntimeContext, store: FactStore, budget: CrawlBudget, robots?: Robots): CrawlFetcher {
  const limits = crawlBudget(budget);
  const userAgent = `lockstep-docs/${ctx.version}`;
  const started = performance.now();
  const hosts = new Map<string, HostState>();
  const counters = { requests: 0, notModified: 0, reused: 0, bytes: 0, failed: 0, perHostPeak: 0 };
  let rules: Robots | undefined = robots;
  let stopped: CrawlStop | undefined;

  const interval = (): number => Math.max(limits.minIntervalMs, rules?.crawlDelayMs ?? 0);
  const hostOf = (host: string): HostState => {
    let state = hosts.get(host);
    if (!state) {
      state = { active: 0, waiters: [], nextStart: 0, failuresInRow: 0, rateLimitedInRow: 0 };
      hosts.set(host, state);
    }
    return state;
  };

  const acquire = async (state: HostState): Promise<void> => {
    while (state.active >= limits.perHostConcurrency) await new Promise<void>((wake) => state.waiters.push(wake));
    state.active += 1;
    counters.perHostPeak = Math.max(counters.perHostPeak, state.active);
  };
  const release = (state: HostState): void => {
    state.active -= 1;
    state.waiters.shift()?.();
  };
  /** Reserve this host's next start time. The reservation, not the slot, carries the Crawl-delay. */
  const pace = async (state: HostState): Promise<void> => {
    const gap = interval();
    if (gap <= 0) return;
    const now = performance.now();
    const at = Math.max(now, state.nextStart);
    state.nextStart = at + gap;
    await sleep(at - now);
  };

  const checkBudget = (): CrawlStop | undefined => {
    if (stopped) return stopped;
    if (counters.bytes >= limits.maxBytes) stopped = "bytes";
    else if (performance.now() - started >= limits.wallMs) stopped = "wall";
    return stopped;
  };

  const hostFailure = (state: HostState, rateLimited: boolean): void => {
    state.failuresInRow += 1;
    if (rateLimited) state.rateLimitedInRow += 1;
    if (state.failuresInRow >= HOST_FAILURE_LIMIT && !stopped) stopped = state.rateLimitedInRow > 0 ? "rate-limit" : "network";
  };
  const hostSuccess = (state: HostState): void => {
    state.failuresInRow = 0;
    state.rateLimitedInRow = 0;
  };

  const readStore = (key: StoreKey): { page: StoredPage; etag?: string; fresh: boolean; storedAt: string } | undefined => {
    try {
      const known = store.get<StoredPage>(key);
      if (!known || known.failed) return undefined;
      return { page: known.value, ...(known.etag !== undefined ? { etag: known.etag } : {}), fresh: known.fresh, storedAt: known.storedAt };
    } catch (error) {
      if (error instanceof OfflineMiss) return undefined;
      throw error;
    }
  };

  const fromStore = (page: StoredPage, etag: string | undefined): FetchedText => ({
    url: page.url,
    status: page.status,
    contentType: page.contentType,
    text: page.text,
    ...(etag !== undefined ? { etag } : {}),
    ...(page.lastModified !== undefined ? { lastModified: page.lastModified } : {}),
    fromCache: true,
    bytes: Buffer.byteLength(page.text),
    ...(page.headers !== undefined ? { headers: { ...page.headers } } : {}),
  });

  const fail = (url: string, failed: string, status?: number): Failure => {
    counters.failed += 1;
    return { url, failed, ...(status !== undefined ? { status } : {}) };
  };

  /** One request, with the one Retry-After retry. The caller holds the host slot. */
  const send = async (href: string, host: string, state: HostState, known: ReturnType<typeof readStore>, options: { accept?: string; maxBytes?: number }): Promise<FetchedText | Failure> => {
    const conditional = known?.fresh ? known : undefined;
    let retried = false;
    for (;;) {
      await pace(state);
      const stop = checkBudget();
      if (stop) return fail(href, `crawl stopped: ${stop}`);
      const remainingWall = limits.wallMs - (performance.now() - started);
      const maxBodyBytes = Math.max(1, Math.min(options.maxBytes ?? DEFAULT_PAGE_BYTES, limits.maxBytes - counters.bytes));
      const policy: Partial<NetPolicy> = {
        mode: "read-only",
        redirects: "same-origin",
        allowHosts: [host],
        httpsOnly: true,
        maxBodyBytes,
        timeoutMs: Math.max(1, Math.min(REQUEST_TIMEOUT_MS, remainingWall)),
      };
      const headers: Record<string, string> = { "user-agent": userAgent, accept: options.accept ?? DEFAULT_ACCEPT };
      if (conditional && conditional.etag === undefined && conditional.page.lastModified !== undefined) headers["if-modified-since"] = conditional.page.lastModified;
      counters.requests += 1;
      let result: FetchResult;
      try {
        result = await ctx.http(href, { headers, policy, ...(conditional?.etag !== undefined ? { etag: conditional.etag } : {}) });
      } catch (error) {
        if (error instanceof NetRefused) {
          // A refusal by policy (scheme, host, redirect, size) is about this URL, not about the host's health.
          if (error.code === "timeout") hostFailure(state, false);
          if (error.code === "too-large" && maxBodyBytes < (options.maxBytes ?? DEFAULT_PAGE_BYTES)) stopped ??= "bytes";
          return fail(href, `${error.code}: ${error.detail}`);
        }
        hostFailure(state, false);
        return fail(href, error instanceof Error ? error.message : String(error));
      }
      counters.bytes += result.body.byteLength;
      const status = result.status;
      if (status === 304 && conditional) {
        counters.notModified += 1;
        hostSuccess(state);
        return fromStore(conditional.page, conditional.etag);
      }
      if (status === 429 || status === 503) {
        const wait = retryAfterMs(result.headers["retry-after"], Date.now());
        if (!retried && wait !== undefined) {
          retried = true;
          await sleep(Math.min(MAX_RETRY_AFTER_MS, wait, Math.max(0, limits.wallMs - (performance.now() - started))));
          continue;
        }
        hostFailure(state, true);
        return fail(href, `HTTP ${status}${retried ? " after one retry" : ""}`, status);
      }
      if (status >= 500) {
        hostFailure(state, false);
        return fail(href, `HTTP ${status}`, status);
      }
      hostSuccess(state);
      if (status < 200 || status >= 300) return fail(href, `HTTP ${status}`, status);
      const text = result.text();
      const contentType = result.headers["content-type"] ?? "";
      const etag = result.headers.etag;
      const lastModified = result.headers["last-modified"];
      const kept: Record<string, string> = {};
      for (const [name, value] of Object.entries(result.headers)) if (name !== "set-cookie") kept[name] = value;
      if (status === 200) store.put<StoredPage>({ kind: "http", url: href }, { url: result.url, status, contentType, text, headers: kept, ...(lastModified !== undefined ? { lastModified } : {}) }, etag);
      return {
        url: result.url,
        status,
        contentType,
        text,
        ...(etag !== undefined ? { etag } : {}),
        ...(lastModified !== undefined ? { lastModified } : {}),
        fromCache: false,
        bytes: result.body.byteLength,
        headers: kept,
      };
    }
  };

  const get: PageFetcher["get"] = async (raw, options = {}) => {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return fail(raw, "not a URL");
    }
    url.hash = "";
    const href = url.href;
    if (url.protocol !== "https:" && url.protocol !== "http:") return fail(href, `refusing a ${url.protocol} URL`);
    if (rules && url.pathname !== "/robots.txt" && !robotsAllows(rules, url.pathname + url.search)) return fail(href, "robots");
    const known = readStore({ kind: "http", url: href });
    if (store.offline) return known ? fromStore(known.page, known.etag) : fail(href, "offline: not in the snapshot");
    // A page stored less than budget.reuseFreshMs ago is used without asking the server again (a warm run).
    const reuse = limits.reuseFreshMs ?? 0;
    if (known?.fresh && reuse > 0 && ctx.now().getTime() - Date.parse(known.storedAt) < reuse) {
      counters.reused += 1;
      return fromStore(known.page, known.etag);
    }
    if (stopped) return fail(href, `crawl stopped: ${stopped}`);
    const state = hostOf(url.host);
    await acquire(state);
    try {
      return await send(href, url.host, state, known, options);
    } finally {
      release(state);
    }
  };

  return {
    userAgent,
    budget: limits,
    get,
    stats: () => ({ ...counters }),
    setRobots(next: Robots): void {
      rules = next;
    },
    stoppedBy: () => stopped,
  };
}
