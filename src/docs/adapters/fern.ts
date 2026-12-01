// Fern (design PR 9 section 4.3; exemplar-docs-gold 3.2). The rendered page carries its code samples as the
// props of an Astro island (`<astro-island props="...">`, the EndpointIsland): per example, a `snippets`
// record of language to samples with `language`, `install`, `code` (MEASURED on ElevenLabs, Brevo, Cohere).
// The `.md` twin holds raw HTTP only, so the SDK calls exist only in the island (ElevenLabs: the twin has 9
// raw HTTP blocks, the island 18 samples with `client.textToSpeech.convert`). The twin is read for prose:
// parameter lists and endpoint mentions. The platform count is the number of samples in the island.
import type { EndpointRef, PageRef, Rendition, SiteManifest } from "../types.js";
import type { FetchedPage, PageExtraction, PlatformAdapter, RawBlock, RawGroup } from "./types.js";
import { elements, isInside, parseHtml, type HtmlElement } from "./html.js";
import { extractMarkdownPage } from "./markdown.js";
import { htmlExtraction, isMarkdownRendition } from "./generic.js";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function isObject(value: unknown): value is { [key: string]: Json } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Reverses Astro's prop serialization: every value is `[type, value]`, where 0 is a plain value (an object's
 * fields serialized in turn) and 1 an array of serialized values; Map (4) and Set (5) come back as arrays.
 * Types Fern does not use (RegExp, Date, URL, typed arrays) come back as their raw value.
 */
export function reviveAstroProps(raw: unknown): Json {
  if (!Array.isArray(raw)) {
    if (isObject(raw)) return Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, reviveAstroProps(value)]));
    return raw as Json;
  }
  const [type, value] = raw as [number, unknown];
  if (type === 0) return isObject(value) ? reviveAstroProps(value) : (value as Json) ?? null;
  if ((type === 1 || type === 4 || type === 5) && Array.isArray(value)) return value.map((item) => reviveAstroProps(item));
  return (value as Json) ?? null;
}

interface FernSample {
  language: string;
  code: string;
  name?: string;
  install?: string;
}

interface FernEndpoint {
  id?: string;
  method?: string;
  path?: string;
  examples: Array<{ samples: FernSample[] }>;
}

function samplesOf(value: Json | undefined): FernSample[] {
  const out: FernSample[] = [];
  const take = (entry: Json, fallbackLanguage: string): void => {
    if (!isObject(entry)) return;
    const code = entry.code;
    const language = typeof entry.language === "string" ? entry.language : fallbackLanguage;
    // An entry with no code is still a sample the platform counts; it yields no block, so the count check sees it.
    if (typeof code !== "string") return;
    out.push({
      language,
      code,
      ...(typeof entry.name === "string" && entry.name ? { name: entry.name } : {}),
      ...(typeof entry.install === "string" && entry.install ? { install: entry.install } : {}),
    });
  };
  if (Array.isArray(value)) for (const entry of value) take(entry, "");
  else if (isObject(value)) for (const [language, list] of Object.entries(value)) if (Array.isArray(list)) for (const entry of list) take(entry, language);
  return out;
}

function countSamples(value: Json | undefined): number {
  if (Array.isArray(value)) return value.filter(isObject).length;
  if (isObject(value)) return Object.values(value).reduce<number>((sum, list) => sum + (Array.isArray(list) ? list.filter(isObject).length : 0), 0);
  return 0;
}

function pathOf(path: Json | undefined): string | undefined {
  if (typeof path === "string") return path;
  if (!Array.isArray(path)) return undefined;
  return path.map((part) => (isObject(part) ? (part.type === "pathParameter" ? `{${String(part.value)}}` : String(part.value ?? "")) : "")).join("");
}

/** Every object in the props that holds examples with snippets, with the number of samples the platform states. */
function endpointsIn(props: Json): Array<{ endpoint: FernEndpoint; count: number }> {
  const out: Array<{ endpoint: FernEndpoint; count: number }> = [];
  const seen = new Set<unknown>();
  const visit = (node: Json): void => {
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (!isObject(node) || seen.has(node)) return;
    seen.add(node);
    const examples = node.examples;
    if (Array.isArray(examples) && examples.some((example) => isObject(example) && (isObject(example.snippets) || Array.isArray(example.codeSamples)))) {
      let count = 0;
      const read: FernEndpoint["examples"] = [];
      // Fern keeps one example per documented response (200, then each error status) and repeats the same request
      // snippets in each: the page shows one request with several responses. An example whose samples repeat an
      // earlier example's exactly is that same request, read once (and counted once against the platform count).
      const seenSamples = new Set<string>();
      for (const example of examples) {
        if (!isObject(example)) continue;
        const samples = [...samplesOf(example.snippets), ...samplesOf(example.codeSamples)];
        const signature = JSON.stringify(samples.map((sample) => [sample.language, sample.name ?? "", sample.code]));
        if (samples.length && seenSamples.has(signature)) continue;
        seenSamples.add(signature);
        count += countSamples(example.snippets) + countSamples(example.codeSamples);
        read.push({ samples });
      }
      const path = pathOf(node.path);
      out.push({
        endpoint: {
          ...(typeof node.id === "string" ? { id: node.id } : {}),
          ...(typeof node.method === "string" ? { method: node.method.toUpperCase() } : {}),
          ...(path ? { path } : {}),
          examples: read,
        },
        count,
      });
      return;
    }
    for (const value of Object.values(node)) visit(value);
  };
  visit(props);
  return out;
}

