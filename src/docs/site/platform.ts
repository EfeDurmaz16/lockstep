// Which docs platform built a site, from the start page's headers, meta tags and script fingerprints
// (design PR 9 section 3.5). The fingerprints were read on live pages on 2026-12-01: Mintlify sends
// x-mintlify-client-version and a generator meta tag (resend.com/docs, docs.perplexity.ai), Fern sends
// x-fern-renderer and serves /_fern assets (developers.brevo.com), Docusaurus writes a generator meta tag
// (docusaurus.io), ReadMe writes readme-deploy meta tags (docs.readme.com), Stripe's pages credit Markdoc
// and carry its render tree, and Redoc pages hold a <redoc> element or call Redoc.init.
import type { LlmsIndex } from "./llms.js";
import type { Platform } from "../types.js";

interface Fingerprint {
  platform: Exclude<Platform, "generic">;
  /** What the fingerprint is called in SiteManifest.fingerprint. */
  name: string;
  where: "header" | "html" | "llms";
  test: RegExp;
  /** Points toward the platform. A header or a generator tag decides alone (3); an asset path helps (2); a word in the text barely (1). */
  weight: 1 | 2 | 3;
}

const FINGERPRINTS: readonly Fingerprint[] = [
  { platform: "mintlify", name: "header x-mintlify-client-version", where: "header", test: /^x-mintlify-/, weight: 3 },
  { platform: "mintlify", name: "header x-mint-proxy-version", where: "header", test: /^x-mint-proxy-version$/, weight: 3 },
  { platform: "mintlify", name: "meta generator Mintlify", where: "html", test: /<meta\b[^>]*name=["']generator["'][^>]*content=["']Mintlify/i, weight: 3 },
  { platform: "mintlify", name: "assets mintcdn.com", where: "html", test: /mintcdn\.com|\/_mintlify\//i, weight: 2 },
  { platform: "fern", name: "header x-fern-renderer", where: "header", test: /^x-fern-/, weight: 3 },
  { platform: "fern", name: "assets /_fern", where: "html", test: /\/_fern\b|buildwithfern\.com|fern-docs/i, weight: 2 },
  { platform: "readme", name: "meta readme-deploy", where: "html", test: /<meta\b[^>]*name=["']readme-deploy["']/i, weight: 3 },
  { platform: "readme", name: "assets readme.io", where: "html", test: /\b(rdmd|readme\.io\/|cdn\.readme\.io)/i, weight: 2 },
  { platform: "docusaurus", name: "meta generator Docusaurus", where: "html", test: /<meta\b[^>]*name=["']generator["'][^>]*content=["']Docusaurus/i, weight: 3 },
  { platform: "docusaurus", name: "class theme-code-block", where: "html", test: /\btheme-code-block\b|__docusaurus/i, weight: 2 },
  { platform: "redoc", name: "element redoc", where: "html", test: /<redoc\b|Redoc\.init\(|redoc\.standalone\.js/i, weight: 3 },
  { platform: "markdoc", name: "credit markdoc.dev", where: "html", test: /href=["']https:\/\/markdoc\.dev/i, weight: 3 },
  { platform: "markdoc", name: "render tree markdoc", where: "html", test: /"\$\$mdtype"\s*:\s*"Tag"|data-markdoc/i, weight: 2 },
];

/** Bytes of the start page the fingerprints look at (design 4.1: the first 256 KiB). */
export const PLATFORM_PROBE_BYTES = 256 * 1024;

/**
 * The platform with the highest fingerprint score, and the names of the fingerprints that matched for it.
 * "generic" when nothing scores 2 or more. A ReadMe page that mentions Mintlify in its prose does not
 * become Mintlify: words in the text are not fingerprints.
 */
export function detectPlatform(probe: { headers: Record<string, string>; html: string; llms?: LlmsIndex }): { platform: Platform; fingerprint: string[] } {
  const html = probe.html.slice(0, PLATFORM_PROBE_BYTES);
  const headerNames = Object.keys(probe.headers).map((name) => name.toLowerCase());
  const scores = new Map<Exclude<Platform, "generic">, { score: number; names: string[] }>();
  for (const print of FINGERPRINTS) {
    const hit = print.where === "header" ? headerNames.some((name) => print.test.test(name)) : print.where === "html" ? print.test.test(html) : false;
    if (!hit) continue;
    const entry = scores.get(print.platform) ?? { score: 0, names: [] };
    entry.score += print.weight;
    entry.names.push(print.name);
    scores.set(print.platform, entry);
  }
  // An llms.txt that points agents at "/_mcp/server" is Fern's generated index (Brevo, Cohere: MEASURED).
  if (probe.llms?.instructions.some((line) => /\/_mcp\/server\b/.test(line))) {
    const entry = scores.get("fern") ?? { score: 0, names: [] };
    entry.score += 1;
    entry.names.push("llms.txt names /_mcp/server");
    scores.set("fern", entry);
  }
  let best: { platform: Exclude<Platform, "generic">; score: number; names: string[] } | undefined;
  for (const [platform, entry] of scores) if (!best || entry.score > best.score) best = { platform, ...entry };
  if (!best || best.score < 2) return { platform: "generic", fingerprint: best ? [...best.names] : [] };
  return { platform: best.platform, fingerprint: best.names };
}
