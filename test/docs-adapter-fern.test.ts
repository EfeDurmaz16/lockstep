import { beforeAll, describe, expect, it } from "vitest";
import { htmlParserReady } from "../src/docs/adapters/html.js";
import { extractPage } from "../src/docs/adapters/index.js";
import { reviveAstroProps } from "../src/docs/adapters/fern.js";
import { blockCount } from "../src/docs/adapters/generic.js";
import { recorded, recordedPage, siteOf } from "./fixtures/docs/pages/load.js";

// parse5 loads asynchronously (an ES module only); the production entry points await this too.
beforeAll(htmlParserReady);

const site = siteOf("fern");
// Platform counts: the samples in the recorded island props (counted by the fixture trim, see each header).
const PAGES = [
  { name: "elevenlabs-tts-convert", count: 18, endpoint: "POST /v1/text-to-speech/{voice_id}" },
  // The two examples of this page (one per documented response) carry the same request samples: read once.
  { name: "brevo-get-account", count: 9, endpoint: "GET /account" },
  { name: "cohere-chat", count: 34, endpoint: "POST /v2/chat" },
] as const;

describe("Fern adapter", () => {
  for (const { name, count, endpoint } of PAGES) {
    it(`${name}: reads every island sample, one tab group per example`, () => {
      const read = extractPage(recordedPage([["html", `fern/${name}.html`]]), site);
      expect(read.adapter).toBe("fern");
      expect(read.platformCount).toBe(count);
      expect(blockCount(read)).toBe(count);
      expect(read.ok).toBe(true);
      expect(read.generatedFromSpec).toBe(true);
      expect(`${read.pageEndpoint?.method} ${read.pageEndpoint?.path}`).toBe(endpoint);
      expect(read.groups.every((group) => group.source === "platform-tabs")).toBe(true);
    });
  }

  it("yields the SDK calls the ElevenLabs twin lacks", () => {
    const twin = recorded("fern/elevenlabs-tts-convert.md");
    expect(twin).not.toContain("client.textToSpeech.convert");
    const read = extractPage(recordedPage([["html", "fern/elevenlabs-tts-convert.html"], ["md-twin", "fern/elevenlabs-tts-convert.md"]]), site);
    const sdk = (lang: string) => read.groups.map((group) => group.blocks.find((block) => block.lang === lang)?.code ?? "");
    expect(sdk("typescript").every((code) => code.includes("client.textToSpeech.convert("))).toBe(true);
    expect(sdk("python").every((code) => code.includes("client.text_to_speech.convert("))).toBe(true);
    expect(read.groups[0]!.blocks.map((block) => block.tab?.label)).toEqual(["curl", "typescript", "python", "go", "ruby", "java", "php", "csharp", "swift"]);
    // The twin is read for prose: its parameter list and the endpoint line.
    expect(read.params.map((param) => [param.name, param.location, param.required])).toEqual([["voice_id", "path", true], ["output_format", "query", false], ["text", "body", true], ["model_id", "body", false]]);
    // The rendered copy of the curl sample inside the island is not a second block.
    expect(blockCount(read)).toBe(18);
  });

  it("gives a second sample in one language its own flavor", () => {
    const read = extractPage(recordedPage([["html", "fern/cohere-chat.html"]]), site);
    const first = read.groups[0]!.blocks;
    const keys = first.map((block) => `${block.tab?.label}/${block.tab?.flavor ?? ""}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(first.filter((block) => block.tab?.label === "python")).toHaveLength(3);
  });

  it("revives Astro's serialized props", () => {
    expect(reviveAstroProps({ a: [0, 1], b: [1, [[0, "x"], [0, { c: [0, true] }]]], d: [0] })).toEqual({ a: 1, b: ["x", { c: true }], d: null });
  });
});
