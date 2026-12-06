// Markdoc, as Stripe serves it (design PR 9 sections 4.3 and 6.2 M, X8; exemplar-docs-gold 3.2). The rendered
// page shows one code tab at a time, and the `.md` twin keeps 1 curl block, but the page's inline script holds
// the whole Markdoc render tree: `window.__INITIAL_STATE__ = {"article": {"format": "markdoc", ...}}`. In it,
// each operation's samples sit in an `ApirefCodegenSnippet` node (method, endpoint), one `ApirefCodeTab` child
// per language and flavor, each holding a `Fence` node whose attributes carry `language`, `flavor` and the
// sample as `plaintext`. Response samples are `Fence` nodes inside `ApiCodeResponse`. MEASURED on
// docs.stripe.com/api/customers/create (2026-12-01): 6 snippets of 14 tabs (84 fences) and 7 response fences;
// the server renders 1 `pre`. The platform count is the number of Fence nodes in the tree.
import { operationKey, type OperationKey } from "../../match/key.js";
import type { EndpointRef, PageRef, Rendition, SiteManifest } from "../types.js";
import type { FetchedPage, PageExtraction, PlatformAdapter, RawBlock, RawGroup } from "./types.js";
import { jsonObjectAfter as jsonAfter, parseHtml, scripts } from "./html.js";
import { extractGeneric, htmlExtraction } from "./generic.js";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** html.ts jsonObjectAfter, typed as the JSON this adapter walks. */
export function jsonObjectAfter(script: string, marker: string): JsonObject | undefined {
  return jsonAfter(script, marker) as JsonObject | undefined;
}

/** A Markdoc render node: `{"$$mdtype": "Tag", name, attributes, children}`. */
interface Tag {
  name: string;
  attributes: JsonObject;
  children: Json[];
}

function tagOf(node: Json): Tag | undefined {
  if (!isObject(node) || node.$$mdtype !== "Tag" || typeof node.name !== "string") return undefined;
  return { name: node.name, attributes: isObject(node.attributes) ? node.attributes : {}, children: Array.isArray(node.children) ? node.children : [] };
}

const STATE_MARKER = "__INITIAL_STATE__";

/** The render-tree roots of the article: its content, then the lazily loaded sections before and after it. */
function articleRoots(state: JsonObject): { article: JsonObject; roots: Json[] } | undefined {
  const article = state.article;
  if (!isObject(article)) return undefined;
  const roots: Json[] = [];
  if (article.content !== undefined) roots.push(article.content);
  const lazy = article.lazilyLoadedContent;
  if (isObject(lazy)) for (const side of ["before", "after"]) if (Array.isArray(lazy[side])) roots.push(...(lazy[side] as Json[]));
  return { article, roots };
}

/** The text of a Fence with no plaintext: its CodeLine children joined by newlines, inline tags by their plaintext. */
export function codeLinesText(fence: Tag): string {
  const inline = (node: Json): string => {
    if (typeof node === "string") return node;
    const tag = tagOf(node);
    if (!tag) return "";
    const own = tag.attributes.__md_code_plaintext;
    if (typeof own === "string") return own;
    return tag.children.map(inline).join("");
  };
  return fence.children
    .map((child) => tagOf(child))
    .filter((tag): tag is Tag => tag?.name === "CodeLine")
    .map((line) => line.children.map(inline).join(""))
    .join("\n");
}

function fenceCode(fence: Tag): string {
  const plain = fence.attributes.plaintext;
  return typeof plain === "string" ? plain : codeLinesText(fence);
}

/** "/v1/customers/:id" as Stripe's Endpoint tags write it, in the {id} template form. */
function templatePath(path: string): string {
  return path.replace(/:([A-Za-z_][\w]*)/g, "{$1}");
}

function keyOf(method: Json | undefined, path: Json | undefined): OperationKey | undefined {
  if (typeof method !== "string" || typeof path !== "string") return undefined;
  try {
    return operationKey(method, templatePath(path));
  } catch {
    return undefined;
  }
}

interface Section {
  title?: string;
  route?: string;
  operation?: OperationKey;
}

