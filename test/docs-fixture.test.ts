// Port of test/docs-check-fixture.test.ts onto checkDocs (design PR 9 section 5, step M4). Input stays
// test/fixtures/docs-check: 2 pages, 11 code blocks, 7 good and 3 broken by the v1 count.
//
// What moved, row by row (v1 status -> v2 status):
//   guides/messages.mdx:41 curl, :47 ts, :54 python   drift -> drift (same kinds, same found and expected)
//   guides/messages.mdx:31 cli, quickstart.md:8 curl, :21 ts, :35 python   ok -> ok
//   guides/messages.mdx:18 http, :24 fetch   ok -> ok. The three blocks of one <RequestExample> bind to three
//     different operations, so the tabs judge does not compare them (fix-review restored the v1 controls), and a
//     credential built from a variable is not judged for placement.
//   quickstart.md:46 json   ok -> skipped, unbound: v1 bound it to the page's one POST; the binder of design 4.4
//     binds a response only to its own group or to a request group directly before it.
//   quickstart.md:58 go   skipped (language not checked) -> skipped (not-api: no API package was given for Go).
// Not ported: the Python "corrected" example (the Python judge of PR 4's read gives no edit), and the v1
// execution rows (executions are now exchanges behind findings; the stand-in run is tested on its tier below).
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { checkDocs, type CheckDocsOptions } from "../src/docs/index.js";
import { docsExitCode, formatDocs, type DocsReport } from "../src/docs/report.js";
import { createRuntimeContext } from "../src/runtime/context.js";

const root = join(import.meta.dirname, "fixtures", "docs-check");

function options(extra: Partial<CheckDocsOptions> = {}): CheckDocsOptions {
  return {
    source: join(root, "docs"),
    spec: [join(root, "openapi.yaml")],
    sdks: [join(root, "sdk-ts"), `py:${join(root, "sdk-py")}`],
    cli: { name: "parcel", source: join(root, "cli") },
    hosts: [],
    mode: "static",
    run: false,
    set: {},
    agentDocs: true,
    ...extra,
  };
}

async function run(extra: Partial<CheckDocsOptions> = {}): Promise<DocsReport> {
  return checkDocs(options(extra), createRuntimeContext({ cwd: root, processEnv: {} }));
}

const findingsOf = (report: DocsReport, id: string) => {
  const row = report.examples.find((example) => example.id === id)!;
  return report.findings.filter((finding) => row.findings.includes(finding.fingerprint));
};

