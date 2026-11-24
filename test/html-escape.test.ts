import { describe, expect, it } from "vitest";
import { escapeHtml } from "../src/html-escape.js";

describe("escapeHtml", () => {
  it("escapes the five characters that end text or an attribute value", () => {
    expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe("&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;");
    expect(escapeHtml("&amp;")).toBe("&amp;amp;");
  });
});