function extractMarkdoc(page: FetchedPage): PageExtraction {
  const html = page.renditions.find((entry) => entry.rendition === "html");
  if (!html) {
    // A local Markdoc source or a twin: read like any Markdown page. The render tree exists only in the HTML.
    const read = extractGeneric(page);
    return { ...read, notes: [...read.notes, "no HTML rendition: the Markdoc render tree lives in the page's script"] };
  }
  const parsed = parseHtml(html.text);
  let found: { state: JsonObject; line: number } | undefined;
  for (const script of scripts(parsed)) {
    if (!script.text.includes(STATE_MARKER)) continue;
    const state = jsonObjectAfter(script.text, STATE_MARKER);
    if (state) {
      found = { state, line: script.line };
      break;
    }
  }
  const tree = found ? articleRoots(found.state) : undefined;
  if (!found || !tree) {
    const rendered = htmlExtraction(parsed, { file: page.ref.url, rendition: "html" });
    return { ...rendered, generatedFromSpec: true, notes: [...rendered.notes, "no Markdoc render tree in the page's scripts: rendered code only, no platform count"] };
  }

  const line = found.line;
  const file = page.ref.url;
  const groups: RawGroup[] = [];
  const endpoints: EndpointRef[] = [];
  const notes: string[] = [];
  const sections: Section[] = [];
  let fences = 0;
  let snippets = 0;
  if (tree.article.format !== undefined && tree.article.format !== "markdoc") notes.push(`article format is ${String(tree.article.format)}, read as Markdoc`);

  const endpoint = (operation: OperationKey | undefined): void => {
    if (!operation) return;
    const [method, path] = [operation.slice(0, operation.indexOf(" ")), operation.slice(operation.indexOf(" ") + 1)];
    if (!endpoints.some((entry) => entry.method === method && entry.path === path)) endpoints.push({ method, path, file, line, source: "page-data" });
  };
  const blockOf = (fence: Tag, section: Section, tab?: RawBlock["tab"], title?: string): RawBlock | undefined => {
    fences += 1;
    const code = fenceCode(fence);
    if (!code.trim()) return undefined;
    const language = typeof fence.attributes.language === "string" ? fence.attributes.language : "";
    const flavor = typeof fence.attributes.flavor === "string" ? fence.attributes.flavor : undefined;
    return {
      lang: language.toLowerCase(),
      code,
      line,
      rendition: "html",
      headingPath: section.title ? [section.title] : [],
      info: [language, flavor].filter(Boolean).join(" "),
      ...(title ? { title } : {}),
      ...(tab ? { tab } : {}),
    };
  };

  const visit = (node: Json, section: Section, inResponse: boolean): void => {
    if (Array.isArray(node)) {
      for (const child of node) visit(child, section, inResponse);
      return;
    }
    const tag = tagOf(node);
    if (!tag) return;
    const attrs = tag.attributes;
    switch (tag.name) {
      case "ApiSection": {
        const ep = isObject(attrs.endpoint) ? attrs.endpoint : undefined;
        const operation = keyOf(ep?.method, ep?.uri);
        const next: Section = {
          ...(typeof attrs.title === "string" ? { title: attrs.title } : {}),
          ...(typeof attrs.route === "string" ? { route: attrs.route } : {}),
          ...(operation ? { operation } : {}),
        };
        sections.push(next);
        endpoint(operation);
        for (const child of tag.children) visit(child, next, false);
        return;
      }
      case "Endpoint":
        endpoint(keyOf(attrs.method, attrs.path));
        return;
      case "ApiCodeResponse":
        for (const child of tag.children) visit(child, section, true);
        return;
      case "ApirefCodegenSnippet": {
        snippets += 1;
        const operation = keyOf(attrs.method, attrs.endpoint) ?? section.operation;
        endpoint(operation);
        const group = `ApirefCodegenSnippet:${operation ?? `#${snippets}`}`;
        const blocks: RawBlock[] = [];
        for (const child of tag.children) {
          const tab = tagOf(child);
          if (!tab) continue;
          if (tab.name !== "ApirefCodeTab") {
            visit(child, section, inResponse);
            continue;
          }
          const id = typeof tab.attributes.id === "string" ? tab.attributes.id : undefined;
          for (const inner of tab.children) {
            const fence = tagOf(inner);
            if (fence?.name !== "Fence") {
              visit(inner, section, inResponse);
              continue;
            }
            const language = typeof fence.attributes.language === "string" ? fence.attributes.language : (id?.split("__")[0] ?? "");
            const flavor = typeof fence.attributes.flavor === "string" ? fence.attributes.flavor : id?.split("__")[1];
            const block = blockOf(fence, section, { group, label: language, ...(flavor ? { flavor } : {}) });
            if (block) blocks.push(block);
          }
        }
        // Stripe generates these from its spec; the snippet node states the operation, so the group is spec-bound.
        if (blocks.length) groups.push({ blocks, source: operation ? "spec-samples" : "platform-tabs", ...(operation ? { operation } : {}) });
        return;
      }
      case "Fence": {
        const block = blockOf(tag, section, undefined, inResponse ? "Response" : undefined);
        if (!block) return;
        const operation = inResponse ? section.operation : undefined;
        groups.push({ blocks: [block], source: operation ? "spec-samples" : "single", ...(operation ? { operation } : {}) });
        return;
      }
      default:
        for (const child of tag.children) visit(child, section, inResponse);
    }
  };
  for (const root of tree.roots) visit(root, {}, false);

  // One operation section on the page: it is the page's endpoint. A page that holds several (Stripe loads the
  // neighbouring operations into the same page) names none, so no group is bound to the wrong one.
  const operations = sections.filter((section) => section.operation);
  const own = operations.length === 1 ? operations[0] : undefined;
  const pageEndpoint = own?.operation ? endpoints.find((entry) => `${entry.method} ${entry.path}` === own.operation) : undefined;
  if (!own && operations.length > 1) notes.push(`${operations.length} operation sections on one page: groups are bound by their own snippet, no page endpoint`);
  if (fences === 0) notes.push("the Markdoc render tree holds no Fence node");
  return { groups, params: [], endpoints, ...(pageEndpoint ? { pageEndpoint } : {}), platformCount: fences, generatedFromSpec: true, notes };
}

export const markdocAdapter: PlatformAdapter = {
  id: "markdoc",
  wants(ref: PageRef, _site: SiteManifest): Rendition[] {
    // The twin keeps 1 of the page's code blocks; the render tree is only in the HTML, so it is always fetched.
    return ref.url.startsWith("http") ? ["html"] : ["local-file"];
  },
  extract: extractMarkdoc,
};
