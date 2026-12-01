// The site reader's parsers on recorded vendor text (test/fixtures/docs/site, recorded 2026-12-01).
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parseRobots as legacyParseRobots, robotsAllows as legacyRobotsAllows } from "../src/docs-check/source.js";
import { canonicalPageUrl, markdownTwinOf, pageKindOf, scopeOf } from "../src/docs/manifest.js";
import { crawlBudget } from "../src/docs/site/fetcher.js";
import { parseLlmsIndex, splitLlmsFull } from "../src/docs/site/llms.js";
import { localPages, localSiteManifest } from "../src/docs/site/local.js";
import { detectPlatform } from "../src/docs/site/platform.js";
import { parseRobots, robotsAllows } from "../src/docs/site/robots.js";
import { parseSitemap, sitemapsFromRobots } from "../src/docs/site/sitemap.js";
import { sniffSpec, specLinksInHtml } from "../src/docs/site/specs.js";
import { fixtureText, RECORDED_SITES, siteRecord } from "./fixtures/docs/site/serve.js";

describe("parseLlmsIndex", () => {
  it("reads Twilio's '*' bullets with relative links (recorded excerpt)", () => {
    const text = fixtureText("twilio", "llms.txt");
    const bullets = text.split("\n").filter((line) => line.startsWith("* [")).length;
    expect(bullets).toBe(39);
    const index = parseLlmsIndex(text, new URL("https://www.twilio.com/docs/llms.txt"));
    expect(index.title).toBe("Twilio Documentation");
    expect(index.links).toHaveLength(39);
    expect(index.links[0]).toEqual({ url: "https://www.twilio.com/docs/authy.md", title: "Authy: 2FA and Passwordless Login", section: "Authy: 2FA and Passwordless Login" });
    expect(index.links.every((link) => link.url.startsWith("https://www.twilio.com/docs/"))).toBe(true);
    // The summary blockquote is not an instruction.
    expect(index.instructions).toEqual([]);
  });

  it("reads all 1,790 links of a Twilio-shaped file (synthetic, built from the documented pattern)", () => {
    // The measured file (exemplar-docs-gold.md 3.1, 2026-11-17) has 1,790 entries; the live file had 1,789 on
    // 2026-12-01. The fixture keeps 60 lines, so the full count is reconstructed: same bullet, same relative
    // links, sections every 25 entries, and the summary blockquote on top.
    const lines = ["# Twilio Documentation", "", "> Reference documentation for all Twilio products.", ""];
    for (let i = 0; i < 1_790; i += 1) {
      if (i % 25 === 0) lines.push("", `## Product ${i / 25}`, "");
      lines.push(`* [Page ${i}](/docs/product-${Math.floor(i / 25)}/page-${i}.md): Description of page ${i}.`);
    }
    const index = parseLlmsIndex(lines.join("\n"), new URL("https://www.twilio.com/docs/llms.txt"));
    expect(index.links).toHaveLength(1_790);
    expect(new Set(index.links.map((link) => link.url)).size).toBe(1_790);
  });

  it("reads Brevo: '-' bullets, agent instructions, and the OpenAPI links as spec candidates (a .json link is not dropped)", () => {
    const index = parseLlmsIndex(fixtureText("brevo", "llms.txt"), new URL("https://developers.brevo.com/llms.txt"));
    expect(index.specs).toEqual(["https://developers.brevo.com/openapi.json", "https://developers.brevo.com/openapi.yaml"]);
    expect(index.links.some((link) => link.url.endsWith(".json"))).toBe(false);
    expect(index.instructions[0]).toBe("Instructions for AI Agents:");
    expect(index.instructions.some((line) => line.includes("append `.md`"))).toBe(true);
    expect(index.instructions.some((line) => line.includes("/_mcp/server"))).toBe(true);
    expect(index.links.length).toBeGreaterThan(30);
  });

  it("reads Cohere's index of indexes as nested llms.txt files, not pages", () => {
    const index = parseLlmsIndex(fixtureText("cohere", "llms.txt"), new URL("https://docs.cohere.com/llms.txt"));
    expect(index.nested).toEqual(["https://docs.cohere.com/v2/llms.txt", "https://docs.cohere.com/v1/llms.txt"]);
    expect(index.links).toEqual([]);
  });

  it("reads GitHub's links without .md and its 'How to use' text", () => {
    const index = parseLlmsIndex(fixtureText("github", "llms.txt"), new URL("https://docs.github.com/llms.txt"));
    expect(index.links.length).toBeGreaterThan(10);
    expect(index.links.some((link) => !link.url.endsWith(".md"))).toBe(true);
    expect(index.instructions.length).toBeGreaterThan(0);
  });

  it("puts spec-looking links of every recorded index in specs, never in links", () => {
    for (const site of RECORDED_SITES) {
      const entry = siteRecord(site).files[`${new URL(siteRecord(site).base).pathname.replace(/\/$/, "")}/llms.txt`];
      if (entry?.status !== 200) continue;
      const index = parseLlmsIndex(fixtureText(site, "llms.txt"), new URL(`${siteRecord(site).base}/llms.txt`));
      expect(index.links.filter((link) => /\.(json|ya?ml)$/i.test(new URL(link.url).pathname)), site).toEqual([]);
    }
  });
});

