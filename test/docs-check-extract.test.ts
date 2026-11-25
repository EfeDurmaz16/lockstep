import { describe, expect, it } from "vitest";
import { extractHtml, extractMarkdown, parseInfo } from "../src/docs-check/extract.js";
import { parseOpenApi } from "./helpers/compat.js";
import { runDocsCheck } from "../src/docs-check/index.js";
import { crawlDocs, llmsLinks, parseRobots, robotsAllows } from "../src/docs-check/source.js";
import { docsCheckExitCode, formatDocsCheckGithub } from "../src/docs-check/report.js";

describe("extracting examples from Markdown and MDX", () => {
  it("records the docs line of the first code line, the fence title and the request/response role", () => {
    const page = { file: "a.mdx", format: "mdx" as const, text: ["# Send", "", "<RequestExample>", "", "  ```bash cURL theme={\"x\":1}", "  curl https://api.test/a", "  ```", "", "</RequestExample>", "", "```json 201", "{\"id\": \"1\"}", "```"].join("\n") };
    const { blocks } = extractMarkdown(page);
    expect(blocks.map((block) => [block.line, block.language, block.title, block.role, block.code])).toEqual([
      [6, "curl", "cURL", "request", "curl https://api.test/a"],
      [12, "json", "201", "response", "{\"id\": \"1\"}"],
    ]);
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
    const page = extractMarkdown({ file: "u.mdx", format: "mdx", text });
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
    const page = extractMarkdown({ file: "e.md", format: "markdown", text: "## GET /v1/users/{id}\n\nThen call `DELETE /v1/users/{id}`.\n" });
    expect(page.endpoints.map((endpoint) => [endpoint.method, endpoint.path, endpoint.line, endpoint.source])).toEqual([
      ["GET", "/v1/users/{id}", 1, "heading"],
      ["DELETE", "/v1/users/{id}", 3, "prose"],
    ]);
  });
});

describe("extracting examples from HTML", () => {
  it("strips highlighter spans, decodes entities and keeps source lines", () => {
    const html = [
      "<html><body>",
      "<h2>Create</h2>",
      "<pre><code class=\"language-bash\"><span>curl -X POST https://api.test/v1/users \\</span>",
      "<span>  -d &#39;{&quot;email&quot;: &quot;a@b.c&quot;}&#39;</span></code></pre>",
      "<h3>Query parameters</h3>",
      "<table><tr><th>Name</th><th>Type</th></tr>",
      "<tr><td><code>limit</code></td><td>integer</td></tr></table>",
      "</body></html>",
    ].join("\n");
    const page = extractHtml({ file: "u.html", format: "html", text: html });
    expect(page.blocks.map((block) => [block.line, block.language, block.code])).toEqual([[3, "curl", "curl -X POST https://api.test/v1/users \\\n  -d '{\"email\": \"a@b.c\"}'"]]);
    expect(page.params.map((param) => [param.name, param.location, param.line])).toEqual([["limit", "query", 7]]);
  });
});

const USERS = `
openapi: 3.1.0
info: { title: U, version: 1.0.0 }
servers: [{ url: https://api.test/v1 }]
paths:
  /users:
    post:
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [email]
              properties:
                email: { type: string }
                nickname: { type: string }
                metadata: { type: object, additionalProperties: { type: string } }
      responses:
        '201':
          description: OK
          content:
            application/json:
              schema: { type: object, properties: { id: { type: string } } }
  /users/{user_id}:
    get:
      parameters: [{ name: user_id, in: path, required: true, schema: { type: string } }]
      responses: { '200': { description: OK } }
`;

