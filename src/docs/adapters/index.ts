// The adapter table and the count check (design PR 9 sections 3.5 and 4.3). Placeholder written by stage
// T0 so the parallel stages compile against these names; stage C2 (c2-adapters) replaces every body.
import type { FetchedPage, PageExtraction, PlatformAdapter } from "./types.js";
import type { Platform, SiteManifest } from "../types.js";

/** Filled by stage C2. Until then no platform has an adapter. */
export const ADAPTERS: Readonly<Record<Platform, PlatformAdapter>> = {} as Readonly<Record<Platform, PlatformAdapter>>;

export function adapterFor(platform: Platform): PlatformAdapter {
  throw new Error(`not built: stage c2-adapters (adapterFor ${platform})`);
}

/** Runs the site's adapter, then the count check; on a failed check falls back to the generic adapter and keeps the larger
 *  result, marked ok: false when it is still below 98 percent of platformCount. */
export function extractPage(page: FetchedPage, site: SiteManifest): PageExtraction & { adapter: Platform; ok: boolean } {
  void page;
  void site;
  throw new Error("not built: stage c2-adapters (extractPage)");
}
