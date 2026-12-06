// Docusaurus (design PR 9 section 4.3). Measured on docusaurus.io and jestjs.io (2026-12-01): every code
// block is an element whose class holds the token `theme-code-block` (with `language-<x>`), wrapping one
// `pre` whose lines are `token-line` elements ended by `<br>`. Tabs are a `theme-tabs-container` (or
// `tabs-container`) with `li[role=tab]` labels and `div[role=tabpanel]` panels in the same order. Pages have
// no Markdown twin (`.md` answers 404, exemplar 3.2). The platform count is the number of `theme-code-block`
// elements. Pages of the OpenAPI docs plugin are marked by its `openapi` class names (INFERRED: no plugin page
// was measured); every other page is hand-written.
import type { PageRef, Rendition, SiteManifest } from "../types.js";
import type { FetchedPage, PageExtraction, PlatformAdapter, RawBlock, RawGroup } from "./types.js";
import { classList, closest, codeLanguage, elements, hasClass, headingPaths, isInside, parseHtml, preCode, textOf, type HtmlElement } from "./html.js";
import { extractRendition, htmlExtraction } from "./generic.js";

function titleOf(container: HtmlElement): string | undefined {
  const title = elements(container).find((element) => classList(element).some((name) => name.startsWith("codeBlockTitle")));
  const text = title ? textOf(title).trim() : "";
  return text || undefined;
}

function languageOf(container: HtmlElement, pre: HtmlElement | undefined): string {
  for (const name of classList(container)) {
    const match = /^language-([\w+#.-]+)$/.exec(name);
    if (match?.[1]) return match[1].toLowerCase();
  }
  return pre ? codeLanguage(pre) : "";
}

function extractDocusaurus(page: FetchedPage): PageExtraction {
  const html = page.renditions.find((entry) => entry.rendition === "html");
  if (!html) {
    const other = page.renditions[0];
    return other ? { ...extractRendition(other, page.ref.url), notes: ["no HTML rendition: read the generic way"] } : { groups: [], params: [], endpoints: [], generatedFromSpec: false, notes: ["no rendition"] };
  }
  const parsed = parseHtml(html.text);
  const headings = headingPaths(parsed);
  const all = elements(parsed.root);
  const codeBlocks = all.filter((element) => hasClass(element, "theme-code-block"));
  const tabContainers = all.filter((element) => hasClass(element, "theme-tabs-container") || hasClass(element, "tabs-container"));
  const generatedFromSpec = all.some((element) => classList(element).some((name) => name === "theme-api-markdown" || /^openapi[-_]/.test(name)));

  const blockOf = (container: HtmlElement, tab?: RawBlock["tab"]): RawBlock => {
    const pre = elements(container).find((element) => element.tag === "pre");
    const lang = languageOf(container, pre);
    const title = titleOf(container);
    return {
      lang,
      ...(title ? { title } : {}),
      code: pre ? preCode(pre) : textOf(container).trim(),
      line: (pre ?? container).line,
      rendition: "html",
      headingPath: headings.get(container) ?? [],
      info: lang,
      ...(tab ? { tab } : {}),
    };
  };

  // Each code block belongs to its innermost tabs container, if any.
  const owner = new Map<HtmlElement, HtmlElement>();
  for (const block of codeBlocks) {
    const container = closest(block, (node) => tabContainers.includes(node));
    if (container) owner.set(block, container);
  }
  const groups: RawGroup[] = [];
  const done = new Set<HtmlElement>();
  for (const block of codeBlocks) {
    if (done.has(block)) continue;
    const container = owner.get(block);
    if (!container) {
      groups.push({ blocks: [blockOf(block)], source: "single" });
      done.add(block);
      continue;
    }
    const inner = elements(container);
    const labels = inner.filter((element) => element.attrs.role === "tab" && closest(element, (node) => tabContainers.includes(node)) === container).map((element) => textOf(element).trim());
    const panels = inner.filter((element) => element.attrs.role === "tabpanel" && closest(element, (node) => tabContainers.includes(node)) === container);
    const id = `tabs@${container.line}`;
    const blocks: RawBlock[] = [];
    for (const member of codeBlocks.filter((candidate) => owner.get(candidate) === container)) {
      const panelIndex = panels.findIndex((panel) => isInside(member, panel));
      const label = (panelIndex >= 0 ? labels[panelIndex] : undefined) ?? languageOf(member, undefined);
      blocks.push(blockOf(member, { group: id, label }));
      done.add(member);
    }
    groups.push({ blocks, source: "platform-tabs" });
  }
  // Prose, tables and endpoint mentions; code blocks were read above.
  const rest = htmlExtraction(parsed, { file: page.ref.url, rendition: "html", headings, skip: (pre) => codeBlocks.some((block) => isInside(pre, block)) });
  groups.push(...rest.groups);
  return { groups, params: rest.params, endpoints: rest.endpoints, platformCount: codeBlocks.length, generatedFromSpec, notes: [] };
}

export const docusaurusAdapter: PlatformAdapter = {
  id: "docusaurus",
  wants(ref: PageRef, _site: SiteManifest): Rendition[] {
    return ref.url.startsWith("http") ? ["html"] : ["local-file"];
  },
  extract: extractDocusaurus,
};