describe("docs-check on the v1 fixture, through checkDocs", () => {
  it("keeps the three v1 drifts and the v1 passes (v1: 7 good and 3 broken)", async () => {
    const report = await run();
    const status = Object.fromEntries(report.examples.map((example) => [example.id, example.status]));
    expect(status).toEqual({
      "guides/messages.mdx:18": "ok",
      "guides/messages.mdx:24": "ok",
      "guides/messages.mdx:31": "ok",
      "guides/messages.mdx:41": "drift",
      "guides/messages.mdx:47": "drift",
      "guides/messages.mdx:54": "drift",
      "quickstart.md:8": "ok",
      "quickstart.md:21": "ok",
      "quickstart.md:35": "ok",
      "quickstart.md:46": "skipped",
      "quickstart.md:58": "skipped",
    });
    const byId = new Map(report.examples.map((example) => [example.id, example]));
    expect(byId.get("quickstart.md:46")!.reason).toBe("unbound");
    expect(byId.get("quickstart.md:58")!.reason).toMatch(/^not-api/);
    expect(report.findings.filter((finding) => finding.kind === "tab-mismatch" || finding.kind === "auth-placement")).toEqual([]);
    expect(report.counts).toMatchObject({ pages: 2, examples: 11, checked: 9, ok: 6, drift: 3, skipped: 2, paramDocs: 2 });
    expect(docsExitCode(report)).toBe(1);
  });

  it("names what differs in each v1 broken example, and writes the corrected TypeScript example", async () => {
    const report = await run();
    const curl = findingsOf(report, "guides/messages.mdx:41").filter((finding) => finding.kind !== "tab-mismatch");
    expect(curl.map((finding) => [finding.kind, finding.anchors?.find((anchor) => anchor.startsWith("found:"))])).toEqual([
      ["invalid-enum", "found:urgent"],
      ["unknown-field", "found:subjct"],
    ]);
    expect(curl.every((finding) => finding.operationKey === "POST /messages")).toBe(true);
    const ts = findingsOf(report, "guides/messages.mdx:47").filter((finding) => finding.kind !== "tab-mismatch");
    expect(ts.map((finding) => [finding.kind, finding.evidenceClass])).toEqual([["unknown-sdk-argument", "compiled"]]);
    expect(report.examples.find((example) => example.id === "guides/messages.mdx:47")!.corrected).toContain('parcel.messages.list({ status: "sent", limit: 10 })');
    const py = findingsOf(report, "guides/messages.mdx:54").filter((finding) => finding.kind !== "tab-mismatch");
    expect(py.map((finding) => [finding.kind, finding.anchors?.find((anchor) => anchor.startsWith("expected:"))])).toEqual([["unknown-sdk-argument", "expected:message_id"]]);
  });

  it("blames docs only through a rule that fixes it, and no static finding is high (decisions 5 and 7)", async () => {
    const report = await run();
    const RULE_FIXED = new Set(["tab-mismatch", "expected-failure-passed", "llms-dead-link", "twin-lossy"]);
    expect(report.findings.filter((finding) => finding.blame === "docs" && !RULE_FIXED.has(finding.kind))).toEqual([]);
    const STRONG = new Set(["executed-wire", "executed-result", "compiled"]);
    expect(report.findings.filter((finding) => finding.severity === "high" && !finding.evidence.some((row) => STRONG.has(row.class)))).toEqual([]);
  });

  it("sends the request examples to the stand-in with --execute and keeps the static findings", async () => {
    const report = await run({ mode: "execute" });
    const tiers = Object.fromEntries(report.examples.map((example) => [example.id, example.tier]));
    expect(tiers).toMatchObject({ "guides/messages.mdx:18": "sent", "guides/messages.mdx:41": "sent", "quickstart.md:8": "sent", "guides/messages.mdx:47": "compiled" });
    expect(report.examples.find((example) => example.id === "quickstart.md:8")).toMatchObject({ status: "ok", checkedAgainst: ["spec", "stand-in"] });
    const sent = findingsOf(report, "guides/messages.mdx:41").filter((finding) => finding.evidenceClass === "executed-wire" || finding.evidence.some((row) => row.class === "executed-wire"));
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((finding) => finding.severity === "high")).toBe(true);
    expect(report.counts.drift).toBe(3);
  });

  it("prints every output format without losing a finding", async () => {
    const report = await run();
    expect(formatDocs(report, "text")).toContain("2 pages, 11 code blocks: 9 checked (6 ok, 3 drift), 2 skipped. 2 parameter rows checked.");
    const json = JSON.parse(formatDocs(report, "json")) as DocsReport;
    expect(json.schema).toBe("lockstep.docs-check/v2");
    expect(json.findings).toHaveLength(report.findings.length);
    expect(json.examples.every((example) => typeof example.id === "string" && typeof example.file === "string" && typeof example.code === "string")).toBe(true);
    const repo = resolve(import.meta.dirname, "..");
    const annotations = formatDocs(report, "github", { workspace: repo }).split("\n").filter((line) => line.startsWith("::error "));
    expect(annotations).toHaveLength(report.counts.errors);
    // GitHub attaches an annotation to the diff only when the path is relative to the repository root.
    expect(annotations.every((line) => /^::error file=test\/fixtures\/docs-check\/docs\/(guides\/messages\.mdx|quickstart\.md),line=\d+,/.test(line))).toBe(true);
    expect(formatDocs(report, "github", { workspace: join(repo, "test") }).split("\n")[0]).toMatch(/^::error file=fixtures\/docs-check\/docs\/guides\/messages\.mdx,line=\d+,/);
    expect(formatDocs(report, "markdown")).toMatch(/\| `guides\/messages\.mdx:\d+` \| unknown-sdk-argument \| high \| ambiguous \|/);
  });
});

