// The generic adapter (design PR 9 section 4.3): Markdown fences, and HTML `pre` (and multi-line `code` with
// a language class) read through the shared HTML reader. Adjacent blocks with different labels under one
// heading form a group. It has no platform count. It is also the fallback extractPage runs when a platform
// adapter falls short of the platform's own count, and the reader GitBook, Scalar-hosted and Stoplight pages
// go through (scope cut X10). htmlExtraction is shared with the platform adapters for blocks outside their
// own containers, so the page walk exists once.
import type { EndpointRef, PageRef, ParamDoc, Rendition, SiteManifest } from "../types.js";
import type { FetchedPage, PageExtraction, PlatformAdapter, RawBlock, RawGroup } from "./types.js";
import { codeLanguage, headingPaths, parseHtml, preCode, textOf, type HtmlElement, type HtmlNode, type HtmlPage } from "./html.js";
import { extractMarkdownPage, headingLocation, interpretTable, proseEndpoints, tabLabel, type TableRow } from "./markdown.js";

type Rendering = FetchedPage["renditions"][number];

const MARKDOWN_RENDITIONS: ReadonlySet<Rendition> = new Set(["llms-full", "md-twin", "accept-md"]);

/** True when a rendition holds Markdown or MDX rather than HTML. */
export function isMarkdownRendition(rendering: Pick<Rendering, "rendition" | "contentType" | "url" | "text">): boolean {
  if (MARKDOWN_RENDITIONS.has(rendering.rendition)) return true;
  if (rendering.rendition === "spec-samples") return false;
  const type = rendering.contentType.toLowerCase();
  if (type.includes("markdown") || type.includes("mdx")) return true;
  if (type.includes("html")) return false;
  if (/\.(md|mdx|markdown)$/i.test(rendering.url)) return true;
  if (/\.html?$/i.test(rendering.url)) return false;
  return !/^\s*(<!doctype html|<html\b)/i.test(rendering.text);
}

export interface HtmlExtractOptions {
  file: string;
  rendition: Rendition;
  /** Blocks inside these elements are left to the platform adapter that reads them. */
  skip?: (pre: HtmlElement) => boolean;
  /** The heading paths, when the caller computed them already. */
  headings?: Map<HtmlElement, string[]>;
}

const NO_PROSE = new Set(["script", "style", "template", "noscript", "pre", "button", "svg", "title", "head"]);

function insideTag(node: HtmlNode, tags: ReadonlySet<string>): boolean {
  for (let parent = node.parent; parent; parent = parent.parent) if (tags.has(parent.tag)) return true;
  return false;
}

function firstTextLine(element: HtmlElement): number {
  const stack: HtmlNode[] = [...element.children];
  while (stack.length) {
    const node = stack.shift()!;
    if (node.kind === "text") {
      if (node.text.trim()) return node.line;
      continue;
    }
    stack.unshift(...node.children);
  }
  return element.line;
}

/** Is this element a code block? A `pre`, or a multi-line `code` with a language class that no `pre` holds. */
function codeBlockElement(element: HtmlElement): boolean {
  if (element.tag === "pre") return !insideTag(element, new Set(["pre"]));
  if (element.tag !== "code" || insideTag(element, new Set(["pre"]))) return false;
  return codeLanguage(element) !== "" && textOf(element).includes("\n");
}

/** Code blocks, parameter tables and endpoint mentions of an HTML page, grouped by adjacency. */
export function htmlExtraction(page: HtmlPage, options: HtmlExtractOptions): PageExtraction {
  const { file, rendition } = options;
  const headings = options.headings ?? headingPaths(page);
  const placed: Array<{ block: RawBlock; mark: number }> = [];
  const params: ParamDoc[] = [];
  const endpoints: EndpointRef[] = [];
  let mark = 0;
  let lastProse: string | undefined;
  const skipBlock = new Set<HtmlElement>();

  const visit = (node: HtmlNode): void => {
    if (node.kind === "text") {
      const text = node.text.trim();
      if (!text || insideTag(node, NO_PROSE) || insideTag(node, new Set(["table"]))) return;
      mark += 1;
      lastProse = text.replace(/\s+/g, " ").slice(-200);
      text.split("\n").forEach((line, index) => endpoints.push(...proseEndpoints(line, file, node.line + index, "prose")));
      return;
    }
    if (/^h[1-6]$/.test(node.tag)) {
      mark += 1;
      lastProse = undefined;
      const text = textOf(node).replace(/\s+/g, " ").trim();
      endpoints.push(...proseEndpoints(text, file, node.line, "heading"));
      return;
    }
    if (node.tag === "table") {
      tableParams(node, headings.get(node) ?? [], file, params);
      mark += 1;
      return;
    }
    if (NO_PROSE.has(node.tag) && node.tag !== "pre") return;
    if (codeBlockElement(node)) {
      if (options.skip?.(node) || skipBlock.has(node)) return;
      const title = node.attrs["data-title"] ?? node.children.find((child): child is HtmlElement => child.kind === "element" && child.tag === "code")?.attrs["data-title"];
      placed.push({
        block: {
          lang: codeLanguage(node),
          ...(title !== undefined ? { title } : {}),
          code: preCode(node),
          line: firstTextLine(node),
          rendition,
          headingPath: headings.get(node) ?? [],
          info: codeLanguage(node),
          ...(lastProse ? { commentBefore: lastProse, proseBefore: lastProse } : {}),
        },
        mark,
      });
      lastProse = undefined;
      return;
    }
    for (const child of node.children) visit(child);
  };
  visit(page.root);

  return { groups: groupAdjacent(placed), params, endpoints, generatedFromSpec: false, notes: [] };
}

