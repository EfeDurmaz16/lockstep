import { beforeAll, describe, expect, it } from "vitest";
import { htmlParserReady } from "../src/docs/adapters/html.js";
import { extractPage } from "../src/docs/adapters/index.js";
import { blockCount } from "../src/docs/adapters/generic.js";
import { contentDigest } from "../src/source/document.js";
import { recordedPage, siteOf } from "./fixtures/docs/pages/load.js";

// parse5 loads asynchronously (an ES module only); the production entry points await this too.
beforeAll(htmlParserReady);

const site = siteOf("readme");
// Platform counts: CodeTabs toolbar buttons on the recorded page (see each fixture header).
const GUIDES = [
  { name: "readme-openapi-extensions", count: 9, groups: [1, 1, 1, 1, 1, 1, 1, 1, 1] },
  { name: "readme-personalized-docs-webhook", count: 9, groups: [1, 4, 4] },
  { name: "readme-rdme", count: 9, groups: [1, 1, 1, 1, 1, 1, 1, 1, 1] },
] as const;

describe("ReadMe adapter", () => {
  for (const { name, count, groups } of GUIDES) {
    it(`${name}: one block per code tab`, () => {
      const read = extractPage(recordedPage([["html", `readme/${name}.html`]], "guide"), site);
      expect(read.adapter).toBe("readme");
      expect(read.platformCount).toBe(count);
      expect(blockCount(read)).toBe(count);
      expect(read.ok).toBe(true);
      expect(read.generatedFromSpec).toBe(false);
      expect(read.groups.map((group) => group.blocks.length)).toEqual(groups);
    });
  }

  it("takes the language from the tab button and the label from its text", () => {
    const read = extractPage(recordedPage([["html", "readme/readme-personalized-docs-webhook.html"]], "guide"), site);
    expect(read.groups[1]!.source).toBe("platform-tabs");
    expect(read.groups[1]!.blocks.map((block) => [block.lang, block.tab?.label])).toEqual([
      ["javascript", "JavaScript"],
      ["php", "PHP"],
      ["python", "Python"],
      ["c#", "C#"],
    ]);
    expect(read.groups[0]!.blocks[0]!.code).toBe("POST /webhook HTTP/1.1\nContent-Type: application/json");
    expect(read.groups[0]!.blocks[0]!.headingPath.at(-1)).toBe("1. Create a Personalized Docs Webhook");
  });

  it("reads a reference page's endpoint from ssr-props and skips the playground placeholder", () => {
    const read = extractPage(recordedPage([["html", "readme/readme-get-api-specification.html"]]), site);
    expect(read.generatedFromSpec).toBe(true);
    expect(read.pageEndpoint).toMatchObject({ method: "GET", path: "/api-specification" });
    // The operation declares no samples and the request snippets are drawn in the browser.
    expect(read.platformCount).toBe(0);
    expect(blockCount(read)).toBe(0);
  });

  it("reads samples the operation declares in the embedded spec (planted on the recorded page)", () => {
    const page = recordedPage([["html", "readme/readme-get-api-specification.html"]]);
    const rendition = page.renditions[0]!;
    const planted = rendition.text.replace('"operationId":"getAPISpecification"', '"operationId":"getAPISpecification","x-codeSamples":[{"lang":"shell","label":"cURL","source":"curl https://dash.readme.com/api/v1/api-specification"}],"x-readme":{"code-samples":[{"language":"node","name":"SDK","code":"sdk.getAPISpecification()"}]}');
    expect(planted).not.toBe(rendition.text);
    const read = extractPage({ ...page, renditions: [{ ...rendition, text: planted, hash: contentDigest(planted) }] }, site);
    expect(read.platformCount).toBe(2);
    expect(read.groups[0]!.source).toBe("spec-samples");
    expect(read.groups[0]!.blocks.map((block) => [block.lang, block.tab?.label, block.code])).toEqual([
      ["shell", "cURL", "curl https://dash.readme.com/api/v1/api-specification"],
      ["node", "SDK", "sdk.getAPISpecification()"],
    ]);
    expect(read.ok).toBe(true);
  });
});
