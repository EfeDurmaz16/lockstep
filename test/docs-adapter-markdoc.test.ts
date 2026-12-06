import { beforeAll, describe, expect, it } from "vitest";
import { htmlParserReady } from "../src/docs/adapters/html.js";
import { adapterFor, extractPage } from "../src/docs/adapters/index.js";
import { codeLinesText, jsonObjectAfter, markdocAdapter } from "../src/docs/adapters/markdoc.js";
import { blockCount, extractGeneric } from "../src/docs/adapters/generic.js";
import { contentDigest } from "../src/source/document.js";
import type { FetchedPage } from "../src/docs/adapters/types.js";
import { recordedPage, siteOf } from "./fixtures/docs/pages/load.js";

// parse5 loads asynchronously (an ES module only); the production entry points await this too.
beforeAll(htmlParserReady);

const site = siteOf("markdoc");
const FIXTURE = "markdoc/stripe-customers-create.html";
// Counted on the live page (2026-12-01) and kept by the trim: 6 operations x 14 tabs, plus 7 response samples.
const TAB_FENCES = 84;
const RESPONSE_FENCES = 7;
const TABS = [
  "curl/resources", "cli/resources", "ruby/resources", "ruby/services", "python/resources", "python/services", "php/resources",
  "java/resources", "java/services", "node/resources", "go/resources", "go/services", "dotnet/resources", "dotnet/services",
];
const OPERATIONS = ["POST /v1/customers", "POST /v1/customers/{id}", "GET /v1/customers/{id}", "GET /v1/customers", "DELETE /v1/customers/{id}", "GET /v1/customers/search"];

function inline(html: string): FetchedPage {
  return { ref: { url: "https://docs.test/api/x", kind: "reference-generated", foundBy: ["user"] }, renditions: [{ rendition: "html", url: "https://docs.test/api/x", contentType: "text/html", text: html, hash: contentDigest(html) }] };
}

