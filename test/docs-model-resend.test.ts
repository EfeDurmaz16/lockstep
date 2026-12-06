import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { blockId, modelFromExtractions, type ExtractedPage } from "../src/docs/model.js";
import type { DocBlock, DocsModel, ExampleGroup, SiteManifest } from "../src/docs/types.js";
import { loadSpecView } from "../src/read/spec-view.js";

// The eight findings of exemplar-docs-gold.md 4.1 that were opened by hand on resend.com, as trimmed page
// extractions (test/fixtures/docs/model/resend/*.json, each with a header naming its source). D1 does not
// judge; these tests hold what the model must say so that the judges cannot repeat the three false ones:
// the two localhost curls are app code, and the "When retrieving Automations" sample is not bound to POST.

const DIR = join(import.meta.dirname, "fixtures", "docs", "model", "resend");

function site(): SiteManifest {
  return {
    schema: "lockstep.site/v1",
    origin: "https://resend.com",
    scope: "/docs",
    platform: "mintlify",
    fingerprint: [],
    robots: { fetched: false, disallowed: 0 },
    llms: { nested: [] },
    sitemaps: [],
    specs: [],
    pages: [],
    budget: { maxPages: 2000, maxBytes: 400 * 1024 * 1024, wallMs: 1_200_000, perHostConcurrency: 4, minIntervalMs: 0 },
    skipped: [],
    complete: true,
  };
}

function page(name: string): ExtractedPage & { header: Record<string, string> } {
  return JSON.parse(readFileSync(join(DIR, `${name}.json`), "utf8")) as ExtractedPage & { header: Record<string, string> };
}

const NAMES = readdirSync(DIR).filter((file) => file.endsWith(".json")).map((file) => file.replace(/\.json$/, "")).sort();

let model: DocsModel;
const scratch = mkdtempSync(join(tmpdir(), "lockstep-docs-model-resend-"));