describe("the routes view (docs/legacy/routes-view.ts) that src/routes/docs.ts re-exports", () => {
  it("reads .rst, .txt and .adoc pages as v1 did (fix-review regression: they gave zero endpoints)", async () => {
    const { extractDocs } = await import("../src/docs/legacy/routes-view.js");
    const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(join(tmpdir(), "routes-view-rst-"));
    try {
      writeFileSync(join(dir, "api.rst"), "Messages\n========\n\nPOST /v1/messages sends one.\n\nGET /v1/messages lists them.\n");
      writeFileSync(join(dir, "notes.txt"), "GET /v1/orders returns orders.\n");
      writeFileSync(join(dir, "guide.adoc"), "= Guide\n\nDELETE /v1/orders/{id} removes one.\n");
      const view = await extractDocs(dir);
      expect(view.filesRead).toBe(3);
      expect(view.endpoints.map((endpoint) => endpoint.shape).sort()).toEqual(["DELETE /v1/orders/{}", "GET /v1/messages", "GET /v1/orders", "POST /v1/messages"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads HTML through parse5: highlighted curl, a curl in an attribute or a script template, entities, page lines", async () => {
    const { extractDocsText } = await import("../src/routes/docs.js");
    const html = [
      "<!doctype html><html><body>",
      '<h2 id="list">List events</h2>',
      '<pre><span class="token function">curl</span> https://api.x.test/v1/projects/<span>{</span>project<span>}</span>/events/ <span>\\</span>',
      " <span>-H</span> <span>&#39;Authorization: Bearer sk_live_abcdefgh123&#39;</span></pre>",
      '<div data-props="{&quot;code&quot;:&quot;curl -X DELETE https://api.x.test/v1/labels/42&quot;}"></div>',
      '<script type="text/template"><pre><code>curl --request PUT &#39;https://api.x.test/v1/labels/7&#39;</code></pre></script>',
      "<p>Call <code>GET /v1/labels?limit=2&amp;page=3</code> first.</p>",
      "</body></html>",
    ].join("\n");
    const rows = extractDocsText(html, "api.html").map((endpoint) => `${endpoint.shape} ${endpoint.notation} ${endpoint.context} @${endpoint.line} ${endpoint.anchor ?? ""}`);
    expect(rows).toEqual([
      "GET /v1/projects/{}/events curl code @3 #list",
      "DELETE /v1/labels/{} curl code @5 #list",
      "PUT /v1/labels/{} curl code @6 #list",
      "GET /v1/labels verb-path code @7 #list",
    ]);
    expect(extractDocsText(html, "api.html").map((endpoint) => endpoint.snippet).join(" ")).not.toContain("sk_live_abcdefgh123");
  });

  it("reads one .txt, .rst or .adoc file given by path through the src/routes/docs.ts shim, as v1 did", async () => {
    const { extractDocs } = await import("../src/routes/docs.js");
    const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(join(tmpdir(), "routes-view-one-"));
    try {
      for (const extension of [".txt", ".rst", ".adoc"]) {
        const file = join(dir, `api${extension}`);
        writeFileSync(file, "Orders\n\nGET /v1/orders returns orders.\n\n    curl https://api.shop.test/v1/orders -d sku=1\n");
        const view = await extractDocs(file);
        expect(view.filesRead).toBe(1);
        expect(view.endpoints.map((endpoint) => `${endpoint.shape} ${endpoint.file}:${endpoint.line} ${endpoint.notation}`)).toEqual([`GET /v1/orders ${file}:3 verb-path`, `POST /v1/orders ${file}:5 curl`]);
        expect(view.hosts).toEqual(["api.shop.test"]);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("lists each request example and each endpoint named outside code, as the v1 reader did", async () => {
    const { extractDocs } = await import("../src/docs/legacy/routes-view.js");
    const view = await extractDocs(join(root, "docs"));
    expect(view.filesRead).toBe(2);
    expect(view.hosts).toEqual(["api.parcel.test"]);
    const rows = view.endpoints.map((endpoint) => [endpoint.shape, endpoint.file, endpoint.line, endpoint.notation]);
    expect(rows).toEqual(expect.arrayContaining([
      ["GET /v1/messages", "guides/messages.mdx", 3, "verb-path"],
      ["GET /v1/messages/{}", "guides/messages.mdx", 6, "verb-path"],
      ["POST /v1/messages", "guides/messages.mdx", 41, "curl"],
      ["POST /v1/messages", "quickstart.md", 3, "verb-path"],
      ["POST /v1/messages", "quickstart.md", 8, "curl"],
    ]));
    const curl = view.endpoints.find((endpoint) => endpoint.line === 41)!;
    expect([...curl.body].sort()).toEqual(["priority", "subjct", "to"]);
    expect(view.endpoints.every((endpoint) => !/pk_test_123/.test(endpoint.snippet))).toBe(true);
    await expect(extractDocs(join(root, "missing"))).rejects.toThrow(/does not exist/);
  }, 60_000);
});

describe("one docs mistake is one finding (fix-review: unknown-endpoint also came out as operation-disagreement)", () => {
  it("a misspelt route gives unknown-endpoint and no disagreement finding for the same block", async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(join(tmpdir(), "docs-one-finding-"));
    try {
      writeFileSync(join(dir, "orders.md"), "# Orders\n\n```bash\ncurl https://api.shop.test/v2/orderz/ord_123\n```\n");
      const report = await checkDocs(
        { source: dir, spec: [join(import.meta.dirname, "fixtures/docs/models/e1/shop.yaml")], sdks: [], hosts: [], mode: "static", run: false, set: {}, agentDocs: false },
        createRuntimeContext({ cwd: dir, processEnv: {} }),
      );
      const kinds = report.findings.map((finding) => finding.kind);
      expect(kinds).toContain("unknown-endpoint");
      expect(kinds.filter((kind) => kind.endsWith("-disagreement"))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
