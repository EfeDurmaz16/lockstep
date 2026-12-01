// The agent-docs audit (design PR 9 sections 3.7 and 9 X12): what an agent reading the site meets. The
// llms.txt links checked inside the crawl budget, the markdown twin compared with the HTML page by block
// count and SDK-call presence, and the spec the site advertises compared with the spec Lockstep was given
// and the one the SDK was built from. Facts, never judgments (decision D2): each issue states what was
// fetched or counted, and "not-comparable" is the answer when no fact can be compared.
import type { Evidence } from "../../findings/types.js";
import type { LineageFacts } from "../../triangulate/claims.js";
import { blocksOf, extractMarkdownPage } from "../adapters/markdown.js";
import type { FetchedText, PageFetcher } from "../site/fetcher.js";
import { parseLlmsIndex } from "../site/llms.js";
import type { DocBlock, DocsModel, PageRef, SpecLink } from "../types.js";
import type { DocsIssue } from "./types.js";

export interface AgentDocsFacts {
  /** links: distinct links in llms.txt and its nested indexes. unchecked: links not fetched (another origin, the budget spent, no answer). */
  llms: {
    present: boolean;
    links: number;
    dead: Array<{ url: string; status: number }>;
    fullIsIndex: boolean;
    unchecked: number;
    /** Set when the index was not read in this audit: its links, dead links and fullIsIndex are not measured. */
    notChecked?: "budget" | "no-answer";
  };
  /** lossy: a page whose twin lacks a language the HTML page shows a request example in, or holds no SDK call the page shows. */
  twins: { pages: number; withTwin: number; lossy: Array<{ page: string; htmlBlocks: number; twinBlocks: number; sdkCallsOnlyInHtml: boolean; missing: string[] }> };
  spec: { advertised?: SpecLink; sdkBuiltFrom?: string; same: "same" | "differs" | "not-comparable"; detail: string };
}

export interface AgentDocsOptions {
  /**
   * Requests this audit may send. Default: the site budget's maxPages less the requests the fetcher already sent,
   * and never fewer than AGENT_DOCS_MIN_REQUESTS, so a crawl that spent the page budget still reads llms.txt.
   */
  maxRequests?: number;
  /** Operations in the spec Lockstep was given, compared with SpecLink.operations. */
  specOperations?: number;
  /**
   * Each spec Lockstep was given, when there are several or their content is known: the advertised spec is the
   * same when it is one of them (by URL or content digest), and the merged operation count is not compared.
   */
  givenSpecs?: ReadonlyArray<{ url?: string; digest?: string; operations: number }>;
}

const MAX_INDEXES = 20;

function fetched(result: Awaited<ReturnType<PageFetcher["get"]>>): result is FetchedText {
  return !("failed" in result);
}

/** Link targets in an llms.txt (pages, nested indexes and spec files), read by the site's one llms reader. */
function llmsLinks(text: string, base: string): string[] {
  const index = parseLlmsIndex(text, new URL(base));
  return [...index.links.map((link) => link.url), ...index.nested, ...index.specs];
}

/** The info words of each fenced block in a markdown text, in order, read by the one markdown adapter. */
function fenceLangs(markdown: string, file: string): string[] {
  return blocksOf(extractMarkdownPage(markdown, { file, rendition: "md-twin" })).map((block) => block.lang.toLowerCase());
}

const hasSdkCall = (block: DocBlock): boolean => block.lowered.some((lowered) => lowered.kind === "sdk");

function sameUrl(a: string, b: string): boolean {
  try {
    const left = new URL(a);
    const right = new URL(b);
    left.hash = "";
    right.hash = "";
    return left.href === right.href;
  } catch {
    return a === b;
  }
}

function clip(text: string): string {
  return text.length > 240 ? `${text.slice(0, 237)}...` : text;
}

/** One budget for the whole audit, so no link and no twin is fetched past it. */
function budgeted(fetcher: PageFetcher, allowed: number): { get: PageFetcher["get"]; left: () => number } {
  let left = Math.max(0, allowed);
  return {
    get: (url, options) => {
      left -= 1;
      return fetcher.get(url, options);
    },
    left: () => left,
  };
}

