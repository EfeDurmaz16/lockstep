import { beforeAll, describe, expect, it } from "vitest";
import { htmlParserReady } from "../src/docs/adapters/html.js";
import { extractPage } from "../src/docs/adapters/index.js";
import { blockCount } from "../src/docs/adapters/generic.js";
import { embeddedRedocSpec } from "../src/docs/adapters/redoc.js";
import { recordedPage, siteOf } from "./fixtures/docs/pages/load.js";

// parse5 loads asynchronously (an ES module only); the production entry points await this too.
beforeAll(htmlParserReady);

const site = siteOf("redoc");

describe("Redoc adapter", () => {
  it("lob: reads x-codeSamples from the embedded __redoc_state, one group per operation", () => {
    const read = extractPage(recordedPage([["html", "redoc/lob.html"]]), site);
    expect(read.adapter).toBe("redoc");
    expect(read.platformCount).toBe(11);
    expect(blockCount(read)).toBe(11);
    expect(read.ok).toBe(true);
    expect(read.generatedFromSpec).toBe(true);
    expect(read.groups.map((group) => [group.source, group.blocks.length])).toEqual([
      ["spec-samples", 1],
      ["spec-samples", 10],
    ]);
    expect(read.groups[1]!.blocks.map((block) => block.tab?.label)).toEqual(["CURL", "TYPESCRIPT", "NODE", "RUBY", "PYTHON", "PHP", "JAVA", "ELIXIR", "CSHARP", "GO"]);
    // Each group names the operation it is bound to.
    for (const group of read.groups) expect(group.blocks[0]!.tab?.group).toMatch(/^x-codeSamples:(GET|POST|PUT|PATCH|DELETE) \//);
    expect(read.endpoints).toHaveLength(2);
  });

  it("redoc demo: reads the linked spec's samples through the graph", () => {
    const read = extractPage(recordedPage([["html", "redoc/redoc-demo.html"], ["spec-samples", "redoc/redoc-demo.spec-samples.yaml"]]), site);
    expect(read.platformCount).toBe(3);
    expect(read.groups.map((group) => [group.blocks[0]!.tab?.group, group.blocks.map((block) => block.lang)])).toEqual([
      ["x-codeSamples:POST /pet", ["c#", "php"]],
      ["x-codeSamples:PUT /pet", ["php"]],
    ]);
    expect(read.groups[0]!.blocks[0]!.headingPath).toEqual(["pet", "Add a new pet to the store"]);
    expect(read.ok).toBe(true);
  });

  it("discourse: a linked spec with no samples is a generated page with a count of 0", () => {
    const read = extractPage(recordedPage([["html", "redoc/discourse.html"], ["spec-samples", "redoc/discourse.spec.yaml"]]), site);
    expect(read.platformCount).toBe(0);
    expect(blockCount(read)).toBe(0);
    expect(read.generatedFromSpec).toBe(true);
    expect(read.ok).toBe(true);
  });

  it("without a spec, reads the rendered samples and states no count", () => {
    const read = extractPage(recordedPage([["html", "redoc/discourse.html"]]), site);
    expect(read.platformCount).toBeUndefined();
    expect(read.notes).toEqual([
      "no embedded or linked spec: rendered samples only, no platform count",
      "the page links its spec at https://docs.discourse.org/openapi.json; the manifest did not hand it over as a spec-samples rendition",
    ]);
  });

  it("finds the end of the state object past braces inside strings", () => {
    const script = 'const __redoc_state = {"spec":{"data":{"openapi":"3.0.0","info":{"title":"a } b { c","version":"1"},"paths":{}}}};\nother()';
    expect(embeddedRedocSpec(script)).toEqual({ openapi: "3.0.0", info: { title: "a } b { c", version: "1" }, paths: {} });
    expect(embeddedRedocSpec("const x = 1;")).toBeUndefined();
  });
});
