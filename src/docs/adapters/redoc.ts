// Redoc (design PR 9 section 4.3, founder decision D3). A Redoc page is always generated from a spec. The spec
// is either embedded (a page built by redoc-cli keeps it in `const __redoc_state = {...}` inside a script,
// MEASURED on docs.lob.com: 103 operations with 627 samples) or linked (`<redoc spec-url=...>`, or a spec the
// manifest found, given here as the `spec-samples` rendition). Samples are read through PR 3: the spec is
// lowered once and each operation's OperationHints.codeSamples become one group bound to that operation.
// The platform count is the number of `x-codeSamples` (or `x-code-samples`) entries on the spec's path
// operations, counted on the raw document. With no spec, the rendered samples are read the generic way.
import type { EndpointRef, PageRef, Rendition, SiteManifest } from "../types.js";
import type { FetchedPage, PageExtraction, PlatformAdapter, RawGroup } from "./types.js";
import { openApi } from "../../graph/lower.js";
import { elements, parseHtml, scripts } from "./html.js";
import { htmlExtraction } from "./generic.js";

const METHODS = new Set(["get", "put", "post", "delete", "options", "head", "patch", "trace", "query"]);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The spec object inside `const __redoc_state = {...};`, or undefined. */
export function embeddedRedocSpec(script: string): Record<string, unknown> | undefined {
  const at = script.indexOf("__redoc_state");
  if (at < 0) return undefined;
  const open = script.indexOf("{", at);
  if (open < 0) return undefined;
  // The state is one JSON object; find its end by bracket depth outside strings.
  let depth = 0;
  let inString = false;
  for (let i = open; i < script.length; i += 1) {
    const ch = script[i];
    if (inString) {
      if (ch === "\\") i += 1;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          const state: unknown = JSON.parse(script.slice(open, i + 1));
          const spec = isObject(state) && isObject(state.spec) ? state.spec.data : undefined;
          return isObject(spec) ? spec : undefined;
        } catch {
          return undefined;
        }
      }
    }
  }
  return undefined;
}

/** Number of sample entries on the path operations of a raw spec. */
export function rawSampleCount(root: Record<string, unknown>): number {
  let count = 0;
  if (!isObject(root.paths)) return 0;
  for (const item of Object.values(root.paths)) {
    if (!isObject(item)) continue;
    for (const [method, operation] of Object.entries(item)) {
      if (!METHODS.has(method) || !isObject(operation)) continue;
      for (const name of ["x-codeSamples", "x-code-samples"]) {
        const list = operation[name];
        if (Array.isArray(list)) count += list.length;
      }
    }
  }
  return count;
}

function summaryOf(root: Record<string, unknown>, method: string, path: string): string | undefined {
  const item = isObject(root.paths) ? root.paths[path] : undefined;
  const operation = isObject(item) ? item[method.toLowerCase()] : undefined;
  return isObject(operation) && typeof operation.summary === "string" ? operation.summary : undefined;
}

interface SpecSource {
  name: string;
  text: string;
  parsed?: Record<string, unknown>;
  rendition: Rendition;
  line?: number;
}

function samplesFromSpec(source: SpecSource, file: string): Pick<PageExtraction, "groups" | "endpoints" | "platformCount" | "notes"> {
  let lowered: ReturnType<typeof openApi>;
  try {
    lowered = openApi(source.name, { text: source.text, ...(source.parsed ? { parsed: source.parsed } : {}) });
  } catch (error) {
    return { groups: [], endpoints: [], notes: [`the spec could not be read: ${(error as Error).message}`] };
  }
  const root = lowered.doc.root as Record<string, unknown>;
  const groups: RawGroup[] = [];
  const endpoints: EndpointRef[] = [];
  for (const operation of lowered.graph.operations.values()) {
    const samples = operation.grouping.hints?.codeSamples ?? [];
    if (!samples.length) continue;
    const { method, path } = operation.route;
    const summary = summaryOf(root, method, path);
    const headingPath = [...operation.grouping.tags.slice(0, 1), summary ?? operation.key];
    endpoints.push({ method: method.toUpperCase(), path, file, line: source.line ?? 0, source: "heading" });
    const group = `x-codeSamples:${operation.key}`;
    groups.push({
      source: "spec-samples",
      operation: operation.key,
      blocks: samples.map((sample) => ({
        lang: sample.lang.toLowerCase(),
        ...(sample.label ? { title: sample.label } : {}),
        code: sample.source,
        ...(source.line !== undefined ? { line: source.line } : {}),
        rendition: source.rendition,
        headingPath,
        info: `${sample.lang} ${sample.pointer}`,
        tab: { group, label: sample.label ?? sample.lang },
      })),
    });
  }
  return { groups, endpoints, platformCount: rawSampleCount(root), notes: [] };
}

function extractRedoc(page: FetchedPage): PageExtraction {
  const html = page.renditions.find((entry) => entry.rendition === "html");
  const linked = page.renditions.find((entry) => entry.rendition === "spec-samples");
  const parsed = html ? parseHtml(html.text) : undefined;
  let source: SpecSource | undefined;
  if (parsed) {
    for (const script of scripts(parsed)) {
      const spec = embeddedRedocSpec(script.text);
      if (spec) {
        source = { name: `redoc-state:${page.ref.url}`, text: JSON.stringify(spec), parsed: spec, rendition: "html", line: script.line };
        break;
      }
    }
  }
  if (!source && linked) source = { name: `redoc-spec:${linked.url}`, text: linked.text, rendition: "spec-samples" };
  if (source) {
    const read = samplesFromSpec(source, page.ref.url);
    return { groups: read.groups, params: [], endpoints: read.endpoints, ...(read.platformCount !== undefined ? { platformCount: read.platformCount } : {}), generatedFromSpec: true, notes: read.notes };
  }
  if (!parsed) return { groups: [], params: [], endpoints: [], generatedFromSpec: true, notes: ["no HTML and no spec rendition"] };
  const rendered = htmlExtraction(parsed, { file: page.ref.url, rendition: "html" });
  const specUrl = elements(parsed.root).find((element) => element.tag === "redoc" && element.attrs["spec-url"])?.attrs["spec-url"];
  const notes = ["no embedded or linked spec: rendered samples only, no platform count"];
  if (specUrl) notes.push(`the page links its spec at ${specUrl}; the manifest did not hand it over as a spec-samples rendition`);
  return { ...rendered, generatedFromSpec: true, notes };
}

export const redocAdapter: PlatformAdapter = {
  id: "redoc",
  wants(ref: PageRef, _site: SiteManifest): Rendition[] {
    return ref.url.startsWith("http") ? ["html", "spec-samples"] : ["local-file"];
  },
  extract: extractRedoc,
};