describe("splitLlmsFull", () => {
  it("rejects a Fern llms-full.txt that is the index again (Brevo, ElevenLabs, Cohere recorded)", () => {
    for (const site of ["brevo", "elevenlabs", "cohere"] as const) {
      const record = siteRecord(site);
      const path = `${new URL(record.base).pathname.replace(/\/$/, "")}/llms-full.txt`;
      expect(record.files[path]?.sameAsIndex, site).toBe(true);
      expect(splitLlmsFull(fixtureText(site, "llms-full.txt"), new URL(`${record.base}/llms-full.txt`)), site).toBeUndefined();
    }
  });

  it("splits a Mintlify llms-full.txt on '# Title' plus 'Source:' (recorded Resend excerpt and a synthetic three-page file)", () => {
    const pages = splitLlmsFull(fixtureText("resend", "llms-full.txt"), new URL("https://resend.com/docs/llms-full.txt"));
    expect(pages?.map((page) => page.url)).toEqual(["https://resend.com/docs/add-a-domain"]);
    const synthetic = [
      "# Site", "", "> summary", "",
      "# One", "Source: https://example.com/docs/one", "", "text", "```bash", "# not a page", "Source: https://example.com/no", "```",
      "# Two", "Source: /docs/two", "", "body",
      "# Three", "", "URL: https://example.com/docs/three", "end",
    ].join("\n");
    const split = splitLlmsFull(synthetic, new URL("https://example.com/docs/llms-full.txt"));
    expect(split?.map((page) => [page.title, page.url])).toEqual([
      ["One", "https://example.com/docs/one"],
      ["Two", "https://example.com/docs/two"],
      ["Three", "https://example.com/docs/three"],
    ]);
    expect(split?.[0]?.markdown).toContain("# not a page");
  });
});

describe("parseSitemap", () => {
  it("reads sitemap indexes (Twilio, Resend) and URL sets (recorded)", () => {
    expect(parseSitemap(fixtureText("twilio", "sitemap.xml")).sitemaps[0]).toBe("https://www.twilio.com/de-de.sitemap.xml");
    expect(parseSitemap(fixtureText("resend", "sitemap.xml")).sitemaps).toContain("https://resend.com/docs/sitemap.xml");
    const set = parseSitemap(fixtureText("sentry", "sitemap.xml"));
    expect(set.urls.length).toBeGreaterThan(5);
    expect(set.sitemaps).toEqual([]);
    expect(parseSitemap("<urlset><url><loc>https://a.example/x?a=1&amp;b=2</loc></url></urlset>").urls).toEqual(["https://a.example/x?a=1&b=2"]);
  });

  it("reads Sitemap lines from robots.txt", () => {
    expect(sitemapsFromRobots("User-agent: *\nSitemap: https://a.example/s.xml # main\nsitemap:https://a.example/t.xml")).toEqual(["https://a.example/s.xml", "https://a.example/t.xml"]);
  });
});