function compareSpec(model: DocsModel, lineage: LineageFacts, options: AgentDocsOptions): AgentDocsFacts["spec"] {
  const advertised = model.site.specs.find((spec) => spec.sniffed === "openapi" || spec.sniffed === "swagger");
  const sdkBuilt = Object.entries(lineage.built).filter(([artifact]) => artifact.startsWith("sdk:"));
  const sdkBuiltFrom = sdkBuilt.map(([, built]) => built?.fromSpec).find((from): from is string => typeof from === "string");
  const base = { ...(sdkBuiltFrom !== undefined ? { sdkBuiltFrom } : {}) };
  if (!advertised) return { ...base, same: "not-comparable", detail: "the site advertises no spec" };

  const same: string[] = [];
  const differs: string[] = [];
  const given = lineage.spec;
  if (given?.url !== undefined && sameUrl(given.url, advertised.url)) same.push(`the advertised spec is the given spec's URL ${advertised.url}`);
  if (given?.digest !== undefined && advertised.sha256 !== undefined) {
    (given.digest === advertised.sha256 ? same : differs).push(`advertised ${advertised.sha256}, given ${given.digest}`);
  }
  if (given?.apiVersion !== undefined && advertised.version !== undefined) {
    (given.apiVersion === advertised.version ? same : differs).push(`advertised version ${advertised.version}, given ${given.apiVersion}`);
  }
  const givenSpecs = options.givenSpecs ?? [];
  const oneOfGiven = givenSpecs.find((spec) => (spec.url !== undefined && sameUrl(spec.url, advertised.url)) || (spec.digest !== undefined && spec.digest === advertised.sha256));
  if (oneOfGiven) same.push(`the advertised spec ${advertised.url} is one of the given specs`);
  else if (givenSpecs.length) {
    if (advertised.sha256 !== undefined && givenSpecs.every((spec) => spec.digest !== undefined)) differs.push(`advertised ${advertised.sha256}, given ${givenSpecs.map((spec) => spec.digest).join(", ")}`);
    if (advertised.operations !== undefined && !givenSpecs.some((spec) => spec.operations === advertised.operations)) differs.push(`advertised ${advertised.operations} operations, given ${givenSpecs.map((spec) => spec.operations).join(", ")}`);
  } else if (options.specOperations !== undefined && advertised.operations !== undefined) {
    (options.specOperations === advertised.operations ? same : differs).push(`advertised ${advertised.operations} operations, given ${options.specOperations}`);
  }
  // The SDK's own spec is compared by URL and version only: a generator's spec hash is of a transformed document.
  for (const [artifact, built] of sdkBuilt) {
    if (built?.fromSpec !== undefined && /^https?:/.test(built.fromSpec) && sameUrl(built.fromSpec, advertised.url)) same.push(`${artifact} was built from the advertised spec`);
    if (built?.apiVersion !== undefined && advertised.version !== undefined) {
      (built.apiVersion === advertised.version ? same : differs).push(`advertised version ${advertised.version}, ${artifact} built for ${built.apiVersion}`);
    }
  }
  if (differs.length) return { advertised, ...base, same: "differs", detail: differs.join("; ") };
  if (same.length) return { advertised, ...base, same: "same", detail: same.join("; ") };
  return { advertised, ...base, same: "not-comparable", detail: "no URL, hash, version or operation count to compare with" };
}

/** The requests agent-docs may always send, even after the crawl spent its page budget. */
export const AGENT_DOCS_MIN_REQUESTS = 100;

