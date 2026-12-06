// The agent-docs audit (design PR 9 sections 3.7 and X12, acceptance 6.2 E3) against a real recording
// server: a dead llms.txt link, a lossy markdown twin and a differing advertised spec each give their fact.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auditAgentDocs } from "../src/docs/judge/agent-docs.js";
import type { PageFetcher } from "../src/docs/site/fetcher.js";
import type { DocsModel } from "../src/docs/types.js";
import { createRuntimeContext } from "../src/runtime/context.js";
import type { PolicyFetch } from "../src/runtime/net.js";
import type { LineageFacts } from "../src/triangulate/claims.js";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/server.js";

const E3 = join(import.meta.dirname, "fixtures/docs/models/e3");

/** A small PageFetcher over the runtime's policy fetch, standing in for stage C1's createPageFetcher. */
function pageFetcher(http: PolicyFetch): PageFetcher & { sent: string[] } {
  const sent: string[] = [];
  let failed = 0;
  let bytes = 0;
  return {
    sent,
    async get(url, options) {
      sent.push(url);
      try {
        const res = await http(url, options?.accept ? { headers: { accept: options.accept } } : {});
        bytes += res.body.length;
        return { url: res.url, status: res.status, contentType: res.headers["content-type"] ?? "", text: res.text(), fromCache: false, bytes: res.body.length };
      } catch (error) {
        failed += 1;
        return { url, failed: error instanceof Error ? error.message : String(error) };
      }
    },
    stats: () => ({ requests: sent.length, notModified: 0, bytes, failed, perHostPeak: 1 }),
  };
}

const LLMS = "# Acme\n\n> Email API.\n\n- [Send](/docs/send.md): send one email\n- [List](docs/list.md)\n- [Gone](/docs/gone.md)\n* [Elsewhere](https://other.example.org/x)\n";
const TWIN_SEND = "# Send an email\n\n```bash\ncurl -X POST https://api.acme.test/emails\n```\n";

let server: RecordingServer;
let model: DocsModel;
const lineage: LineageFacts = {
  built: { "sdk:node": { fromSpec: "https://stainless.example/acme.yml", apiVersion: "2024-01-01" } },
  spec: { digest: "sha256:bbbb" },
};

beforeAll(async () => {
  server = await startRecordingServer();
  const text = (body: string) => [{ status: 200, headers: { "content-type": "text/markdown" }, body: { text: body } }];
  server.load({
    steps: [
      { match: { method: "GET", path: "/llms.txt" }, respond: text(LLMS) },
      { match: { method: "GET", path: "/llms-full.txt" }, respond: text(LLMS) },
      { match: { method: "GET", path: "/docs/send.md" }, respond: text(TWIN_SEND) },
      { match: { method: "GET", path: "/docs/list.md" }, respond: text("# List\n\n```bash\ncurl https://api.acme.test/emails\n```\n") },
    ],
    fallback: { status: 404, body: { text: "not found" } },
  });
  const origin = server.url.replace(/\/$/, "");
  model = JSON.parse(readFileSync(join(E3, "agent-docs.json"), "utf8").replaceAll("{{ORIGIN}}", origin)) as DocsModel;
});
afterAll(async () => {
  await server.close();
});