describe("robots (moved from docs-check/source.ts)", () => {
  it("gives the same answer as the original on every recorded robots.txt", () => {
    for (const site of RECORDED_SITES) {
      const text = fixtureText(site, "robots.txt");
      for (const agent of ["lockstep-docs/1.0.0", "Swiftbot/1"]) {
        const moved = parseRobots(text, agent);
        expect(moved, site).toEqual(legacyParseRobots(text, agent));
        for (const path of ["/", "/docs/", "/resources/x", "/admin", "/test/a", "/docs/libraries/reference/twilio-node/index.html", "/docs/libraries/reference/twilio-node/x"]) {
          expect(robotsAllows(moved, path), `${site} ${path}`).toBe(legacyRobotsAllows(moved, path));
        }
      }
    }
    const twilio = parseRobots(fixtureText("twilio", "robots.txt"), "lockstep-docs/1.0.0");
    expect(robotsAllows(twilio, "/resources/blog")).toBe(false);
    expect(robotsAllows(twilio, "/docs/libraries/reference/twilio-node/index.html")).toBe(true);
    expect(parseRobots(fixtureText("twilio", "robots.txt"), "Swiftbot/2").crawlDelayMs).toBe(1000);
  });
});

describe("detectPlatform", () => {
  // Header names and tags as read on the live start pages on 2026-12-01; bodies cut to the fingerprint.
  it("names the platform from headers, meta tags and assets", () => {
    expect(detectPlatform({ headers: { "x-mintlify-client-version": "0.0.4377", "x-mint-proxy-version": "1.0.0-prod" }, html: '<meta name="generator" content="Mintlify">' })).toEqual({
      platform: "mintlify",
      fingerprint: ["header x-mintlify-client-version", "header x-mint-proxy-version", "meta generator Mintlify"],
    });
    expect(detectPlatform({ headers: { "x-fern-renderer": "static" }, html: '<script src="/_fern/x.js"></script>' }).platform).toBe("fern");
    expect(detectPlatform({ headers: {}, html: '<meta name="generator" content="Docusaurus v4.0.0">' }).platform).toBe("docusaurus");
    expect(detectPlatform({ headers: {}, html: '<meta name="readme-deploy" content="5.980.1"><p>We moved from Mintlify and Docusaurus</p>' }).platform).toBe("readme");
    expect(detectPlatform({ headers: {}, html: '<footer>Powered by <a href="https://markdoc.dev" target="_blank">Markdoc</a></footer>' }).platform).toBe("markdoc");
    expect(detectPlatform({ headers: {}, html: '<redoc spec-url="openapi.yaml"></redoc>' }).platform).toBe("redoc");
    expect(detectPlatform({ headers: {}, html: "<p>Mintlify is a word here</p>" })).toEqual({ platform: "generic", fingerprint: [] });
  });

  it("counts a Fern-style llms.txt only as a hint, never alone", () => {
    const llms = parseLlmsIndex(fixtureText("cohere", "llms.txt"), new URL("https://docs.cohere.com/llms.txt"));
    expect(detectPlatform({ headers: {}, html: "", llms }).platform).toBe("generic");
    expect(detectPlatform({ headers: {}, html: "buildwithfern.com", llms }).platform).toBe("fern");
  });
});

describe("spec sniffing", () => {
  it("sniffs Brevo's openapi.json as an HTML index of its per-product specs (recorded: 14 links on 2026-12-01)", () => {
    const sniff = sniffSpec(fixtureText("brevo", "openapi.json.html"), "text/html; charset=utf-8", new URL("https://developers.brevo.com/openapi.json"));
    expect(sniff.sniffed).toBe("html-index");
    if (sniff.sniffed !== "html-index") return;
    expect(sniff.links).toHaveLength(14);
    expect(sniff.links[0]).toBe("https://developers.brevo.com/openapi/email-api.json");
  });

  it("decides from the bytes, not the extension", () => {
    const base = new URL("https://a.example/spec.txt");
    expect(sniffSpec('{"openapi":"3.1.0","paths":{}}', "text/plain", base).sniffed).toBe("openapi");
    expect(sniffSpec("swagger: '2.0'\npaths: {}\n", "application/octet-stream", base).sniffed).toBe("swagger");
    expect(sniffSpec('{"name":"package"}', "application/json", base).sniffed).toBe("not-a-spec");
    expect(sniffSpec("<html><body>no links</body></html>", "text/html", base).sniffed).toBe("not-a-spec");
  });

  it("finds spec links in a start page: Redoc, Scalar, Swagger UI, link tags and anchors", () => {
    const html = [
      '<redoc spec-url="/specs/a.yaml"></redoc>',
      '<script id="api-reference" data-url="/specs/b.json"></script>',
      'SwaggerUIBundle({ dom_id: "#x", url: "/specs/c.json" })',
      '<link rel="alternate" type="application/vnd.oai.openapi+json" href="/d.json">',
      '<a href="/downloads/openapi.yaml">spec</a><a href="/data.json">data</a>',
    ].join("\n");
    expect(specLinksInHtml(html, new URL("https://a.example/docs/"))).toEqual([
      { url: "https://a.example/specs/a.yaml", foundBy: "redoc-spec-url" },
      { url: "https://a.example/specs/b.json", foundBy: "scalar-data-url" },
      { url: "https://a.example/specs/c.json", foundBy: "swagger-ui" },
      { url: "https://a.example/d.json", foundBy: "page-link" },
      { url: "https://a.example/downloads/openapi.yaml", foundBy: "page-link" },
    ]);
  });
});

