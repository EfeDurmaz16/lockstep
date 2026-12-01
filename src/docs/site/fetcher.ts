// The page fetcher: the narrow port the site reader depends on (design PR 9 sections 3.5 and 4.2).
// The interfaces are written by stage T0; stage C1 (c1-site) writes createPageFetcher.
import type { FactStore } from "../../org/store.js";
import type { RuntimeContext } from "../../runtime/context.js";
import type { CrawlBudget } from "../types.js";

export interface FetchedText {
  url: string;
  status: number;
  contentType: string;
  text: string;
  etag?: string;
  lastModified?: string;
  fromCache: boolean;
  bytes: number;
}

/** The narrow port the site reader depends on. Production builds it on RuntimeContext.http; the legacy shim builds it on a FetchLike. */
export interface PageFetcher {
  get(url: string, options?: { accept?: string; maxBytes?: number }): Promise<FetchedText | { url: string; failed: string; status?: number }>;
  stats(): { requests: number; notModified: number; bytes: number; failed: number; perHostPeak: number };
}

/** robots.txt as read for one user agent. site/robots.ts (stage C1) parses it and re-exports this type. */
export interface Robots {
  rules: Array<{ allow: boolean; path: string }>;
  crawlDelayMs?: number;
}

/** NetPolicy used: mode read-only, redirects same-origin, allowHosts [origin host], httpsOnly except loopback.
 *  Conditional GET: FactStore key { kind: "http", url } keeps etag and body hash (PR 2 store, 24 hour time to live). */
export function createPageFetcher(ctx: RuntimeContext, store: FactStore, budget: CrawlBudget, robots?: Robots): PageFetcher {
  void ctx;
  void store;
  void budget;
  void robots;
  throw new Error("not built: stage c1-site (createPageFetcher)");
}
