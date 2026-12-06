// The types-agree adapter (design PR 10 stage J2). PR 8 snapshots only a Lockstep ClientModel, and two sibling SDKs are
// two targets diffSurface does not pair, so a family of hand-written SDKs (the fixture: Node returns created_at, Python
// renames it to created) has no upstream to compare: 0 candidates and one upstream-absent row that says why (X11).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PROBES, type ProbeContext } from "../src/org/judged/probes.js";
import { adapter } from "../src/org/judged/sources/surface-diff.js";
import { DEFAULT_JUDGED_BUDGET } from "../src/org/judged/types.js";
import type { ApiFamily, OrgInventory } from "../src/org/types.js";
import type { ReadResult } from "../src/read/index.js";
import type { RuntimeContext } from "../src/runtime/index.js";

const family = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "org-judged", "sources", "surface-diff", "family.json"), "utf8")) as ApiFamily;
const probe = PROBES.find((row) => row.id === "types-agree")!;

function context(f: ApiFamily, reads: ReadonlyMap<string, ReadResult>): ProbeContext {
  return { runtime: {} as RuntimeContext, inventory: { apis: [f] } as OrgInventory, family: f, facts: { facts: [], notCompared: [] }, reads, options: { prove: false, budget: DEFAULT_JUDGED_BUDGET }, deadline: Date.now() + 60_000 };
}

describe("the types-agree adapter", () => {
  it("is upstream-absent for two read SDKs, naming them and the missing reader", async () => {
    // The adapter reads no model: what it would need (response types) is not in a read.
    const reads = new Map(family.surfaces.map((surface) => [surface.id, {} as ReadResult]));
    const out = await probe.run(context(family, reads));
    expect(out.candidates).toEqual([]);
    expect(out.notJudged).toEqual([{ family: "", probe: "types-agree", code: "upstream-absent", side: "reader", detail: expect.stringMatching(/^harbor\/harbor-node, harbor\/harbor-python were read for requests; no reader gives the response types/), evidence: [] }]);
  });

  it("says a comparison needs two SDKs when the family has one", async () => {
    const one: ApiFamily = { ...family, surfaces: family.surfaces.slice(0, 1) };
    const out = await adapter(context(one, new Map()), probe);
    expect(out.candidates).toEqual([]);
    expect(out.notJudged).toEqual([{ family: "", probe: "types-agree", code: "upstream-absent", side: "reader", detail: "the API has 1 SDK; comparing response types needs two", evidence: [] }]);
  });
});
