import { beforeAll, describe, expect, it } from "vitest";
import { htmlParserReady } from "../src/docs/adapters/html.js";
import { ADAPTERS, adapterFor, blocksNeeded, extractPage } from "../src/docs/adapters/index.js";
import { blockCount } from "../src/docs/adapters/generic.js";
import { contentDigest } from "../src/source/document.js";
import type { FetchedPage } from "../src/docs/adapters/types.js";
import type { Platform } from "../src/docs/types.js";
import { recordedPage, siteOf } from "./fixtures/docs/pages/load.js";

// parse5 loads asynchronously (an ES module only); the production entry points await this too.
beforeAll(htmlParserReady);

describe("the adapter table", () => {
  it("has a row for every platform, each its own adapter", () => {
    const platforms: Platform[] = ["mintlify", "fern", "readme", "docusaurus", "redoc", "markdoc", "generic"];
    expect(Object.keys(ADAPTERS).sort()).toEqual([...platforms].sort());
    for (const platform of platforms) expect(adapterFor(platform).id).toBe(platform);
  });
});

describe("the count check", () => {
  it("needs 98 percent of the platform count, rounded up", () => {
    expect([0, 1, 12, 50, 100, 627].map(blocksNeeded)).toEqual([0, 1, 12, 49, 98, 615]);
  });

  /** The ElevenLabs page with the code of some island samples removed, as a page whose data is broken. */
  function brokenFern(keepCode: (index: number) => boolean): FetchedPage {
    const page = recordedPage([["html", "fern/elevenlabs-tts-convert.html"], ["md-twin", "fern/elevenlabs-tts-convert.md"]]);
    const html = page.renditions[0]!;
    const at = html.text.indexOf('props="') + 'props="'.length;
    const end = html.text.indexOf('"', at);
    const props: unknown = JSON.parse(html.text.slice(at, end).replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
    let index = -1;
    const strip = (node: unknown): void => {
      if (Array.isArray(node)) node.forEach(strip);
      else if (node && typeof node === "object") {
        const record = node as Record<string, unknown>;
        if (Array.isArray(record.code) && typeof record.code[1] === "string") {
          index += 1;
          if (!keepCode(index)) record.code = [0];
        }
        Object.values(record).forEach(strip);
      }
    };
    strip(props);
    const text = html.text.slice(0, at) + JSON.stringify(props).replace(/&/g, "&amp;").replace(/"/g, "&quot;") + html.text.slice(end);
    return { ...page, renditions: [{ ...html, text, hash: contentDigest(text) }, page.renditions[1]!] };
  }

  it("a page within 98 percent stays with its adapter", () => {
    const read = extractPage(recordedPage([["html", "fern/elevenlabs-tts-convert.html"]]), siteOf("fern"));
    expect([read.adapter, read.ok, blockCount(read), read.platformCount]).toEqual(["fern", true, 18, 18]);
  });

  it("a page with a broken count falls back to generic, keeps the larger set and is marked not ok", () => {
    // Every island sample loses its code: Fern reads 0 of 18; the generic reader's best rendition is the twin's 9 fences.
    const read = extractPage(brokenFern(() => false), siteOf("fern"));
    expect(read.platformCount).toBe(18);
    expect(read.adapter).toBe("generic");
    expect(blockCount(read)).toBe(9);
    expect(read.ok).toBe(false);
    expect(read.pageEndpoint).toMatchObject({ method: "POST", path: "/v1/text-to-speech/{voice_id}" });
    expect(read.notes.at(-1)).toBe("count check: fern read 0 of 18 blocks the platform states (18 needed); generic read 9; kept generic");
  });

  it("keeps the adapter's blocks when the fallback reads fewer, still not ok", () => {
    // 12 of 18 samples keep their code: Fern reads 12, more than the twin's 9.
    const read = extractPage(brokenFern((index) => index < 12), siteOf("fern"));
    expect([read.adapter, blockCount(read), read.ok]).toEqual(["fern", 12, false]);
  });
});
