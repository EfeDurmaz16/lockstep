// ReadMe (design PR 9 section 4.3). Measured on docs.readme.com (2026-12-01): the page renders its Markdown
// server side, and every code block sits in a `CodeTabs` container whose toolbar holds one button per tab
// (`value` is the language, the text the label) and whose inner part holds one `pre` per tab. The page data
// is the JSON in `<script id="ssr-props">`: `document.api` names the method and path of a reference page and
// embeds the OpenAPI document, whose operation may carry `x-codeSamples` or `x-readme.code-samples`. The
// request snippets of a reference page are generated in the browser from the spec (the server page holds a
// placeholder `pre.CodeSnippet`), so they are not blocks here. The platform count is the number of tab
// buttons plus the number of samples the operation declares.
import { operationKey } from "../../match/key.js";
import type { EndpointRef, PageRef, Rendition, SiteManifest } from "../types.js";
import type { FetchedPage, PageExtraction, PlatformAdapter, RawBlock, RawGroup } from "./types.js";
import { classList, closest, codeLanguage, elements, hasClass, headingPaths, isInside, parseHtml, preCode, scripts, textOf, type HtmlElement } from "./html.js";
import { htmlExtraction } from "./generic.js";

interface SsrDocument {
  api?: { method?: string; path?: string; schema?: unknown };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function ssrDocument(text: string): SsrDocument | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isObject(parsed) || !isObject(parsed.document)) return undefined;
    const api = parsed.document.api;
    if (!isObject(api)) return {};
    return {
      api: {
        ...(typeof api.method === "string" ? { method: api.method } : {}),
        ...(typeof api.path === "string" ? { path: api.path } : {}),
        schema: api.schema,
      },
    };
  } catch {
    return undefined;
  }
}

/**
 * Samples the operation declares in the embedded spec. Read from the raw document because ReadMe's own
 * `x-readme.code-samples` is not in PR 3's OperationHints.codeSamples (a core change request, see the stage
 * report); one operation is read, so the whole spec is not lowered per page.
 */
function operationSamples(schema: unknown, method: string, path: string): { count: number; samples: Array<{ lang: string; code: string; label?: string }> } {
  if (!isObject(schema) || !isObject(schema.paths)) return { count: 0, samples: [] };
  const item = schema.paths[path];
  const operation = isObject(item) ? item[method.toLowerCase()] : undefined;
  if (!isObject(operation)) return { count: 0, samples: [] };
  const lists: unknown[] = [operation["x-codeSamples"], operation["x-code-samples"], isObject(operation["x-readme"]) ? operation["x-readme"]["code-samples"] : undefined];
  let count = 0;
  const samples: Array<{ lang: string; code: string; label?: string }> = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (!isObject(entry)) continue;
      count += 1;
      const lang = typeof entry.lang === "string" ? entry.lang : typeof entry.language === "string" ? entry.language : "";
      const code = typeof entry.source === "string" ? entry.source : typeof entry.code === "string" ? entry.code : undefined;
      const label = typeof entry.label === "string" ? entry.label : typeof entry.name === "string" ? entry.name : undefined;
      if (code !== undefined) samples.push({ lang, code, ...(label ? { label } : {}) });
    }
  }
  return { count, samples };
}

function extractReadme(page: FetchedPage): PageExtraction {
  const html = page.renditions.find((entry) => entry.rendition === "html");
  if (!html) return { groups: [], params: [], endpoints: [], generatedFromSpec: false, notes: ["no HTML rendition"] };
  const parsed = parseHtml(html.text);
  const headings = headingPaths(parsed);
  const groups: RawGroup[] = [];
  const endpoints: EndpointRef[] = [];
  const notes: string[] = [];
  let platformCount = 0;
  let pageEndpoint: EndpointRef | undefined;
  let generatedFromSpec = false;

  const ssr = scripts(parsed).find((script) => script.attrs.id === "ssr-props");
  const document = ssr ? ssrDocument(ssr.text) : undefined;
  if (ssr && !document) notes.push("ssr-props is not readable JSON");
  if (document?.api?.method && document.api.path) {
    generatedFromSpec = true;
    pageEndpoint = { method: document.api.method.toUpperCase(), path: document.api.path, file: page.ref.url, line: ssr!.line, source: "page-data" };
    endpoints.push(pageEndpoint);
    const { count, samples } = operationSamples(document.api.schema, document.api.method, document.api.path);
    platformCount += count;
    if (samples.length) {
      const group = `x-codeSamples:${pageEndpoint.method} ${pageEndpoint.path}`;
      groups.push({
        source: "spec-samples",
        operation: operationKey(pageEndpoint.method, pageEndpoint.path),
        blocks: samples.map((sample) => ({
          lang: sample.lang.toLowerCase(),
          ...(sample.label ? { title: sample.label } : {}),
          code: sample.code,
          line: ssr!.line,
          rendition: "spec-samples",
          headingPath: [],
          info: sample.lang,
          tab: { group, label: sample.label ?? sample.lang },
        })),
      });
    }
    notes.push("reference snippets are generated in the browser from the spec; only declared samples are read");
  }

  const tabSets = elements(parsed.root).filter((element) => hasClass(element, "CodeTabs"));
  for (const tabs of tabSets) {
    const inner = elements(tabs);
    const buttons = inner.filter((element) => element.tag === "button" && closest(element, (node) => hasClass(node, "CodeTabs-toolbar")) !== undefined && isInside(element, tabs));
    const pres = inner.filter((element) => element.tag === "pre" && closest(element, (node) => hasClass(node, "CodeTabs-inner")) !== undefined);
    platformCount += buttons.length;
    const group = `CodeTabs@${tabs.line}`;
    const blocks: RawBlock[] = pres.map((pre, index) => {
      const button = buttons[index];
      const label = button ? textOf(button).trim() : undefined;
      const lang = (button?.attrs.value ?? "").toLowerCase() || codeLanguage(pre);
      return {
        lang,
        ...(label ? { title: label } : {}),
        code: preCode(pre),
        line: pre.line,
        rendition: "html",
        headingPath: headings.get(tabs) ?? [],
        info: lang,
        tab: { group, label: label || lang },
      };
    });
    if (blocks.length) groups.push({ blocks, source: blocks.length > 1 ? "platform-tabs" : "single" });
  }

  const inTabs = (pre: HtmlElement): boolean => tabSets.some((tabs) => isInside(pre, tabs));
  const placeholder = (pre: HtmlElement): boolean => hasClass(pre, "CodeSnippet") || closest(pre, (node) => classList(node).some((name) => name.startsWith("rm-Playground"))) !== undefined;
  const rest = htmlExtraction(parsed, { file: page.ref.url, rendition: "html", headings, skip: (pre) => inTabs(pre) || placeholder(pre) });
  groups.push(...rest.groups);
  endpoints.push(...rest.endpoints);
  return { groups, params: rest.params, endpoints, ...(pageEndpoint ? { pageEndpoint } : {}), platformCount, generatedFromSpec, notes };
}

export const readmeAdapter: PlatformAdapter = {
  id: "readme",
  wants(ref: PageRef, _site: SiteManifest): Rendition[] {
    return ref.url.startsWith("http") ? ["html"] : ["local-file"];
  },
  extract: extractReadme,
};
