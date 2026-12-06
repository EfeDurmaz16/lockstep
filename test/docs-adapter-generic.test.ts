import { beforeAll, describe, expect, it } from "vitest";
import { htmlParserReady } from "../src/docs/adapters/html.js";
import { extractGeneric, extractRendition, htmlExtraction, blockCount } from "../src/docs/adapters/generic.js";
import { parseHtml, scripts } from "../src/docs/adapters/html.js";
import { recordedPage } from "./fixtures/docs/pages/load.js";
import { contentDigest } from "../src/source/document.js";

// parse5 loads asynchronously (an ES module only); the production entry points await this too.
beforeAll(htmlParserReady);

const html = (text: string) => htmlExtraction(parseHtml(text), { file: "u.html", rendition: "html" });

describe("HTML, as docs-check read it", () => {
  // Re-asserts the HTML case of test/docs-check-extract.test.ts against the generic adapter. The block's
  // language class ("curl") is model.ts's decision now; the reader keeps the declared token ("bash").
  it("strips highlighter spans, decodes entities and keeps source lines", () => {
    const page = [
      "<html><body>",
      "<h2>Create</h2>",
      "<pre><code class=\"language-bash\"><span>curl -X POST https://api.test/v1/users \\</span>",
      "<span>  -d &#39;{&quot;email&quot;: &quot;a@b.c&quot;}&#39;</span></code></pre>",
      "<h3>Query parameters</h3>",
      "<table><tr><th>Name</th><th>Type</th></tr>",
      "<tr><td><code>limit</code></td><td>integer</td></tr></table>",
      "</body></html>",
    ].join("\n");
    const read = html(page);
    expect(read.groups.flatMap((group) => group.blocks).map((block) => [block.line, block.lang, block.code, block.headingPath])).toEqual([
      [3, "bash", "curl -X POST https://api.test/v1/users \\\n  -d '{\"email\": \"a@b.c\"}'", ["Create"]],
    ]);
    expect(read.params.map((param) => [param.name, param.location, param.line])).toEqual([["limit", "query", 7]]);
  });
});

describe("the shared HTML reader", () => {
  // Inverted on purpose: docs-check deleted every script element before reading (extract.ts:452), which
  // lost Stripe's 84 fences and Fern's SDK samples. Scripts are kept, with their text undecoded.
  it("keeps script elements and their raw text instead of stripping them", () => {
    const page = parseHtml('<html><body><script id="data" type="application/json">{"code":"curl https://api.test/v1/a &amp; b <x>"}</script><pre>x</pre></body></html>');
    const [script] = scripts(page);
    expect(script?.attrs.id).toBe("data");
    expect(JSON.parse(script!.text)).toEqual({ code: "curl https://api.test/v1/a &amp; b <x>" });
    // Script text is not prose and not a block.
    const read = htmlExtraction(page, { file: "s.html", rendition: "html" });
    expect(blockCount(read)).toBe(1);
    expect(read.endpoints).toEqual([]);
  });

  it("decodes an entity once, so an escaped entity stays an entity", () => {
    const read = html("<pre><code>a &amp;lt; b</code></pre>");
    expect(read.groups[0]!.blocks[0]!.code).toBe("a &lt; b");
  });

  it("reads Sentry's page: copy notes left out, two blocks", () => {
    const page = recordedPage([["html", "generic/sentry-list-project-events.html"]]);
    const read = extractGeneric(page);
    const blocks = read.groups.flatMap((group) => group.blocks);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]!.code).toMatch(/^curl https:\/\/sentry\.io\/api\/0\/projects\/\{organization_id_or_slug\}/);
    expect(blocks[1]!.code.startsWith("[")).toBe(true);
    expect(blocks[1]!.code).not.toContain("Copied");
  });

  it("reads Hugo's chroma blocks with the language from the code class: 10 of 10 pre elements", () => {
    const blocks = extractGeneric(recordedPage([["html", "generic/hugo-quick-start.html"]])).groups.flatMap((group) => group.blocks);
    expect(blocks).toHaveLength(10);
    expect(new Set(blocks.map((block) => block.lang))).toEqual(new Set(["text"]));
    expect(blocks[0]!.code).toBe("hugo version");
  });

  it("reads Twilio's twin: 11 fences, the eight SDK languages one group", () => {
    const read = extractGeneric(recordedPage([["md-twin", "generic/twilio-message-resource.md"]]));
    expect(blockCount(read)).toBe(11);
    const sdk = read.groups.find((group) => group.blocks.length === 8);
    expect(sdk?.blocks.map((block) => block.lang)).toEqual(["js", "python", "csharp", "java", "go", "php", "ruby", "bash"]);
  });

  it("keeps the rendition with the most blocks", () => {
    const rendition = (name: "md-twin" | "html", text: string) => ({ rendition: name, url: `u.${name}`, contentType: name === "html" ? "text/html" : "text/markdown", text, hash: contentDigest(text) });
    const page = { ref: { url: "u", kind: "guide" as const, foundBy: ["user" as const] }, renditions: [rendition("md-twin", "```sh\na\n```\n"), rendition("html", "<pre>a</pre><p>x</p><pre>b</pre>")] };
    expect(blockCount(extractGeneric(page))).toBe(2);
    expect(blockCount(extractRendition(page.renditions[0]!, "u"))).toBe(1);
  });
});
