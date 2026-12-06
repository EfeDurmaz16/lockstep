// llms.txt and llms-full.txt (design PR 9 sections 3.5 and 4.1). Real indexes vary (MEASURED in
// exemplar-docs-gold.md 3.1): Twilio writes "*" bullets with relative links, GitHub links pages without
// ".md" and adds "How to use" text, Cohere and ElevenLabs link further llms.txt files, Brevo lists its
// OpenAPI files in the index, and three Fern sites answer llms-full.txt with the index itself.

export interface LlmsIndex {
  title?: string;
  links: Array<{ url: string; title?: string; section?: string }>;
  /** Links to further llms.txt files (an index of indexes). */
  nested: string[];
  /** Links that look like an OpenAPI or Swagger file. Candidates for discoverSpecs, never pages. */
  specs: string[];
  /** Text written for agents: bullets with no page link and prose lines, in order. */
  instructions: string[];
}

const BULLET = /^\s*(?:[-*+]|\d+\.)\s+(.*)$/;
const MD_LINK = /\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;
const BARE_URL = /\bhttps?:\/\/[^\s<>()"'`]+/g;
const SPEC_PATH = /\.(json|ya?ml)$/i;
const SPEC_WORDS = /\b(openapi|swagger)\b/i;
const PAGE_PATH = /\.(md|mdx|html?|txt)$/i;
const NESTED_PATH = /(^|\/)llms\.txt$/i;

function resolve(raw: string, base: URL): URL | undefined {
  try {
    const url = new URL(raw.replace(/[),.;:]+$/, ""), base);
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    url.hash = "";
    return url;
  } catch {
    return undefined;
  }
}

/** A link is a spec candidate when its path ends in .json, .yaml or .yml, or its text or section names OpenAPI or Swagger. */
function looksLikeSpec(url: URL, title: string | undefined, section: string | undefined): boolean {
  if (SPEC_PATH.test(url.pathname)) return true;
  if (PAGE_PATH.test(url.pathname)) return false;
  return SPEC_WORDS.test(title ?? "") || SPEC_WORDS.test(section ?? "");
}

/** Accepts "-" and "*" bullets, relative links, links without ".md", and links to further llms.txt files. */
export function parseLlmsIndex(text: string, base: URL): LlmsIndex {
  const out: LlmsIndex = { links: [], nested: [], specs: [], instructions: [] };
  const seen = new Set<string>();
  let section: string | undefined;
  let fence = false;
  let summaryTaken = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (/^\s*(```|~~~)/.test(line)) {
      fence = !fence;
      continue;
    }
    if (fence || !line.trim()) continue;
    const heading = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line);
    if (heading) {
      if (heading[1] === "#" && out.title === undefined) out.title = heading[2]!;
      else section = heading[2]!;
      continue;
    }
    const bullet = BULLET.exec(line);
    const body = bullet ? bullet[1]! : line.trim();
    let linked = false;
    for (const match of body.matchAll(MD_LINK)) {
      const url = resolve(match[2]!, base);
      if (!url) continue;
      linked = true;
      const title = match[1]!.trim() || undefined;
      const href = url.href;
      if (seen.has(href)) continue;
      seen.add(href);
      if (NESTED_PATH.test(url.pathname)) out.nested.push(href);
      else if (looksLikeSpec(url, title, section)) out.specs.push(href);
      else out.links.push({ url: href, ...(title !== undefined ? { title } : {}), ...(section !== undefined ? { section } : {}) });
    }
    if (bullet && !linked) {
      // A bullet that is one bare URL is a link; a bullet with words around a URL is an instruction.
      const bare = [...body.matchAll(BARE_URL)];
      if (bare.length === 1 && bare[0]![0] === body.trim()) {
        const url = resolve(body.trim(), base);
        if (url && !seen.has(url.href)) {
          seen.add(url.href);
          if (NESTED_PATH.test(url.pathname)) out.nested.push(url.href);
          else if (looksLikeSpec(url, undefined, section)) out.specs.push(url.href);
          else out.links.push({ url: url.href, ...(section !== undefined ? { section } : {}) });
        }
        continue;
      }
      out.instructions.push(body.trim());
      continue;
    }
    if (!bullet && !linked) {
      // The first blockquote is the site summary (llms.txt format), not an instruction.
      if (line.trimStart().startsWith(">") && !summaryTaken) {
        summaryTaken = true;
        continue;
      }
      out.instructions.push(line.trim().replace(/^>\s*/, ""));
    }
  }
  return out;
}

/** "# Title" followed within two lines by "Source: <url>" or "URL: <url>" opens a page (Mintlify and others). */
const PAGE_SOURCE = /^(?:Source|URL):\s*(\S+)\s*$/i;

/**
 * Splits llms-full.txt into pages. Undefined when the text has no page markers, which is also the case
 * for an index served again under the llms-full name (Brevo, ElevenLabs, Cohere: MEASURED). The manifest
 * also compares the digest with llms.txt.
 */
export function splitLlmsFull(text: string, base: URL): Array<{ url: string; title: string; markdown: string }> | undefined {
  const lines = text.split(/\r?\n/);
  const starts: Array<{ line: number; title: string; url: string }> = [];
  let fence = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (/^\s*(```|~~~)/.test(line)) {
      fence = !fence;
      continue;
    }
    if (fence) continue;
    const heading = /^#\s+(.+?)\s*$/.exec(line);
    if (!heading) continue;
    for (let j = i + 1; j <= i + 2 && j < lines.length; j += 1) {
      const source = PAGE_SOURCE.exec(lines[j]!.trim());
      if (!source) {
        if (lines[j]!.trim()) break;
        continue;
      }
      const url = resolve(source[1]!, base);
      if (url) starts.push({ line: i, title: heading[1]!, url: url.href });
      break;
    }
  }
  if (!starts.length) return undefined;
  return starts.map((start, index) => {
    const end = index + 1 < starts.length ? starts[index + 1]!.line : lines.length;
    return { url: start.url, title: start.title, markdown: lines.slice(start.line, end).join("\n").trimEnd() + "\n" };
  });
}
