// Mintlify (design PR 9 section 4.3). Reads the `.md` twin or the llms-full section, which hold every block
// (MEASURED on Resend: 12 blocks, 9 languages and the CLI). The twin drops the `<CodeGroup>` tags, so tab
// groups come from adjacency there and from the containers on a local MDX source. The platform count is the
// number of distinct `<pre>` texts of the rendered HTML: Mintlify renders a code group up to three times
// (page, sticky panel, mobile), MEASURED on Resend as 34 `pre` for 12 blocks. The HTML is fetched for one
// page in 20, so the count is checked on a sample. A generated reference page carries `openapi:` in its
// frontmatter, or an `## OpenAPI` section whose fence names a method and path.
import type { PageRef, Rendition, SiteManifest } from "../types.js";
import type { FetchedPage, PageExtraction, PlatformAdapter } from "./types.js";
import { contentDigest } from "../../source/document.js";
import { elements, foldedText, parseHtml, preCode } from "./html.js";
import { extractMarkdownPage } from "./markdown.js";
import { htmlExtraction, isMarkdownRendition } from "./generic.js";

/** One page in this many also fetches the HTML, for the count check. */
export const MINTLIFY_HTML_SAMPLE = 20;

function sampled(url: string): boolean {
  const hex = contentDigest(url).slice("sha256:".length, "sha256:".length + 8);
  return Number.parseInt(hex, 16) % MINTLIFY_HTML_SAMPLE === 0;
}

/** Distinct code texts among the page's `pre` elements. */
export function distinctPreCount(html: string): number {
  const seen = new Set<string>();
  for (const element of elements(parseHtml(html).root)) if (element.tag === "pre") seen.add(foldedText(preCode(element)));
  seen.delete("");
  return seen.size;
}

const PREFERRED: Rendition[] = ["md-twin", "llms-full", "accept-md", "local-file"];

function extractMintlify(page: FetchedPage): PageExtraction {
  const markdown = PREFERRED.map((rendition) => page.renditions.find((entry) => entry.rendition === rendition && isMarkdownRendition(entry))).find(Boolean);
  const html = page.renditions.find((entry) => entry.rendition === "html");
  const notes: string[] = [];
  let extraction: PageExtraction;
  if (markdown) {
    const { frontmatterKeys, ...read } = extractMarkdownPage(markdown.text, { file: page.ref.url, rendition: markdown.rendition });
    const openApiSection = read.groups.some((group) => group.blocks.some((block) => block.headingPath.at(-1)?.toLowerCase() === "openapi" && /\b(get|post|put|patch|delete)\s+\//i.test(block.info)));
    extraction = { ...read, generatedFromSpec: frontmatterKeys.includes("openapi") || openApiSection };
  } else if (html) {
    extraction = htmlExtraction(parseHtml(html.text), { file: page.ref.url, rendition: "html" });
    notes.push("no markdown twin: blocks read from the rendered HTML");
    // The rendered page repeats a group; keep the first copy of each text.
    const seen = new Set<string>();
    for (const group of extraction.groups) {
      group.blocks = group.blocks.filter((block) => {
        const key = foldedText(block.code);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }
    extraction.groups = extraction.groups.filter((group) => group.blocks.length > 0);
  } else {
    return { groups: [], params: [], endpoints: [], generatedFromSpec: false, notes: ["no markdown or HTML rendition"] };
  }
  const platformCount = html ? distinctPreCount(html.text) : undefined;
  return { ...extraction, ...(platformCount !== undefined ? { platformCount } : {}), notes: [...extraction.notes, ...notes] };
}

export const mintlifyAdapter: PlatformAdapter = {
  id: "mintlify",
  wants(ref: PageRef, _site: SiteManifest): Rendition[] {
    if (!ref.url.startsWith("http")) return ["local-file"];
    return sampled(ref.url) ? ["md-twin", "llms-full", "accept-md", "html"] : ["md-twin", "llms-full", "accept-md"];
  },
  extract: extractMintlify,
};
