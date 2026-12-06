import { describe, expect, it } from "vitest";
import { blocksOf, extractMarkdownPage, parseInfo } from "../src/docs/adapters/markdown.js";
import { recorded } from "./fixtures/docs/pages/load.js";

const md = (text: string, file = "a.mdx") => extractMarkdownPage(text, { file, rendition: "local-file" });

// The first four cases re-assert test/docs-check-extract.test.ts against the moved reader. The block's
// language class and request or response role are no longer the reader's (model.ts decides them), so those
// assertions become the raw fence token and the container the block sits in.
describe("Markdown and MDX, as docs-check read them", () => {
  it("records the line of the first code line, the fence title and the container group", () => {
    const text = ["# Send", "", "<RequestExample>", "", "  ```bash cURL theme={\"x\":1}", "  curl https://api.test/a", "  ```", "", "</RequestExample>", "", "```json 201", "{\"id\": \"1\"}", "```"].join("\n");
    const { groups } = md(text);
    expect(groups.map((group) => [group.source, group.blocks.map((block) => [block.line, block.lang, block.title, block.code, block.tab?.group])])).toEqual([
      ["code-group", [[6, "bash", "cURL", "curl https://api.test/a", "RequestExample@3"]]],
      ["single", [[12, "json", "201", "{\"id\": \"1\"}", undefined]]],
    ]);
    expect(groups[0]!.blocks[0]!.headingPath).toEqual(["Send"]);
  });

  it("parses info strings with titles, meta and line highlights", () => {
    expect(parseInfo("ts title=\"Node.js\" {1-3}")).toEqual({ lang: "ts", title: "Node.js" });
    expect(parseInfo("python Python theme={\"theme\":{\"light\":\"a\"}}")).toEqual({ lang: "python", title: "Python" });
    expect(parseInfo("js")).toEqual({ lang: "js" });
  });

  it("reads parameter tables, Mintlify fields, bold-name rows and the frontmatter endpoint", () => {
    const text = [
      "---",
      "api: 'POST https://api.test/v1/users'",
      "---",
      "## Body parameters",
      "| Field | Type | Required |",
      "| --- | --- | --- |",
      "| `email` | string | yes |",
      "| `nickname` | string | no |",
      "<ParamField body=\"role\" type=\"string\" required>",
      "Role.",
      "</ParamField>",
      "**reply\\_to** `string` *required*",
      "**react** `React.ReactNode`",
      "The component. *Only available in the Node.js",
      "SDK.*",
      "**metadata**",
      "**key** `string`",
    ].join("\n");
    const page = md(text, "u.mdx");
    expect(page.pageEndpoint).toMatchObject({ method: "POST", path: "https://api.test/v1/users", source: "frontmatter" });
    expect(page.params.map((param) => [param.name, param.location, param.required, param.nested, param.style])).toEqual([
      ["email", "body", true, false, "table"],
      ["nickname", "body", false, false, "table"],
      ["role", "body", true, false, "component"],
      ["reply_to", "body", true, false, "bold"],
      ["react", "body", undefined, false, "bold"],
      ["key", "body", undefined, true, "bold"],
    ]);
    expect(page.params[4]!.description).toBe("The component. *Only available in the Node.js SDK.*");
  });

  it("finds endpoints named in headings and prose", () => {
    const page = md("## GET /v1/users/{id}\n\nThen call `DELETE /v1/users/{id}`.\n", "e.md");
    expect(page.endpoints.map((endpoint) => [endpoint.method, endpoint.path, endpoint.line, endpoint.source])).toEqual([
      ["GET", "/v1/users/{id}", 1, "heading"],
      ["DELETE", "/v1/users/{id}", 3, "prose"],
    ]);
  });
});

describe("what the move adds", () => {
  it("reads fences inside block quotes, which hold most of Perplexity's twin", () => {
    const text = recorded("mintlify/perplexity-quickstart.md");
    const blocks = blocksOf(md(text));
    expect(blocks).toHaveLength(12);
    const quoted = blocks.filter((block) => text.split("\n")[block.line! - 2]!.startsWith(">"));
    expect(quoted.length).toBeGreaterThan(0);
    for (const block of quoted) expect(block.code.startsWith(">")).toBe(false);
  });

  it("keeps a three-backtick fence inside a four-backtick one as code", () => {
    const blocks = blocksOf(md(recorded("mintlify/mintlify-code.md")));
    expect(blocks).toHaveLength(13);
    const format = blocks.find((block) => block.title === "Format");
    expect(format?.lang).toBe("mdx");
    expect(format?.code).toMatch(/^```java HelloWorld\.java/);
  });

  it("groups adjacent fences while their labels differ, and a repeated label or prose starts a new group", () => {
    const resend = md(recorded("mintlify/resend-send-email.md"));
    expect(resend.groups.map((group) => [group.source, group.blocks.length])).toEqual([
      ["single", 1],
      ["adjacent-fences", 11],
    ]);
    expect(resend.groups[1]!.blocks.map((block) => block.tab?.label)).toEqual(["Node.js", "PHP", "Python", "Ruby", "Go", "Rust", "Java", ".NET", "cURL", "CLI", "Response"]);
    const text = ["## A", "```js", "a()", "```", "```js", "b()", "```", "Then:", "```py", "c()", "```"].join("\n");
    expect(md(text).groups.map((group) => group.blocks.map((block) => block.code))).toEqual([["a()"], ["b()"], ["c()"]]);
  });

  it("tracks the heading path and keeps the prose line before a block", () => {
    const text = ["# Guide", "## Send", "### Python", "Example response", "```json", "{}", "```", "## Other", "```sh", "x", "```"].join("\n");
    const blocks = blocksOf(md(text));
    expect(blocks.map((block) => [block.headingPath, block.commentBefore])).toEqual([
      [["Guide", "Send", "Python"], "Example response"],
      [["Guide", "Other"], undefined],
    ]);
  });

  it("labels blocks inside Tabs by the tab title", () => {
    const text = ["<Tabs>", "<Tab title=\"Node\">", "```js", "a()", "```", "</Tab>", "<Tab title=\"Python\">", "```py", "a()", "```", "</Tab>", "</Tabs>"].join("\n");
    const [group] = md(text).groups;
    expect(group?.source).toBe("platform-tabs");
    expect(group?.blocks.map((block) => block.tab?.label)).toEqual(["Node", "Python"]);
  });

  it("marks a page generated from a spec by its openapi frontmatter", () => {
    expect(md("---\nopenapi: post /emails\n---\n# Send\n").generatedFromSpec).toBe(true);
    expect(md("# Guide\n").generatedFromSpec).toBe(false);
  });
});