describe("prose and parameter checks on a page", () => {
  const spec = { path: "u.yaml", ir: parseOpenApi("u.yaml", USERS) };

  it("flags an undocumented field and a required mismatch, but not SDK-only, nested, or renamed path params", async () => {
    const text = [
      "---",
      "api: 'POST /v1/users'",
      "---",
      "## Body",
      "**email** `string`",
      "**nickname** `string` *required*",
      "**react** `ReactNode`",
      "Only available in the Node.js SDK.",
      "**metadata** `object`",
      "**properties**",
      "**key** `string` *required*",
      "**colour** `string`",
      "",
      "See `GET /v1/users/{id}` and `POST /v1/users/{id}/disable`.",
    ].join("\n");
    const report = await runDocsCheck({ source: "docs", spec, pages: [{ file: "users.mdx", format: "mdx", text }] });
    expect(report.prose.map((finding) => [finding.kind, finding.severity, finding.line, finding.found])).toEqual([
      ["unknown-endpoint", "error", 14, "POST /v1/users/{id}/disable"],
      ["required-mismatch", "warning", 6, "required"],
    ]);
    // email, nickname and metadata are checked; react is SDK-only and key and colour sit under a nested list.
    expect(report.counts.paramDocs).toBe(3);
  });

  it("skips an error-shaped response sample instead of reporting its keys", async () => {
    const text = ["```bash", "curl -X POST https://api.test/v1/users -d '{\"email\": \"a@b.c\"}'", "```", "", "```json Response", "{\"statusCode\": 422, \"name\": \"validation_error\", \"message\": \"bad\"}", "```"].join("\n");
    const report = await runDocsCheck({ source: "docs", spec, pages: [{ file: "e.md", format: "markdown", text }] });
    expect(report.examples.map((example) => [example.language, example.status, example.reason])).toEqual([["curl", "ok", undefined], ["json", "skipped", "error response sample"]]);
  });

  it("reports unknown response fields in a success sample tied to the request above it", async () => {
    const text = ["```bash", "curl -X POST https://api.test/v1/users -d '{\"email\": \"a@b.c\"}'", "```", "", "```json Response", "{", "  \"id\": \"u_1\",", "  \"emial\": \"a@b.c\"", "}", "```"].join("\n");
    const report = await runDocsCheck({ source: "docs", spec, pages: [{ file: "r.md", format: "markdown", text }] });
    const json = report.examples.find((example) => example.language === "json")!;
    expect(json.findings.map((finding) => [finding.kind, finding.line, finding.found])).toEqual([["unknown-response-field", 8, "emial"]]);
  });
});

describe("polite crawling", () => {
  it("parses robots.txt groups and longest-match rules", () => {
    const robots = parseRobots("User-agent: *\nDisallow: /docs/private\nAllow: /docs/private/ok\nCrawl-delay: 2\n", "lockstep-docs-check/0.2");
    expect([robotsAllows(robots, "/docs/a"), robotsAllows(robots, "/docs/private/x"), robotsAllows(robots, "/docs/private/ok/y")]).toEqual([true, false, true]);
    expect(robots.crawlDelayMs).toBe(2000);
    expect(llmsLinks("- [A](https://d.test/docs/a.md): x\n- [B](/docs/b.md)", new URL("https://d.test/llms.txt"))).toEqual(["https://d.test/docs/a.md", "https://d.test/docs/b.md"]);
  });

  it("prefers llms.txt, stays in scope, obeys robots, caps pages and waits between requests", async () => {
    const served: string[] = [];
    const waits: number[] = [];
    const site: Record<string, { type: string; body: string }> = {
      "https://d.test/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow: /docs/api/secret\n" },
      "https://d.test/docs/llms.txt": { type: "text/plain", body: "- [a](https://d.test/docs/api/a.md)\n- [s](https://d.test/docs/api/secret.md)\n- [o](https://d.test/blog/x.md)\n- [b](https://d.test/docs/api/b.md)\n- [c](https://d.test/docs/api/c.md)" },
      "https://d.test/docs/api/a.md": { type: "text/markdown", body: "# A" },
      "https://d.test/docs/api/b.md": { type: "text/markdown", body: "# B" },
    };
    const fetchImpl = (async (input: string | URL) => {
      const url = String(input);
      served.push(url);
      const hit = site[url];
      return new Response(hit?.body ?? "missing", { status: hit ? 200 : 404, headers: { "content-type": hit?.type ?? "text/plain" } });
    }) as typeof fetch;
    const { pages, stats } = await crawlDocs("https://d.test/docs/api/", { fetchImpl, maxPages: 2, delayMs: 50, sleep: async (ms) => void waits.push(ms) });
    expect(pages.map((page) => page.file)).toEqual(["https://d.test/docs/api/a.md", "https://d.test/docs/api/b.md"]);
    expect(stats).toMatchObject({ index: "https://d.test/docs/llms.txt", skippedByRobots: 1, limitHit: true });
    expect(served).not.toContain("https://d.test/blog/x.md");
    expect(served).not.toContain("https://d.test/docs/api/secret.md");
    expect(waits.length).toBeGreaterThan(0);
  });
});

