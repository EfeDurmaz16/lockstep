// sitemap.xml and sitemap indexes (design PR 9 section 4.1). Text matching on <loc>, not an XML parser:
// a sitemap is flat, and a malformed one should still give the URLs it holds.

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decode(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
      if (name[0] === "#") {
        const code = name[1] === "x" || name[1] === "X" ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
        return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
      }
      return ENTITIES[name.toLowerCase()] ?? whole;
    })
    .trim();
}

function locs(xml: string, element: "url" | "sitemap"): string[] {
  const out: string[] = [];
  const block = new RegExp(`<(?:[\\w-]+:)?${element}\\b[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?${element}>`, "gi");
  for (const match of xml.matchAll(block)) {
    const loc = /<(?:[\w-]+:)?loc\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?loc>/i.exec(match[1]!);
    if (loc) {
      const value = decode(loc[1]!);
      if (value) out.push(value);
    }
  }
  return out;
}

/** Page URLs from <url><loc>, and child sitemaps from <sitemap><loc> (a sitemap index). */
export function parseSitemap(xml: string): { urls: string[]; sitemaps: string[] } {
  return { urls: locs(xml, "url"), sitemaps: locs(xml, "sitemap") };
}

/** Sitemap files read per site, indexes included (design 4.1). */
export const MAX_SITEMAP_FILES = 50;

/** "Sitemap:" lines of robots.txt, in order. */
export function sitemapsFromRobots(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*sitemap\s*:\s*(\S+)/i.exec(line.replace(/#.*$/, ""));
    if (match) out.push(match[1]!);
  }
  return out;
}

/**
 * Reads sitemaps breadth first, following indexes, at most MAX_SITEMAP_FILES files. `read` returns the
 * XML text or undefined when the file could not be read.
 */
export async function walkSitemaps(roots: readonly string[], read: (url: string) => Promise<string | undefined>, maxFiles = MAX_SITEMAP_FILES): Promise<{ urls: string[]; files: string[]; truncated: boolean }> {
  const queue = [...roots];
  const seen = new Set<string>();
  const files: string[] = [];
  const urls: string[] = [];
  let truncated = false;
  while (queue.length) {
    const next = queue.shift()!;
    if (seen.has(next)) continue;
    if (files.length >= maxFiles) {
      truncated = true;
      break;
    }
    seen.add(next);
    const xml = await read(next);
    if (xml === undefined) continue;
    files.push(next);
    const parsed = parseSitemap(xml);
    urls.push(...parsed.urls);
    queue.push(...parsed.sitemaps);
  }
  return { urls, files, truncated };
}