describe("page identity and kinds", () => {
  it("joins a page, its .md twin and its trailing-slash form", () => {
    expect(canonicalPageUrl("https://a.example/docs/x.md#h")).toBe("https://a.example/docs/x");
    expect(canonicalPageUrl("https://a.example/docs/x/")).toBe("https://a.example/docs/x");
    expect(canonicalPageUrl("https://a.example/docs/index.md")).toBe("https://a.example/docs");
    expect(markdownTwinOf("https://a.example/docs/x")).toBe("https://a.example/docs/x.md");
    expect(scopeOf(new URL("https://a.example/docs/llms.txt"))).toBe("/docs/");
    expect(scopeOf(new URL("https://a.example/docs"))).toBe("/docs/");
  });

  it("classifies pages by path and frontmatter", () => {
    expect(pageKindOf("https://a.example/docs/api-reference/emails/send")).toBe("reference-hand");
    expect(pageKindOf("https://a.example/docs/api-reference/emails/send", "---\ntitle: Send\nopenapi: POST /emails\n---\n")).toBe("reference-generated");
    expect(pageKindOf("https://a.example/docs/changelog/2026")).toBe("changelog");
    expect(pageKindOf("https://a.example/docs/quickstart")).toBe("guide");
    expect(pageKindOf("https://a.example/legal/terms")).toBe("other");
  });

  it("clamps the budget: never above 4 per host, never above 10,000 pages", () => {
    expect(crawlBudget({ perHostConcurrency: 16, maxPages: 50_000 })).toMatchObject({ perHostConcurrency: 4, maxPages: 10_000, maxBytes: 400 * 1024 * 1024, wallMs: 1_200_000 });
  });
});

describe("localSiteManifest", () => {
  const root = mkdtempSync(join(tmpdir(), "docs-site-local-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("lists a folder as a complete generic site and streams its files", async () => {
    mkdirSync(join(root, "api-reference"), { recursive: true });
    mkdirSync(join(root, "node_modules"), { recursive: true });
    writeFileSync(join(root, "quickstart.md"), "# Quickstart\n");
    writeFileSync(join(root, "api-reference", "send.mdx"), "---\nopenapi: POST /emails\n---\n");
    writeFileSync(join(root, "node_modules", "skip.md"), "# no\n");
    writeFileSync(join(root, "image.png"), "x");
    const site = localSiteManifest(root);
    expect(site).toMatchObject({ schema: "lockstep.site/v1", platform: "generic", complete: true, skipped: [] });
    expect(site.pages.map((page) => [page.url, page.kind, page.foundBy])).toEqual([
      [join("api-reference", "send.mdx"), "reference-generated", ["local"]],
      ["quickstart.md", "guide", ["local"]],
    ]);
    const pages = [];
    for await (const page of localPages(root, site)) pages.push(page);
    expect(pages.map((page) => [page.renditions[0]?.rendition, page.renditions[0]?.contentType])).toEqual([
      ["local-file", "text/markdown"],
      ["local-file", "text/markdown"],
    ]);
    expect(pages[1]?.renditions[0]?.hash).toBe(site.pages[1]?.hash);
  });

  it("reads one file", () => {
    const file = join(root, "quickstart.md");
    expect(localSiteManifest(file).pages.map((page) => page.url)).toEqual([file]);
  });
});