describe("crawl scope and request budget", () => {
  function siteFetch(site: Record<string, { status?: number; type?: string; body?: string; location?: string }>, served: string[]) {
    return (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      served.push(url);
      expect(init?.redirect).toBe("manual");
      const hit = site[url];
      if (!hit) return new Response("missing", { status: 404, headers: { "content-type": "text/plain" } });
      const headers: Record<string, string> = { "content-type": hit.type ?? "text/html" };
      if (hit.location) headers.location = hit.location;
      return new Response(hit.body ?? null, { status: hit.status ?? 200, headers });
    }) as typeof fetch;
  }

  it("re-checks scope on every redirect hop and never fetches the other origin", async () => {
    const served: string[] = [];
    const fetchImpl = siteFetch({
      "https://d.test/docs/": { body: '<a href="/docs/moved">m</a> <a href="/docs/old">o</a>' },
      "https://d.test/docs/moved": { status: 302, location: "https://evil.test/evil/page" },
      "https://d.test/docs/old": { status: 301, location: "/docs/new.md" },
      "https://d.test/docs/new.md": { type: "text/markdown", body: "# New" },
      "https://evil.test/evil/page": { type: "text/markdown", body: "```bash\ncurl https://api.test/v1/nope\n```" },
    }, served);
    const { pages, stats } = await crawlDocs("https://d.test/docs/", { fetchImpl, delayMs: 0, sleep: async () => undefined });
    expect(served).not.toContain("https://evil.test/evil/page");
    expect(pages.map((page) => page.file)).toEqual(["https://d.test/docs/", "https://d.test/docs/new.md"]);
    expect(stats.failed).toContainEqual({ url: "https://d.test/docs/moved", reason: "redirects to https://evil.test/evil/page, outside https://d.test/docs/" });
  });

  it("counts every request against the budget, dead links included", async () => {
    const served: string[] = [];
    const links = Array.from({ length: 40 }, (_, i) => `<a href="/docs/missing${i}">x</a>`).join(" ");
    const fetchImpl = siteFetch({ "https://d.test/docs/": { body: links } }, served);
    const { stats } = await crawlDocs("https://d.test/docs/", { fetchImpl, maxPages: 3, delayMs: 0, sleep: async () => undefined });
    expect(served.length).toBeLessThanOrEqual(3 * 2 + 5);
    expect(stats.limitHit).toBe(true);
  });

  it("refuses a body over the byte cap even without a content-length", async () => {
    const served: string[] = [];
    const fetchImpl = siteFetch({ "https://d.test/docs/big.md": { type: "text/markdown", body: "x".repeat(5000) } }, served);
    const { pages, stats } = await crawlDocs("https://d.test/docs/big.md", { fetchImpl, maxBytes: 1000, delayMs: 0, sleep: async () => undefined });
    expect(pages).toEqual([]);
    expect(stats.failed).toContainEqual({ url: "https://d.test/docs/big.md", reason: "larger than 1000 bytes" });
  });
});

describe("exit policy and annotations", () => {
  it("exits 2 when nothing could be checked, 1 on errors, 0 when clean", async () => {
    const spec = { path: "u.yaml", ir: parseOpenApi("u.yaml", USERS) };
    const none = await runDocsCheck({ source: "docs", spec, pages: [{ file: "g.md", format: "markdown", text: "```go\nfmt.Println(1)\n```" }] });
    expect(docsCheckExitCode(none)).toBe(2);
    const empty = await runDocsCheck({ source: "docs", spec, pages: [] });
    expect(docsCheckExitCode(empty)).toBe(2);
    const bad = await runDocsCheck({ source: "docs", spec, pages: [{ file: "b.md", format: "markdown", text: "```bash\ncurl https://api.test/v1/userz\n```" }] });
    expect(docsCheckExitCode(bad)).toBe(1);
    const good = await runDocsCheck({ source: "docs", spec, pages: [{ file: "g.md", format: "markdown", text: "```bash\ncurl https://api.test/v1/users/u_1\n```" }] });
    expect(docsCheckExitCode(good)).toBe(0);
    expect(formatDocsCheckGithub(bad).split("\n")[0]).toMatch(/^::error file=docs\/b\.md,line=2,title=docs-check unknown-endpoint::GET \/v1\/userz is not in the spec/);
  });
});
