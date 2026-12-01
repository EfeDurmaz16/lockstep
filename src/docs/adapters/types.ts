// The port between a docs platform and the docs model (design PR 9 section 3.5). An adapter returns the
// raw blocks of one page; model.ts turns them into TabGroup and DocBlock, so an adapter never classifies
// or lowers.
import type { OperationKey } from "../../match/key.js";
import type { Digest } from "../../source/document.js";
import type { EndpointRef, PageRef, ParamDoc, Platform, Rendition, SiteManifest, TabGroup } from "../types.js";

export interface FetchedPage {
  ref: PageRef;
  renditions: Array<{ rendition: Rendition; url: string; contentType: string; text: string; hash: Digest }>;
}

export interface RawBlock {
  lang: string;
  title?: string;
  code: string;
  line?: number;
  tab?: { group: string; label: string; flavor?: string };
  rendition: Rendition;
  headingPath: string[];
  info: string;
  /** The line before the block: an HTML or MDX comment (fence contract keys) or a prose line. */
  commentBefore?: string;
  /** The last prose sentence before the block, when no other block sits between (bind.ts prose-verb and adjacency). */
  proseBefore?: string;
}

export interface RawGroup {
  blocks: RawBlock[];
  source: TabGroup["source"];
  /** The operation the platform binds the group to (spec x-codeSamples, a Fern endpoint, a ReadMe api page). */
  operation?: OperationKey;
}

/** PLAN writes extract(page): TabGroup[]. The raw form is returned here, and model.ts turns it into TabGroup and DocBlock. */
export interface PageExtraction {
  groups: RawGroup[];
  params: ParamDoc[];
  endpoints: EndpointRef[];
  pageEndpoint?: EndpointRef;
  /** The platform's own number of code blocks on this page, when the page data states it. */
  platformCount?: number;
  generatedFromSpec: boolean;
  notes: string[];
}

export interface PlatformAdapter {
  id: Platform;
  /** Renditions this adapter needs for a page, in order of preference. */
  wants(ref: PageRef, site: SiteManifest): Rendition[];
  extract(page: FetchedPage): PageExtraction;
}