describe("Markdoc adapter (Stripe render tree)", () => {
  it("is the markdoc row of the adapter table and always wants the HTML", () => {
    expect(adapterFor("markdoc")).toBe(markdocAdapter);
    expect(markdocAdapter.wants({ url: "https://docs.stripe.com/api/customers/create", kind: "reference-generated", foundBy: ["sitemap"] }, site)).toEqual(["html"]);
  });

  it("reads every Fence of the create-customer page and passes the count check", () => {
    const read = extractPage(recordedPage([["html", FIXTURE]], "reference-generated"), site);
    expect(read.adapter).toBe("markdoc");
    expect(read.platformCount).toBe(TAB_FENCES + RESPONSE_FENCES);
    expect(blockCount(read)).toBe(TAB_FENCES + RESPONSE_FENCES);
    expect(read.ok).toBe(true);
    expect(read.generatedFromSpec).toBe(true);

    const tabbed = read.groups.filter((group) => group.blocks.some((block) => block.tab));
    const tabBlocks = tabbed.flatMap((group) => group.blocks);
    // Acceptance (G9-08): at least 80 of the 84 tab fences; all 84 are read.
    expect(tabBlocks.length).toBeGreaterThanOrEqual(80);
    expect(tabBlocks).toHaveLength(TAB_FENCES);
    expect(tabbed.map((group) => group.operation)).toEqual(OPERATIONS);
    for (const group of tabbed) {
      expect(group.source).toBe("spec-samples");
      expect(group.blocks.map((block) => `${block.tab?.label}/${block.tab?.flavor}`)).toEqual(TABS);
      expect(new Set(group.blocks.map((block) => block.tab?.group)).size).toBe(1);
    }
  });

  it("keeps language, flavor, plaintext and the section heading", () => {
    const read = extractPage(recordedPage([["html", FIXTURE]], "reference-generated"), site);
    const create = read.groups[0]!;
    const curl = create.blocks[0]!;
    expect(curl.lang).toBe("curl");
    expect(curl.info).toBe("curl resources");
    expect(curl.headingPath).toEqual(["Create a customer"]);
    expect(curl.rendition).toBe("html");
    expect(curl.code.split("\n")[0]).toBe("curl https://api.stripe.com/v1/customers \\");
    expect(create.blocks.find((block) => block.lang === "node")?.code).toContain("stripe.customers.create(");
    expect(create.blocks.find((block) => block.tab?.label === "dotnet" && block.tab.flavor === "services")?.lang).toBe("dotnet");
  });

  it("reads response samples as their own groups, bound to their section", () => {
    const read = extractPage(recordedPage([["html", FIXTURE]], "reference-generated"), site);
    const responses = read.groups.filter((group) => group.blocks.every((block) => block.title === "Response"));
    expect(responses).toHaveLength(RESPONSE_FENCES);
    expect(responses.every((group) => group.blocks[0]!.lang === "json")).toBe(true);
    // The Customer object section has no endpoint, so its sample is a single unbound group.
    expect(responses.filter((group) => group.operation === undefined).map((group) => group.source)).toEqual(["single"]);
    expect(responses.filter((group) => group.operation).map((group) => group.operation).sort()).toEqual([...OPERATIONS].sort());
  });

  it("names every operation as page data, and no page endpoint on a page of several operations", () => {
    const read = extractPage(recordedPage([["html", FIXTURE]], "reference-generated"), site);
    expect(read.endpoints.map((entry) => `${entry.method} ${entry.path}`).sort()).toEqual([...OPERATIONS].sort());
    expect(read.endpoints.every((entry) => entry.source === "page-data")).toBe(true);
    expect(read.pageEndpoint).toBeUndefined();
  });

  it("reads far more than the rendered HTML, which shows one tab", () => {
    const generic = extractGeneric(recordedPage([["html", FIXTURE]], "reference-generated"));
    expect(blockCount(generic)).toBe(1);
  });

  it("names the page endpoint when the page holds one operation, and falls back to CodeLine text", () => {
    const state = {
      article: {
        format: "markdoc",
        content: { $$mdtype: "Tag", name: "Document", attributes: {}, children: [
          { $$mdtype: "Tag", name: "ApiSection", attributes: { title: "Delete a thing", endpoint: { method: "DELETE", uri: "/v1/things/{id}" } }, children: [
            { $$mdtype: "Tag", name: "ApirefCodegenSnippet", attributes: { method: "DELETE", endpoint: "/v1/things/{id}" }, children: [
              { $$mdtype: "Tag", name: "ApirefCodeTab", attributes: { id: "curl__resources" }, children: [
                { $$mdtype: "Tag", name: "Fence", attributes: { language: "curl", flavor: "resources" }, children: [
                  { $$mdtype: "Tag", name: "CodeLine", attributes: {}, children: ["curl -X DELETE https://api.test/v1/things/th_1 \\"] },
                  { $$mdtype: "Tag", name: "CodeLine", attributes: {}, children: ["  -u \"", { $$mdtype: "Tag", name: "ApiKey", attributes: { __md_code_plaintext: "sk_test_..." }, children: [] }, ":\""] },
                ] },
              ] },
            ] },
          ] },
        ] },
      },
    };
    const html = `<html><body><script>window.__INITIAL_STATE__ = ${JSON.stringify(state)};\nwindow.__OTHER__ = {"a": "}"};</script></body></html>`;
    const read = extractPage(inline(html), site);
    expect(read.platformCount).toBe(1);
    expect(read.groups[0]!.blocks[0]!.code).toBe('curl -X DELETE https://api.test/v1/things/th_1 \\\n  -u "sk_test_...:"');
    expect(`${read.pageEndpoint?.method} ${read.pageEndpoint?.path}`).toBe("DELETE /v1/things/{id}");
    expect(read.ok).toBe(true);
  });

  it("falls back to the rendered code when no render tree is in the scripts", () => {
    const read = extractPage(inline("<html><body><pre><code class=\"language-bash\">curl https://api.test/v1/a</code></pre><script>var x = 1;</script></body></html>"), site);
    expect(read.platformCount).toBeUndefined();
    expect(blockCount(read)).toBe(1);
    expect(read.notes.some((note) => note.includes("no Markdoc render tree"))).toBe(true);
  });

  it("finds a JSON object after a marker, braces inside strings included", () => {
    expect(jsonObjectAfter('x = 1; window.S = {"a": "{\\"}", "b": [1, {"c": 2}]};', "window.S")).toEqual({ a: '{"}', b: [1, { c: 2 }] });
    expect(jsonObjectAfter("window.S = {not json};", "window.S")).toBeUndefined();
    expect(jsonObjectAfter("nothing here", "window.S")).toBeUndefined();
    expect(codeLinesText({ name: "Fence", attributes: {}, children: [] })).toBe("");
  });
});
