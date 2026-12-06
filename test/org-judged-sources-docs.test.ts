// The docs adapter (design PR 10 stage J2): PR 9's static judges over the docs read once per family, one
// docs-sample-wrong candidate per issue, and the operations the docs say are deprecated. The fixture is a local docs
// folder and a synthetic Harbor spec: nothing is fetched and no sample runs.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { PROBES, type ProbeContext } from "../src/org/judged/probes.js";
import { adapter, loadDocsReference, type DocsReference } from "../src/org/judged/sources/docs.js";
import { DEFAULT_JUDGED_BUDGET, type JudgedOptions } from "../src/org/judged/types.js";
import type { ApiFamily, OrgInventory } from "../src/org/types.js";
import { createRuntimeContext } from "../src/runtime/index.js";

const fixture = join(import.meta.dirname, "fixtures", "org-judged", "sources", "docs");
const site = join(fixture, "site");
const spec = join(fixture, "harbor.yaml");
const work = mkdtempSync(join(tmpdir(), "org-judged-docs-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const runtime = createRuntimeContext({ cwd: work, processEnv: {}, cacheDir: join(work, "cache") });
const family: ApiFamily = { id: "", name: "harbor", specs: [], surfaces: [] };
const probe = PROBES.find((row) => row.id === "docs-samples-hold")!;
const options = (extra: Partial<JudgedOptions> = {}): JudgedOptions => ({ prove: false, budget: DEFAULT_JUDGED_BUDGET, ...extra });

function context(docs: DocsReference | undefined): ProbeContext {
  return {
    runtime,
    inventory: { apis: [family] } as OrgInventory,
    family,
    facts: { facts: [], notCompared: [] },
    reads: new Map(),
    ...(docs ? { docs } : {}),
    options: options({ docs: site, spec: [spec] }),
    deadline: Date.now() + 60_000,
  };
}

describe("loadDocsReference", () => {
  it("reads the folder once: model, docs-derived reference, pages kept, and the operations the docs say are deprecated", async () => {
    const docs = (await loadDocsReference(family, { options: options({ docs: site, spec: [spec] }), runtime }))!;
    expect(docs).toMatchObject({ source: site, pages: 1 });
    expect(docs.model.blocks.length).toBeGreaterThanOrEqual(3);
    expect(docs.reference.kind).toBe("docs-derived");
    expect(docs.read?.pages).toHaveLength(1);
    expect(docs.read?.spec?.paths).toEqual([spec]);
    // Under a heading that says so, and on a line that says so; never the replacement it names or a "not deprecated" line.
    expect([...docs.deprecated.keys()].sort()).toEqual(["DELETE /v1/orders/{id}", "GET /v1/legacy/orders"]);
    expect(docs.deprecated.get("DELETE /v1/orders/{id}")).toMatchObject({ file: "orders.md", text: expect.stringMatching(/^Deprecated: DELETE/) });
  });

  it("is undefined without docs, throws for typed docs it cannot open, and gives up quietly on docs the inventory found", async () => {
    expect(await loadDocsReference(family, { options: options(), runtime })).toBeUndefined();
    const missing = join(work, "no-such-docs");
    await expect(loadDocsReference(family, { options: options({ docs: missing }), runtime })).rejects.toThrow(/--docs/);
    expect(await loadDocsReference({ ...family, docsUrl: missing }, { options: options(), runtime })).toBeUndefined();
  });
});

describe("the docs-samples-hold adapter", () => {
  it("turns PR 9's issue into one static docs candidate, and drops the block whose fence says it fails", async () => {
    const docs = (await loadDocsReference(family, { options: options({ docs: site, spec: [spec] }), runtime }))!;
    const out = await adapter(context(docs), probe);
    expect(out.notJudged).toEqual([]);
    expect(out.candidates).toHaveLength(1);
    const [candidate] = out.candidates;
    expect(candidate).toMatchObject({
      family: "",
      surface: "docs",
      operationKey: "POST /v1/orders",
      detail: { kind: "docs", page: "orders.md", anchor: "Orders > Create an order", language: "bash", executed: false },
      finding: { tool: "docs-check", subject: "docs", kind: "invalid-enum", operationKey: "POST /v1/orders" },
    });
    // Static evidence: PR 9 holds it at medium (X10).
    expect(["medium", "low", "info"]).toContain(candidate!.finding.severity);
    expect(JSON.stringify(out.candidates)).not.toContain("lost");
  });

  it("says nothing was judged, rather than that the samples hold, with no spec and no SDK", async () => {
    const docs = (await loadDocsReference(family, { options: options({ docs: site }), runtime }))!;
    const out = await adapter({ ...context(docs), options: options({ docs: site }) }, probe);
    expect(out.candidates).toEqual([]);
    expect(out.notJudged).toEqual([{ family: "", probe: "docs-samples-hold", code: "no-reference", side: "input", detail: expect.stringMatching(/^none of the \d+ docs samples could be judged: no spec file/), evidence: [] }]);
  });

  it("is upstream-absent with 0 candidates when the family has no docs", async () => {
    const out = await adapter(context(undefined), probe);
    expect(out.candidates).toEqual([]);
    expect(out.notJudged).toEqual([{ family: "", probe: "docs-samples-hold", code: "upstream-absent", side: "reader", detail: expect.stringContaining("no docs"), evidence: [] }]);
  });
});