describe("auditAgentDocs", () => {
  it("states the dead llms.txt link, the lossy twin and the differing advertised spec as facts", async () => {
    const fetcher = pageFetcher(createRuntimeContext().http);
    const { facts, issues } = await auditAgentDocs(model, fetcher, lineage);
    const origin = new URL(model.site.origin).origin;

    expect(facts.llms).toEqual({ present: true, links: 4, dead: [{ url: `${origin}/docs/gone.md`, status: 404 }], fullIsIndex: true, unchecked: 1 });
    expect(facts.twins).toEqual({
      pages: 3,
      withTwin: 2,
      lossy: [{ page: `${origin}/docs/send`, htmlBlocks: 3, twinBlocks: 1, sdkCallsOnlyInHtml: true, missing: ["typescript", "python"] }],
    });
    expect(facts.spec.same).toBe("differs");
    expect(facts.spec.sdkBuiltFrom).toBe("https://stainless.example/acme.yml");
    expect(facts.spec.detail).toContain("advertised sha256:aaaa, given sha256:bbbb");
    expect(facts.spec.detail).toContain("advertised version 2024-06-01, sdk:node built for 2024-01-01");

    expect(issues.map((issue) => issue.kind).sort()).toEqual(["llms-dead-link", "spec-advertised-differs", "twin-lossy"]);
    const twin = issues.find((issue) => issue.kind === "twin-lossy")!;
    expect(twin.blocks).toEqual(["db_send0000000000a", "db_send0000000000b", "db_send0000000000c"]);
    expect(issues.find((issue) => issue.kind === "spec-advertised-differs")!.blame).toBeUndefined();
    // The off-origin link is never fetched. The list page's twin blocks are in the model, so only its link check fetches it.
    expect(fetcher.sent.some((url) => url.includes("other.example.org"))).toBe(false);
    expect(fetcher.sent.filter((url) => url.endsWith("/docs/list.md"))).toHaveLength(1);
    // Facts, never judgments: nothing above low.
    expect(issues.every((issue) => issue.severity === "low")).toBe(true);
  });

  it("says not-comparable when no fact can be compared, and same when the URL is the given spec's", async () => {
    const fetcher = pageFetcher(createRuntimeContext().http);
    const quiet: DocsModel = { ...model, site: { ...model.site, llms: { nested: [] }, pages: [], specs: [{ url: `${model.site.origin}/openapi.json`, foundBy: "llms", sniffed: "openapi" }] } };
    const none = await auditAgentDocs(quiet, fetcher, { built: {} });
    expect(none.facts.spec).toMatchObject({ same: "not-comparable" });
    expect(none.issues).toEqual([]);
    expect(none.facts.llms.present).toBe(false);
    const same = await auditAgentDocs(quiet, fetcher, { built: {}, spec: { url: `${model.site.origin}/openapi.json` } });
    expect(same.facts.spec.same).toBe("same");
    const noSpec = await auditAgentDocs({ ...quiet, site: { ...quiet.site, specs: [] } }, fetcher, lineage);
    expect(noSpec.facts.spec).toMatchObject({ same: "not-comparable", detail: "the site advertises no spec" });
    expect(fetcher.sent).toEqual([]);
  });

  it("compares the advertised spec with each given spec, not with their merged operation count (precision harness: Brevo)", async () => {
    const fetcher = pageFetcher(createRuntimeContext().http);
    const advertised = { url: `${model.site.origin}/openapi/email-api.json`, foundBy: "html-index" as const, sniffed: "openapi" as const, sha256: "sha256:email" as const, operations: 25 };
    const quiet: DocsModel = { ...model, site: { ...model.site, llms: { nested: [] }, pages: [], specs: [advertised] } };
    const given = [{ digest: "sha256:email", operations: 25 }, { digest: "sha256:sms", operations: 4 }];
    const one = await auditAgentDocs(quiet, fetcher, { built: {} }, { specOperations: 29, givenSpecs: given });
    expect([one.facts.spec.same, one.issues]).toEqual(["same", []]);
    const other = await auditAgentDocs(quiet, fetcher, { built: {} }, { specOperations: 4, givenSpecs: [given[1]!] });
    expect(other.facts.spec).toMatchObject({ same: "differs", detail: "advertised sha256:email, given sha256:sms; advertised 25 operations, given 4" });
  });

  it("a twin that writes each of the page's languages once is not lossy, however often the page repeats them (precision harness: Cohere)", async () => {
    const fetcher = pageFetcher(createRuntimeContext().http);
    const send = model.blocks.filter((block) => block.anchor.page.endsWith("/docs/send"));
    const repeated = [...send, ...send.map((block) => ({ ...block, id: `${block.id}-again` }))];
    const twin = send.map((block) => ({ ...block, id: `${block.id}-twin`, anchor: { ...block.anchor, rendition: "md-twin" as const } }));
    const page = model.site.pages.find((ref) => ref.url.endsWith("/docs/send"))!;
    const parity: DocsModel = { ...model, blocks: [...repeated, ...twin], site: { ...model.site, llms: { nested: [] }, specs: [], pages: [page] } };
    const { facts } = await auditAgentDocs(parity, fetcher, { built: {} });
    expect(facts.twins.lossy).toEqual([]);
  });

  it("stops at the request budget and counts what it did not check", async () => {
    const fetcher = pageFetcher(createRuntimeContext().http);
    const { facts } = await auditAgentDocs(model, fetcher, lineage, { maxRequests: 2 });
    expect(fetcher.sent).toHaveLength(2);
    expect(facts.llms.links).toBe(4);
    // The index and the first link were fetched; the other three links are counted as unchecked, not as dead.
    expect(facts.llms).toMatchObject({ dead: [], unchecked: 3 });
    expect(facts.twins.lossy).toEqual([]);
  });

  it("a crawl that spent the page budget still reads llms.txt, and an unread index is never reported absent (fix-review)", async () => {
    // A fetcher that already sent as many requests as the site's page budget (Resend at --max-pages 60).
    const spent = pageFetcher(createRuntimeContext().http);
    const stats = spent.stats;
    spent.stats = () => ({ ...stats(), requests: stats().requests + model.site.budget.maxPages });
    const read = await auditAgentDocs(model, spent, lineage);
    expect(read.facts.llms).toMatchObject({ present: true, links: 4, dead: [{ url: `${model.site.origin}/docs/gone.md`, status: 404 }] });
    expect(read.facts.llms.notChecked).toBeUndefined();
    const none = await auditAgentDocs(model, pageFetcher(createRuntimeContext().http), lineage, { maxRequests: 0 });
    expect(none.facts.llms).toMatchObject({ present: true, links: 0, notChecked: "budget" });
  });
});