beforeAll(async () => {
  model = await modelFromExtractions(
    NAMES.map((name) => page(name)),
    { site: site(), spec: loadSpecView([join(DIR, "openapi.yaml")]), sdks: [{ name: "resend", language: "ts" }, { name: "resend", language: "python" }], cliBins: ["resend"], scratch },
  );
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const on = (fragment: string) => (block: DocBlock) => block.anchor.page.endsWith(fragment);
const blockAt = (fragment: string, line: number) => {
  const found = model.blocks.find((block) => on(fragment)(block) && block.anchor.line === line);
  if (!found) throw new Error(`no block at ${fragment}:${line}`);
  return found;
};
const groupOf = (block: DocBlock): ExampleGroup => {
  const found = model.groups.find((group) => group.requests.includes(block) || group.responses.includes(block));
  if (!found) throw new Error(`block ${block.legacyId} is in no group`);
  return found;
};

describe("the eight hand-checked Resend findings", () => {
  it("every fixture names its source and the finding it carries", () => {
    expect(NAMES).toHaveLength(8);
    for (const name of NAMES) expect(page(name).header).toMatchObject({ source: expect.stringMatching(/^https:\/\/resend\.com\/docs\//), finding: expect.any(String), verdict: expect.any(String) });
  });

  it("send-with-encore-go.md:333 and chat-sdk-proactive-outreach.md:47 (false): localhost curls are app code", () => {
    for (const [fragment, line] of [["send-with-encore-go", 333], ["chat-sdk-proactive-outreach", 47]] as const) {
      const block = blockAt(fragment, line);
      expect(block).toMatchObject({ syntax: "curl", hostClass: "localhost", kind: "app-code" });
      expect(block.lowered[0]).toMatchObject({ kind: "wire", method: "POST" });
      expect(groupOf(block).operation).toBeUndefined();
    }
    // "encore run" is a command with no call; the chat SDK handler is code with no call to the API.
    expect(blockAt("send-with-encore-go", 327).kind).toBe("other");
    expect(blockAt("chat-sdk-proactive-outreach", 23).kind).toBe("app-code");
  });

  it("dashboard/automations/connections.md:291 (false, binding): the retrieving sample is not bound to POST /automations", () => {
    const request = blockAt("automations/connections", 256);
    expect(groupOf(request)).toMatchObject({ operation: "POST /automations", canGate: true });
    const sample = blockAt("automations/connections", 288);
    expect(sample).toMatchObject({ kind: "response-sample", lowered: [{ kind: "response", partial: false }] });
    const group = groupOf(sample);
    expect(group.operation).not.toBe("POST /automations");
    expect(group.operation).toBeUndefined();
    expect(group.canGate).toBe(false);
    expect(group.binding.map((item) => item.by)).not.toContain("adjacency");
  });

  it("dashboard/domains/tracking.md:337 (ambiguous): partial sample, two verbs in the prose, so no binding that can gate", () => {
    const sample = blockAt("domains/tracking", 337);
    expect(sample).toMatchObject({ kind: "response-sample", title: "API Response Example", lowered: [{ kind: "response", partial: true }] });
    const group = groupOf(sample);
    expect(group.operation).toBeUndefined();
    expect(group.canGate).toBe(false);
    expect(groupOf(blockAt("domains/tracking", 314))).toMatchObject({ operation: "PATCH /domains/{domain_id}", canGate: true });
  });

  it("emails/retrieve-email.md:124 (true disagreement): the response is bound through its own group to GET /emails/{email_id}", () => {
    const sample = blockAt("emails/retrieve-email", 110);
    const group = groupOf(sample);
    expect(group).toMatchObject({ operation: "GET /emails/{email_id}", canGate: true });
    expect(group.binding.map((item) => item.by)).toEqual(expect.arrayContaining(["url", "tab-group"]));
    expect(group.responses).toEqual([sample]);
    const cli = blockAt("emails/retrieve-email", 106);
    expect(cli).toMatchObject({ kind: "api", lowered: [{ kind: "cli", bin: "resend", command: ["emails", "get"] }] });
  });

  it("oauth/token.md:90 (true disagreement): an API call the spec lacks stays api, with no operation", () => {
    const block = blockAt("oauth/token", 90);
    expect(block).toMatchObject({ kind: "api", hostClass: "api", lowered: [{ kind: "wire", method: "POST", path: "/oauth/token", body: { encoding: "form" } }] });
    expect(groupOf(block).operation).toBeUndefined();
    expect(block.holes.map((hole) => [hole.raw, hole.kind])).toEqual([["AUTHORIZATION_CODE", "value"], ["CODE_VERIFIER_VALUE", "value"]]);
    const secret = blockAt("oauth/token", 96);
    expect(secret.holes.map((hole) => [hole.raw, hole.kind])).toContainEqual(["CLIENT_SECRET", "credential"]);
  });

  it("segments/get-segment-metrics.md:77 (true): the TypeScript call is lowered to the chain segments.metrics", () => {
    const ts = blockAt("get-segment-metrics", 73);
    expect(ts).toMatchObject({ kind: "api", hostClass: "api", language: "ts", lowered: [{ kind: "sdk", package: "resend", chain: ["segments", "metrics"] }] });
    expect(ts.holes.map((hole) => [hole.raw, hole.kind])).toContainEqual(["re_xxxxxxxxx", "credential"]);
  });

  it("api-reference/pagination.md:170 (true): the Python call is lowered with its keyword argument", () => {
    const py = blockAt("api-reference/pagination", 165);
    const calls = py.lowered.filter((call) => call.kind === "sdk");
    expect(calls).toMatchObject([
      { chain: ["Contacts", "list"], named: { limit: { t: "lit", v: 50 } } },
      { chain: ["Contacts", "list"], named: { limit: { t: "lit", v: 50 }, after: { t: "hole" } } },
    ]);
    expect(py.kind).toBe("api");
  });
});

describe("the model around them", () => {
  it("block ids are stable, keyed by page, heading, tab and ordinal, and legacy ids keep the line", () => {
    const sample = blockAt("domains/tracking", 337);
    expect(sample.id).toBe(blockId(sample.anchor.page, sample.anchor.headingPath, sample.anchor.tab, sample.anchor.ordinal));
    expect(sample.id).toMatch(/^db_[0-9a-f]{16}$/);
    expect(sample.legacyId).toBe("https://resend.com/docs/dashboard/domains/tracking:337");
    expect(new Set(model.blocks.map((block) => block.id)).size).toBe(model.blocks.length);
  });

  it("counts pages, blocks, API blocks, lowered blocks and the stats rows", () => {
    expect(model.stats).toMatchObject({ pages: 8, blocks: model.blocks.length });
    expect(model.stats.apiRelevant).toBe(model.blocks.filter((block) => block.kind === "api").length);
    expect(model.extraction).toHaveLength(8);
    expect(model.apiHosts).toEqual(["api.resend.com"]);
    expect(model.blocks.every((block) => block.lowered.length > 0)).toBe(true);
  });

  it("infers the API host from the pages when no spec and no host is given", async () => {
    const bare = await modelFromExtractions(NAMES.map((name) => page(name)), { site: site(), sdks: [], cliBins: [], scratch });
    expect(bare.apiHosts).toEqual(["api.resend.com"]);
    expect(blockAt("send-with-encore-go", 333).kind).toBe("app-code");
  });
});
