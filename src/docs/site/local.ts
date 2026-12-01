// A folder of docs, or one file, read as a site (design PR 9 section 3.5). readLocalDocs is moved
// (copied) from the v1 docs-check source.ts:16-39; the v1 file is deleted (stage F2).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { contentDigest } from "../../source/document.js";
import type { FetchedPage } from "../adapters/types.js";
import { pageKindOf } from "../manifest.js";
import type { PageRef, SiteManifest } from "../types.js";
import { crawlBudget } from "./fetcher.js";

export type LocalDocFormat = "markdown" | "mdx" | "html" | "text";

export interface LocalDocsOptions {
  /**
   * More extensions read as plain text (".rst", ".adoc", ".txt"). The docs engine reads Markdown, MDX and HTML only;
   * the legacy callers (the routes view, github readDocs) also read the plain-text formats v1 read.
   */
  plainText?: readonly string[];
}

/** The plain-text extensions the v1 routes view read beside Markdown and HTML (src/routes/docs.ts at d4db4fc8). */
export const LEGACY_TEXT_EXTENSIONS: readonly string[] = [".txt", ".rst", ".adoc"];
export interface LocalDocFile {
  /** Relative to the root; for one file, the path as given. */
  file: string;
  text: string;
  format: LocalDocFormat;
}

const DOC_EXTENSIONS: Record<string, LocalDocFormat> = {
  ".md": "markdown",
  ".markdown": "markdown",
  ".mdx": "mdx",
  ".html": "html",
  ".htm": "html",
};

const SKIP_DIRS = new Set(["node_modules", ".git", ".next", ".turbo", ".cache", "dist", "build", "vendor"]);

/** Read every Markdown, MDX and HTML file under a folder, or one file. Paths are relative to the root. */
export function readLocalDocs(target: string, options: LocalDocsOptions = {}): LocalDocFile[] {
  const root = resolve(target);
  const stat = statSync(root);
  const plain = new Set((options.plainText ?? []).map((extension) => extension.toLowerCase()));
  const formatOf = (name: string): LocalDocFormat | undefined => {
    const extension = extname(name).toLowerCase();
    return DOC_EXTENSIONS[extension] ?? (plain.has(extension) ? "text" : undefined);
  };
  if (stat.isFile()) {
    const format = formatOf(root);
    if (!format) throw new Error(`${target} is not a .md, .mdx or .html file`);
    return [{ file: target, text: readFileSync(root, "utf8"), format }];
  }
  const pages: LocalDocFile[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith(".") && entry.isDirectory()) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(full);
        continue;
      }
      const format = formatOf(entry.name);
      if (format) pages.push({ file: relative(root, full), text: readFileSync(full, "utf8"), format });
    }
  };
  walk(root);
  return pages;
}

function contentTypeOf(format: LocalDocFormat): string {
  return format === "html" ? "text/html" : format === "text" ? "text/plain" : "text/markdown";
}

function refOf(file: LocalDocFile): PageRef {
  return { url: file.file, kind: pageKindOf(file.file, file.text), hash: contentDigest(file.text), foundBy: ["local"] };
}

/** The manifest of a local folder or file: every page found, platform generic, nothing skipped, complete. */
export function localSiteManifest(target: string): SiteManifest {
  const files = readLocalDocs(target);
  return {
    schema: "lockstep.site/v1",
    origin: resolve(target),
    scope: "",
    platform: "generic",
    fingerprint: [],
    robots: { fetched: false, disallowed: 0 },
    llms: { nested: [] },
    sitemaps: [],
    specs: [],
    pages: files.map(refOf),
    budget: crawlBudget(),
    skipped: [],
    complete: true,
  };
}

/** The pages of a local site, one rendition each ("local-file"), in manifest order. Files are read as they are yielded. */
export async function* localPages(target: string, site: SiteManifest): AsyncGenerator<FetchedPage> {
  const root = resolve(target);
  const single = statSync(root).isFile();
  for (const ref of site.pages) {
    const path = single ? root : join(root, ref.url);
    const text = readFileSync(path, "utf8");
    const format = DOC_EXTENSIONS[extname(path).toLowerCase()] ?? "markdown";
    yield { ref, renditions: [{ rendition: "local-file", url: ref.url, contentType: contentTypeOf(format), text, hash: contentDigest(text) }] };
  }
}
