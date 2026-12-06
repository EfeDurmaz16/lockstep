import { beforeAll, describe, expect, it } from "vitest";
import { htmlParserReady } from "../src/docs/adapters/html.js";
import { extractPage } from "../src/docs/adapters/index.js";
import { distinctPreCount, MINTLIFY_HTML_SAMPLE, mintlifyAdapter } from "../src/docs/adapters/mintlify.js";
import { recorded, recordedPage, siteOf } from "./fixtures/docs/pages/load.js";

// parse5 loads asynchronously (an ES module only); the production entry points await this too.
beforeAll(htmlParserReady);

const site = siteOf("mintlify");
// Platform counts measured on the recorded HTML: distinct `pre` texts (the page renders a group up to three times).
const PAGES = [
  { name: "resend-send-email", blocks: 12, count: 12 },
  { name: "perplexity-quickstart", blocks: 12, count: 12 },
  { name: "mintlify-code", blocks: 13, count: 11 },
] as const;

describe("Mintlify adapter", () => {
  for (const { name, blocks, count } of PAGES) {
    it(`${name}: reads the twin at or above 98 percent of the rendered count`, () => {
      const page = recordedPage([["md-twin", `mintlify/${name}.md`], ["html", `mintlify/${name}.html`]]);
      const read = extractPage(page, site);
      expect(read.adapter).toBe("mintlify");
      expect(read.platformCount).toBe(count);
      expect(read.groups.flatMap((group) => group.blocks)).toHaveLength(blocks);
      expect(read.ok).toBe(true);
      expect(read.groups.flatMap((group) => group.blocks).every((block) => block.rendition === "md-twin")).toBe(true);
    });
  }

  it("counts distinct pre texts: Resend renders 34 pre elements for 12 blocks", () => {
    const html = recorded("mintlify/resend-send-email.html");
    expect(html.match(/<pre\b/g)).toHaveLength(34);
    expect(distinctPreCount(html)).toBe(12);
  });

  it("reads the whole SDK tab set of the twin: nine languages, the CLI and the response", () => {
    const read = extractPage(recordedPage([["md-twin", "mintlify/resend-send-email.md"]]), site);
    const labels = read.groups.flatMap((group) => group.blocks).map((block) => block.title);
    expect(labels).toEqual(expect.arrayContaining(["Node.js", "PHP", "Python", "Ruby", "Go", "Rust", "Java", ".NET", "cURL", "CLI", "Response"]));
    // Without the HTML there is no count to check against.
    expect(read.platformCount).toBeUndefined();
    expect(read.ok).toBe(true);
  });

  it("asks for the HTML on a stable sample of about one page in 20", () => {
    const urls = Array.from({ length: 400 }, (_, i) => `https://docs.test/page-${i}`);
    const sampled = urls.filter((url) => mintlifyAdapter.wants({ url, kind: "guide", foundBy: ["sitemap"] }, site).includes("html"));
    expect(sampled.length).toBeGreaterThan(400 / MINTLIFY_HTML_SAMPLE / 3);
    expect(sampled.length).toBeLessThan((400 / MINTLIFY_HTML_SAMPLE) * 3);
    expect(urls.filter((url) => mintlifyAdapter.wants({ url, kind: "guide", foundBy: ["sitemap"] }, site).includes("html"))).toEqual(sampled);
    expect(mintlifyAdapter.wants({ url: urls[0]!, kind: "guide", foundBy: ["sitemap"] }, site)[0]).toBe("md-twin");
  });
});