export async function auditAgentDocs(
  model: DocsModel,
  fetcher: PageFetcher,
  lineage: LineageFacts,
  options: AgentDocsOptions = {},
): Promise<{ facts: AgentDocsFacts; issues: DocsIssue[] }> {
  const issues: DocsIssue[] = [];
  const budget = budgeted(fetcher, options.maxRequests ?? Math.max(AGENT_DOCS_MIN_REQUESTS, model.site.budget.maxPages - fetcher.stats().requests));
  const origin = new URL(model.site.origin).origin;

  /* llms.txt: read the index and its nested indexes, then fetch each same-origin link once. */
  // The probe saw the index, so it is present whether or not this audit can read it again.
  const index = model.site.llms.index;
  const llms: AgentDocsFacts["llms"] = { present: index !== undefined, links: 0, dead: [], fullIsIndex: false, unchecked: 0 };
  if (index !== undefined) {
    const indexes = [index, ...model.site.llms.nested.filter((url) => url !== index)].slice(0, MAX_INDEXES);
    const links = new Set<string>();
    let indexText: string | undefined;
    for (const url of indexes) {
      if (budget.left() <= 0) {
        if (url === index) llms.notChecked = "budget";
        break;
      }
      const got = await budget.get(url, { accept: "text/plain, text/markdown" });
      if (!fetched(got) || got.status >= 400) {
        if (url === index) llms.notChecked = "no-answer";
        continue;
      }
      if (url === index) indexText = got.text;
      for (const link of llmsLinks(got.text, got.url)) links.add(link);
    }
    llms.links = links.size;
    for (const link of links) {
      if (new URL(link).origin !== origin || budget.left() <= 0) {
        llms.unchecked += 1;
        continue;
      }
      const got = await budget.get(link);
      const status = got.status;
      if (status === undefined) {
        llms.unchecked += 1;
        continue;
      }
      if (status >= 400) {
        llms.dead.push({ url: link, status });
        issues.push({
          kind: "llms-dead-link",
          blocks: [],
          found: `${link} answered ${status}`,
          expected: "a page an agent can read",
          evidence: [{ class: "executed-wire", source: "docs", file: index, anchor: link, excerpt: clip(`GET ${link} -> ${status}`) }],
          blame: "docs",
          severity: "low",
        });
      }
    }
    if (llms.present && model.site.llms.full === undefined && indexText !== undefined && budget.left() > 0) {
      const fullUrl = new URL("llms-full.txt", index).href;
      const got = await budget.get(fullUrl, { accept: "text/plain, text/markdown" });
      llms.fullIsIndex = fetched(got) && got.status < 400 && got.text.trim() === indexText.trim();
    }
  }

  /* Twins: the markdown twin against the HTML rendition of the same page. */
  const blocksByPage = new Map<string, DocBlock[]>();
  for (const block of model.blocks) blocksByPage.set(block.anchor.page, [...(blocksByPage.get(block.anchor.page) ?? []), block]);
  const pages = model.site.pages;
  const twins: AgentDocsFacts["twins"] = { pages: pages.length, withTwin: pages.filter((page) => page.mdTwin !== undefined).length, lossy: [] };
  for (const page of pages) {
    const twin = await twinCount(page, blocksByPage.get(page.url) ?? [], budget);
    if (!twin) continue;
    // Parity is by language, not by count: the HTML page repeats one request per documented response and shows a
    // hand-written and a generated sample of one language, while the twin writes each language once (Fern, MEASURED
    // on Cohere: 65 HTML blocks, 9 twin blocks, the same 9 languages).
    if (twin.missing.length || twin.sdkCallsOnlyInHtml) {
      twins.lossy.push({ page: page.url, htmlBlocks: twin.htmlBlocks, twinBlocks: twin.twinBlocks, sdkCallsOnlyInHtml: twin.sdkCallsOnlyInHtml, missing: twin.missing });
      const evidence: Evidence = {
        class: "artifact-diff",
        source: "docs",
        file: page.url,
        anchor: page.mdTwin,
        excerpt: clip(`HTML ${twin.htmlBlocks} code blocks, markdown twin ${twin.twinBlocks}${twin.missing.length ? `; no ${twin.missing.join(", ")} in the twin` : ""}${twin.sdkCallsOnlyInHtml ? "; SDK calls only in HTML" : ""}`),
      };
      const lacks = [...(twin.missing.length ? [`no ${twin.missing.join(", ")} sample`] : []), ...(twin.sdkCallsOnlyInHtml ? ["no SDK call"] : [])].join(" and ");
      issues.push({
        kind: "twin-lossy",
        blocks: twin.htmlIds,
        found: `the markdown twin has ${lacks}`,
        expected: `${twin.htmlLangs.join(", ")} as on the HTML page`,
        evidence: [evidence],
        blame: "docs",
        severity: "low",
      });
    }
  }

  /* The advertised spec. */
  const spec = compareSpec(model, lineage, options);
  if (spec.same === "differs" && spec.advertised) {
    issues.push({
      kind: "spec-advertised-differs",
      blocks: [],
      found: `the site advertises ${spec.advertised.url}`,
      expected: spec.detail,
      evidence: [{ class: "artifact-diff", source: "docs", file: spec.advertised.url, excerpt: clip(spec.detail) }],
      severity: "low",
    });
  }

  return { facts: { llms, twins, spec }, issues };
}

