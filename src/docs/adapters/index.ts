// The adapter table and the count check (design PR 9 sections 3.5 and 4.3). An adapter returns the raw blocks
// of one page; the count check compares them with the platform's own number of code blocks on the page. When
// an adapter reads fewer than 98 percent of that number, the generic adapter reads every rendition, the larger
// block set is kept, and the page is marked not ok when it is still short. Blocks of a page that is not ok are
// not judged (extraction-incomplete); model.ts records the page in DocsModel.extraction.
import type { Platform, SiteManifest } from "../types.js";
import type { FetchedPage, PageExtraction, PlatformAdapter } from "./types.js";
import { blockCount, extractGeneric, genericAdapter } from "./generic.js";
import { mintlifyAdapter } from "./mintlify.js";
import { fernAdapter } from "./fern.js";
import { readmeAdapter } from "./readme.js";
import { docusaurusAdapter } from "./docusaurus.js";
import { redocAdapter } from "./redoc.js";

/** Markdoc points at the generic adapter until stage M adds its row. */
export const ADAPTERS: Readonly<Record<Platform, PlatformAdapter>> = {
  mintlify: mintlifyAdapter,
  fern: fernAdapter,
  readme: readmeAdapter,
  docusaurus: docusaurusAdapter,
  redoc: redocAdapter,
  markdoc: genericAdapter,
  generic: genericAdapter,
};

export function adapterFor(platform: Platform): PlatformAdapter {
  return ADAPTERS[platform] ?? genericAdapter;
}

/** Share of the platform count an extraction must reach. */
export const COUNT_SHARE = 0.98;

/** Blocks needed for a page whose platform states `platformCount` blocks. */
export function blocksNeeded(platformCount: number): number {
  return Math.ceil(COUNT_SHARE * platformCount);
}

/** Runs the site's adapter, then the count check; on a failed check falls back to the generic adapter and keeps the larger
 *  result, marked ok: false when it is still below 98 percent of platformCount. */
export function extractPage(page: FetchedPage, site: SiteManifest): PageExtraction & { adapter: Platform; ok: boolean } {
  const adapter = adapterFor(site.platform);
  const read = adapter.extract(page);
  const blocks = blockCount(read);
  if (read.platformCount === undefined || blocks >= blocksNeeded(read.platformCount)) return { ...read, adapter: adapter.id, ok: true };

  const need = blocksNeeded(read.platformCount);
  const fallback = adapter.id === "generic" ? read : extractGeneric(page);
  const fallbackBlocks = blockCount(fallback);
  const keepFallback = fallbackBlocks > blocks;
  const kept = keepFallback ? fallback : read;
  const keptBlocks = keepFallback ? fallbackBlocks : blocks;
  const pageEndpoint = kept.pageEndpoint ?? read.pageEndpoint;
  const note = `count check: ${adapter.id} read ${blocks} of ${read.platformCount} blocks the platform states (${need} needed); generic read ${fallbackBlocks}; kept ${keepFallback ? "generic" : adapter.id}`;
  return {
    ...kept,
    // The platform's own count stays the measure, whichever reader's blocks are kept.
    platformCount: read.platformCount,
    // A generic reading carries no page facts of its own; the adapter's are kept.
    ...(pageEndpoint ? { pageEndpoint } : {}),
    generatedFromSpec: read.generatedFromSpec || kept.generatedFromSpec,
    notes: [...read.notes, ...(keepFallback ? fallback.notes : []), note],
    adapter: keepFallback ? "generic" : adapter.id,
    ok: keptBlocks >= need,
  };
}

export { blockCount, extractGeneric } from "./generic.js";