function tableParams(table: HtmlElement, headingPath: string[], file: string, into: ParamDoc[]): void {
  const rows: TableRow[] = [];
  let header: string[] | undefined;
  const cellOf = (cell: HtmlElement): string => {
    let out = "";
    const walk = (node: HtmlNode): void => {
      if (node.kind === "text") out += node.text;
      else if (node.tag === "code") out += `\`${textOf(node)}\``;
      else node.children.forEach(walk);
    };
    walk(cell);
    return out.trim();
  };
  const trs: HtmlElement[] = [];
  const collect = (node: HtmlNode): void => {
    if (node.kind !== "element") return;
    if (node.tag === "tr") trs.push(node);
    else if (node.tag !== "table" || node === table) node.children.forEach(collect);
  };
  collect(table);
  for (const tr of trs) {
    const cells = tr.children.filter((child): child is HtmlElement => child.kind === "element" && (child.tag === "th" || child.tag === "td"));
    const isHeader = !header && cells.some((cell) => cell.tag === "th");
    if (isHeader) header = cells.map(cellOf);
    else rows.push({ cells: cells.map(cellOf), line: tr.line });
  }
  if (!header) return;
  const location = headingLocation(headingPath.at(-1) ?? "");
  into.push(...interpretTable(header, rows, { file, ...(location ? { location } : {}), nested: false }));
}

function groupAdjacent(placed: Array<{ block: RawBlock; mark: number }>): RawGroup[] {
  const groups: RawGroup[] = [];
  let open: { group: RawGroup; mark: number; heading: string; labels: Set<string> } | undefined;
  for (const { block, mark } of placed) {
    const heading = block.headingPath.join("\u0000");
    const label = tabLabel(block);
    if (open && open.mark === mark && open.heading === heading && !open.labels.has(label)) {
      open.group.blocks.push(block);
      open.labels.add(label);
      continue;
    }
    open = { group: { blocks: [block], source: "single" }, mark, heading, labels: new Set([label]) };
    groups.push(open.group);
  }
  for (const group of groups) {
    if (group.blocks.length < 2) continue;
    group.source = "adjacent-fences";
    const id = `adjacent-fences@${group.blocks[0]!.line ?? 0}`;
    for (const block of group.blocks) block.tab = { group: id, label: tabLabel(block) };
  }
  return groups;
}

/** One rendition read the generic way: Markdown fences, or HTML code elements. */
export function extractRendition(rendering: Rendering, file: string): PageExtraction {
  if (rendering.rendition === "spec-samples") return { groups: [], params: [], endpoints: [], generatedFromSpec: true, notes: ["a spec rendition has no generic reading"] };
  if (isMarkdownRendition(rendering)) {
    const { frontmatterKeys: _keys, ...extraction } = extractMarkdownPage(rendering.text, { file, rendition: rendering.rendition });
    return extraction;
  }
  return htmlExtraction(parseHtml(rendering.text), { file, rendition: rendering.rendition });
}

export function blockCount(extraction: Pick<PageExtraction, "groups">): number {
  let count = 0;
  for (const group of extraction.groups) count += group.blocks.length;
  return count;
}

/** Reads every rendition the generic way and keeps the one with the most blocks (the first on a tie). */
export function extractGeneric(page: FetchedPage): PageExtraction {
  let best: PageExtraction | undefined;
  for (const rendering of page.renditions) {
    const extraction = extractRendition(rendering, page.ref.url);
    if (!best || blockCount(extraction) > blockCount(best)) best = extraction;
  }
  return best ?? { groups: [], params: [], endpoints: [], generatedFromSpec: false, notes: ["the page has no rendition"] };
}

export const genericAdapter: PlatformAdapter = {
  id: "generic",
  wants(ref: PageRef, _site: SiteManifest): Rendition[] {
    return ref.url.startsWith("http") ? ["md-twin", "accept-md", "html"] : ["local-file"];
  },
  extract: extractGeneric,
};
