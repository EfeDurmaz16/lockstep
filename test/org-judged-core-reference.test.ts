// Choosing the reference (design PR 10 section 4.2): the user's spec with its lines and markers, the docs and their
// deprecation notes, the consensus when there is neither, and no reference at all.
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import type { FetchedPage } from "../src/docs/adapters/types.js";
import { chooseReference, coverageOf, referenceKeyOf } from "../src/org/judged/reference.js";
import { docsDeprecations, loadDocsReference, type DocsReference } from "../src/org/judged/sources/docs.js";
import type { SurfaceRead } from "../src/org/judged/sources/reader.js";
import type { ReferenceModel, RefOperation } from "../src/read/reference.js";
import { DOCS, harborContext, harborFleet, judgedOptions, SPEC, testRuntime } from "./fixtures/org-judged/core/harbor.js";

let reads: Map<string, SurfaceRead>;
let docs: DocsReference;

beforeAll(async () => {
  reads = (await harborContext()).reads;
  docs = (await loadDocsReference(family, { options: judgedOptions(), runtime: testRuntime() }))!;
}, 60_000);

const family = harborFleet().inventory.apis[0]!;

describe("chooseReference", () => {
  it("takes the user's spec, with a line that holds each route, the markers and the deprecations of spec and docs", async () => {
    const choice = await chooseReference(family, { reads, options: judgedOptions(), runtime: testRuntime(), docs });
    const reference = choice.reference!;
    expect(reference).toMatchObject({ from: { kind: "user-spec", link: SPEC }, operations: 14, coverage: 1 });
    expect([...reference.deprecated].sort()).toEqual(["GET /v1/orders/{id}", "GET /v1/orders/{id}/receipt"]);
    expect(reference.markers?.get("GET /v1/metrics")).toMatchObject({ internal: true });
    const spec = readFileSync(SPEC, "utf8").split("\n");
    for (const [key, at] of reference.lines!) {
      expect(at.file).toBe(SPEC);
      expect(spec[at.line - 1]).toContain(`${key.slice(key.indexOf(" ") + 1)}:`);
    }
    expect(reference.lines!.size).toBe(14);
  });

  it("falls back to the judged SDKs' consensus when the docs are too thin, and says why", async () => {
    const choice = await chooseReference(family, { reads, options: judgedOptions({ spec: [] }), runtime: testRuntime(), docs });
    expect(choice.reference).toMatchObject({ from: { kind: "consensus" } });
    expect(choice.reference!.lines).toBeUndefined();
    expect(choice.reference!.deprecated.has("GET /v1/orders/{id}")).toBe(true);
    expect(choice.tried.map((row) => row.kind)).toEqual(["user-docs"]);
    expect(choice.tried[0]!.why).toMatch(/fewer than 20/);
  });

  it("has no reference with no spec, no docs and one judged SDK", async () => {
    const one = new Map([...reads].filter(([surface]) => surface === "local/node"));
    const choice = await chooseReference(family, { reads: one, options: judgedOptions({ spec: [], docs: undefined }), runtime: testRuntime() });
    expect(choice.reference).toBeUndefined();
    expect(choice.tried.map((row) => row.kind)).toEqual(["consensus"]);
  });

  it("lists a spec that cannot be read and goes on", async () => {
    const choice = await chooseReference(family, { reads, options: judgedOptions({ spec: [`${DOCS}/missing.yaml`] }), runtime: testRuntime() });
    expect(choice.tried[0]).toMatchObject({ kind: "user-spec" });
    expect(choice.reference?.from.kind).toBe("consensus");
  });
});

describe("docs deprecation", () => {
  it("reads the docs folder and marks the operation whose section says deprecated, at the line that says it", () => {
    expect(docs.reference.kind).toBe("docs-derived");
    expect([...docs.deprecated.entries()]).toEqual([["GET /v1/orders/{id}", { file: "orders.md", line: 13, text: expect.stringContaining("deprecated") }]]);
  });

  it("looks only inside the operation's own section, case ignored, for each removal phrase", async () => {
    const op = (key: string, line: number): RefOperation => ({ key: key as RefOperation["key"], method: key.split(" ")[0] as RefOperation["method"], path: key.split(" ")[1]!, deprecated: false, source: { file: "page.md", line } });
    const operations = [op("GET /a", 2), op("GET /b", 5), op("GET /c", 8), op("GET /d", 11), op("GET /e", 14)];
    const reference: ReferenceModel = { kind: "docs-derived", operations, docs: { operations: operations.length, pagesRead: 1, source: "page.md" } };
    const text = ["# A", "`GET /a`", "Still here.", "# B", "`GET /b`", "This route will be REMOVED soon.", "# C", "`GET /c`", "SUNSET on 2027-01-01.", "# D", "`GET /d`", "No longer supported.", "# E", "`GET /e`"].join("\n");
    const page = { ref: { url: "page.md" }, renditions: [{ rendition: "markdown", url: "page.md", contentType: "text/markdown", text, hash: "" }] } as unknown as FetchedPage;
    const found = await docsDeprecations([page], reference);
    expect([...found.keys()]).toEqual(["GET /b", "GET /c", "GET /d"]);
    expect(found.get("GET /b")).toEqual({ file: "page.md", line: 6, text: "This route will be REMOVED soon." });
  });
});

describe("keys and coverage", () => {
  it("maps another reference's key onto the chosen one, holes named differently", async () => {
    const choice = await chooseReference(family, { reads, options: judgedOptions(), runtime: testRuntime() });
    expect(referenceKeyOf(choice.reference!.model, "GET /v1/orders/{order_id}")).toBe("GET /v1/orders/{id}");
    expect(referenceKeyOf(choice.reference!.model, "PUT /v1/customers/{id}")).toBeUndefined();
    // python sends 8 distinct requests, all in the spec; node's PUT is not.
    expect(coverageOf(choice.reference!.model, [...reads.values()].map((read) => read.model))).toBe(1);
    expect(coverageOf(docs.reference, [...reads.values()].map((read) => read.model))).toBe(0.375);
  });
});
