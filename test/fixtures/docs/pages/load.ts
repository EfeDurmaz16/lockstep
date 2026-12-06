// Loads recorded docs pages for the adapter tests. Each file starts with a `<!-- lockstep fixture ... -->`
// header (or `#` lines in YAML) naming the site, URL, date and license; the header is removed, so block lines
// count from the first line of the recorded text.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { contentDigest } from "../../../../src/source/document.js";
import type { FetchedPage } from "../../../../src/docs/adapters/types.js";
import type { PageKind, Platform, Rendition, SiteManifest } from "../../../../src/docs/types.js";

const ROOT = dirname(fileURLToPath(import.meta.url));

/** The recorded text of a fixture, header removed. */
export function recorded(path: string): string {
  const text = readFileSync(join(ROOT, path), "utf8");
  if (text.startsWith("<!-- lockstep fixture")) return text.slice(text.indexOf("-->\n") + 4);
  if (text.startsWith("# lockstep fixture")) return text.replace(/^(#[^\n]*\n)+/, "");
  return text;
}

/** The URL the header names. */
export function recordedUrl(path: string): string {
  const match = /^(?:#\s*)?url: (\S+)$/m.exec(readFileSync(join(ROOT, path), "utf8"));
  if (!match?.[1]) throw new Error(`${path}: no url in the fixture header`);
  return match[1];
}

const CONTENT_TYPE: Record<Rendition, string> = {
  "llms-full": "text/markdown",
  "md-twin": "text/markdown",
  "accept-md": "text/markdown",
  html: "text/html",
  "local-file": "text/markdown",
  "spec-samples": "application/yaml",
};

/** A fetched page made of recorded renditions; the page URL is the first rendition's. */
export function recordedPage(renditions: Array<[Rendition, string]>, kind: PageKind = "reference-hand"): FetchedPage {
  const [first] = renditions;
  if (!first) throw new Error("a page needs a rendition");
  return {
    ref: { url: recordedUrl(first[1]).replace(/\.md$/, ""), kind, foundBy: ["user"] },
    renditions: renditions.map(([rendition, path]) => {
      const text = recorded(path);
      return { rendition, url: recordedUrl(path), contentType: CONTENT_TYPE[rendition], text, hash: contentDigest(text) };
    }),
  };
}

/** The part of a site manifest extractPage reads. */
export function siteOf(platform: Platform): SiteManifest {
  return {
    schema: "lockstep.site/v1",
    origin: "https://docs.test",
    scope: "/",
    platform,
    fingerprint: [],
    robots: { fetched: false, disallowed: 0 },
    llms: { nested: [] },
    sitemaps: [],
    specs: [],
    pages: [],
    budget: { maxPages: 2000, maxBytes: 400 * 1024 * 1024, wallMs: 1_200_000, perHostConcurrency: 4, minIntervalMs: 0 },
    skipped: [],
    complete: true,
  };
}
