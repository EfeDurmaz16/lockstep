import { beforeAll, describe, expect, it } from "vitest";
import { htmlParserReady } from "../src/docs/adapters/html.js";
import { extractPage } from "../src/docs/adapters/index.js";
import { blockCount } from "../src/docs/adapters/generic.js";
import { recorded, recordedPage, siteOf } from "./fixtures/docs/pages/load.js";

// parse5 loads asynchronously (an ES module only); the production entry points await this too.
beforeAll(htmlParserReady);

const site = siteOf("docusaurus");
// Platform counts: theme-code-block elements on the recorded page (see each fixture header).
const PAGES = [
  { name: "docusaurus-installation", count: 24, tabGroups: 4 },
  { name: "jest-getting-started", count: 29, tabGroups: 5 },
  { name: "react-native-environment-setup", count: 1, tabGroups: 0 },
] as const;

describe("Docusaurus adapter", () => {
  for (const { name, count, tabGroups } of PAGES) {
    it(`${name}: one block per theme-code-block`, () => {
      expect(recorded(`docusaurus/${name}.html`).match(/theme-code-block"/g)).toHaveLength(count);
      const read = extractPage(recordedPage([["html", `docusaurus/${name}.html`]], "guide"), site);
      expect(read.adapter).toBe("docusaurus");
      expect(read.platformCount).toBe(count);
      expect(blockCount(read)).toBe(count);
      expect(read.ok).toBe(true);
      expect(read.groups.filter((group) => group.source === "platform-tabs")).toHaveLength(tabGroups);
    });
  }

  it("labels tab panels by their tab and reads token lines split by <br>", () => {
    const read = extractPage(recordedPage([["html", "docusaurus/docusaurus-installation.html"]], "guide"), site);
    const tabs = read.groups.find((group) => group.source === "platform-tabs")!;
    expect(tabs.blocks.map((block) => [block.tab?.label, block.code])).toEqual([
      ["npm", "npm init docusaurus"],
      ["Yarn", "yarn create docusaurus"],
      ["pnpm", "pnpm create docusaurus"],
      ["Bun", "bunx create-docusaurus"],
    ]);
    const tree = read.groups.flatMap((group) => group.blocks).find((block) => block.code.startsWith("my-website"));
    expect(tree?.code).toBe("my-website\n├── blog");
    expect(tree?.headingPath).toEqual(["Installation", "Project structure"]);
    const json = read.groups.flatMap((group) => group.blocks).find((block) => block.lang === "json");
    expect(json?.title).toBe("package.json");
  });
});
