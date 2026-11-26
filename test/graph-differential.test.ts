// The graph against the frozen v1 parser (design-pr3 4.9), on every OpenAPI and Swagger document
// under test/fixtures and examples. Each spec is parsed by v1 and lowered into the graph; the graph's
// legacy view and v1's IR are compared in ref-normal form, auth, pagination, retry, streams and
// webhooks included. A difference that is not an intended delta fails. The count of each intended delta per
// spec is committed in test/fixtures/graph-deltas/<spec>.json, and a count that moves fails until that
// file changes in the same commit with the reason. LOCKSTEP_UPDATE_GRAPH_DELTAS=1 rewrites the files.
// The view the product builds (with the document, so the loss pass of src/graph/legacy-loss.ts runs) must
// also list v1's omitted and degraded rows exactly, with no allowlist: inspect and the README print them.
import { describe, expect, it } from "vitest";
import { compareSpec, fixtureSpecs, isQuiet, measuredDeltas, pathText, productListMismatches, readExpectedDeltas, writeExpectedDeltas } from "./support/graph-diff.js";
import { deltaCounts } from "./support/parse-v1/deltas.js";

const UPDATE = process.env.LOCKSTEP_UPDATE_GRAPH_DELTAS === "1";

describe("graph differential against v1", () => {
  const specs = fixtureSpecs();

  it("finds the fixture specs", () => {
    expect(specs.length).toBeGreaterThan(80);
  });

  for (const { id, file } of specs) {
    it(`${id}: every difference is an intended delta, counted`, () => {
      const comparison = compareSpec(file);
      const { counts, unexplained } = deltaCounts(comparison.entries, comparison.context);
      expect(unexplained.map((entry) => `${pathText(entry.path)}: ${JSON.stringify(entry.a)?.slice(0, 120)} -> ${JSON.stringify(entry.b)?.slice(0, 120)}`)).toEqual([]);
      expect(comparison.operations.graph).toBeGreaterThanOrEqual(comparison.operations.v1);
      const measured = measuredDeltas(file, comparison, counts);
      if (UPDATE) writeExpectedDeltas(id, measured);
      const expected = readExpectedDeltas(id);
      if (expected) expect(measured).toEqual(expected);
      else expect(isQuiet(measured), `${id} has deltas and no committed counts`).toBe(true);
    });

    it(`${id}: the product legacy view lists v1's omitted and degraded rows, in v1's order`, () => {
      expect(productListMismatches(compareSpec(file))).toEqual([]);
    });
  }
});