function extractFern(page: FetchedPage): PageExtraction {
  const html = page.renditions.find((entry) => entry.rendition === "html");
  const twin = page.renditions.find((entry) => entry.rendition !== "html" && isMarkdownRendition(entry));
  const groups: RawGroup[] = [];
  const endpoints: EndpointRef[] = [];
  const notes: string[] = [];
  let platformCount: number | undefined;
  let pageEndpoint: EndpointRef | undefined;
  let generatedFromSpec = false;

  if (html) {
    const parsed = parseHtml(html.text);
    const islands: HtmlElement[] = [];
    for (const element of elements(parsed.root)) {
      if (element.tag !== "astro-island" || element.attrs.props === undefined) continue;
      let props: Json;
      try {
        props = reviveAstroProps(JSON.parse(element.attrs.props));
      } catch {
        notes.push(`island at line ${element.line}: props are not JSON`);
        continue;
      }
      const found = endpointsIn(props);
      if (!found.length) continue;
      islands.push(element);
      const title = isObject(props) && typeof props.pageTitle === "string" ? props.pageTitle : undefined;
      for (const { endpoint, count } of found) {
        platformCount = (platformCount ?? 0) + count;
        generatedFromSpec ||= endpoint.id !== undefined;
        if (endpoint.method && endpoint.path && !pageEndpoint) {
          pageEndpoint = { method: endpoint.method, path: endpoint.path, file: page.ref.url, line: element.line, source: "page-data" };
          endpoints.push(pageEndpoint);
        }
        endpoint.examples.forEach((example, index) => {
          const group = `${endpoint.id ?? "endpoint"}#${index}`;
          const perLanguage = new Map<string, number>();
          const blocks: RawBlock[] = [];
          for (const sample of example.samples) {
            const seen = perLanguage.get(sample.language) ?? 0;
            perLanguage.set(sample.language, seen + 1);
            const flavor = sample.name ?? (seen > 0 ? String(seen + 1) : undefined);
            const tab = { group, label: sample.language, ...(flavor !== undefined ? { flavor } : {}) };
            const base = { rendition: "html" as const, headingPath: title ? [title] : [], line: element.line };
            if (sample.install) blocks.push({ ...base, lang: "bash", code: sample.install, info: `${sample.language} install`, tab: { ...tab, flavor: "install" } });
            blocks.push({ ...base, lang: sample.language.toLowerCase(), ...(sample.name ? { title: sample.name } : {}), code: sample.code, info: sample.language, tab });
          }
          if (blocks.length) groups.push({ blocks, source: "platform-tabs" });
        });
      }
    }
    // Code outside the islands (guide prose); the island's own rendered copy is skipped.
    const rest = htmlExtraction(parsed, { file: page.ref.url, rendition: "html", skip: (pre) => islands.some((island) => isInside(pre, island)) });
    groups.push(...rest.groups);
    endpoints.push(...rest.endpoints);
  }

  let params: PageExtraction["params"] = [];
  if (twin) {
    const read = extractMarkdownPage(twin.text, { file: page.ref.url, rendition: twin.rendition });
    params = read.params;
    endpoints.push(...read.endpoints);
    generatedFromSpec ||= /^##\s+Types\s*$/m.test(twin.text);
    if (!html) {
      groups.push(...read.groups);
      notes.push("no HTML rendition: the twin's blocks are read, SDK samples in the island are not");
    }
  }
  return { groups, params, endpoints, ...(pageEndpoint ? { pageEndpoint } : {}), ...(platformCount !== undefined ? { platformCount } : {}), generatedFromSpec, notes };
}

export const fernAdapter: PlatformAdapter = {
  id: "fern",
  wants(ref: PageRef, _site: SiteManifest): Rendition[] {
    return ref.url.startsWith("http") ? ["html", "md-twin"] : ["local-file"];
  },
  extract: extractFern,
};