/** Block counts for one page with a twin and an HTML rendition. Undefined when there is nothing to compare. */
async function twinCount(
  page: PageRef,
  blocks: readonly DocBlock[],
  budget: { get: PageFetcher["get"]; left: () => number },
): Promise<{ htmlBlocks: number; twinBlocks: number; sdkCallsOnlyInHtml: boolean; htmlIds: string[]; htmlLangs: string[]; missing: string[] } | undefined> {
  if (page.mdTwin === undefined) return undefined;
  const html = blocks.filter((block) => block.anchor.rendition === "html");
  if (!html.length) return undefined;
  const htmlSdk = html.filter(hasSdkCall);
  const fromModel = blocks.filter((block) => block.anchor.rendition === "md-twin");
  let twinBlocks: number;
  let twinSdk: boolean;
  let twinLangs: string[];
  if (fromModel.length) {
    twinBlocks = fromModel.length;
    twinSdk = fromModel.some(hasSdkCall);
    twinLangs = fromModel.map((block) => block.lang.toLowerCase());
  } else {
    if (budget.left() <= 0) return undefined;
    const got = await budget.get(page.mdTwin, { accept: "text/markdown, text/plain" });
    if (!fetched(got) || got.status >= 400) return undefined;
    const langs = fenceLangs(got.text, page.mdTwin);
    twinBlocks = langs.length;
    twinLangs = langs;
    const sdkLangs = new Set(htmlSdk.map((block) => block.lang.toLowerCase()));
    twinSdk = langs.some((lang) => sdkLangs.has(lang));
  }
  // The languages the page shows request examples in (install lines and response samples aside), each against the twin.
  const htmlLangs = [...new Set(html.filter((block) => block.kind === "api").map((block) => langFamily(block.lang)).filter((lang) => lang !== ""))];
  const inTwin = new Set(twinLangs.map(langFamily));
  const missing = htmlLangs.filter((lang) => !inTwin.has(lang));
  return { htmlBlocks: html.length, twinBlocks, sdkCallsOnlyInHtml: htmlSdk.length > 0 && !twinSdk, htmlIds: html.map((block) => block.id), htmlLangs, missing };
}

const LANG_FAMILY: Readonly<Record<string, string>> = {
  ts: "typescript", tsx: "typescript", js: "javascript", node: "javascript", nodejs: "javascript", py: "python", python3: "python", golang: "go",
  rb: "ruby", cs: "csharp", "c#": "csharp", dotnet: "csharp", kt: "kotlin", rs: "rust",
  curl: "shell", bash: "shell", sh: "shell", shell: "shell", zsh: "shell", console: "shell", terminal: "shell", http: "http",
};

/** One name per language for the parity check: "ts" and "typescript" are one language, so are curl and bash. Empty for data fences. */
function langFamily(lang: string): string {
  const name = lang.toLowerCase().split(/\s+/)[0] ?? "";
  if (/^(json|jsonc|json5|text|txt|plaintext|yaml|yml|xml|html|markdown|md)?$/.test(name)) return "";
  return LANG_FAMILY[name] ?? name;
}
