// Criterion coverage after B2: every row PR 1 requires has a criterion, every machine criterion has a
// red fixture, and every row still without a criterion is listed in bench/criteria/pending-rows.json
// with its owner and a reason, so a gap is written down rather than silent. Reads the registry only;
// selftest (pnpm bench selftest) is what proves the fixtures go red.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { benchPath } from "../core/paths.js";
import { allCriteria, rowsWithoutCriterion } from "../core/registry.js";
import { allRows, findRow } from "../core/rubric.js";

interface Pending {
  schema: string;
  rows: Array<{ id: string; owner: number; mode: string; reason: string }>;
}

const pending = JSON.parse(readFileSync(benchPath("criteria/pending-rows.json"), "utf8")) as Pending;

describe("criterion coverage", () => {
  it("leaves no row required by PR 1 without a criterion", () => {
    expect(rowsWithoutCriterion({ requiredBy1: true }).map((row) => row.id)).toEqual([]);
  });

  it("gives every machine criterion a red fixture and every criterion a rubric row", () => {
    for (const criterion of allCriteria()) {
      expect(findRow(criterion.id), criterion.id).toBeDefined();
      if (criterion.mode === "machine") expect(criterion.redFixtures.length, criterion.id).toBeGreaterThan(0);
    }
  });

  it("lists every row without a criterion, with the row's owner and a reason, and nothing else", () => {
    expect(pending.schema).toBe("bench.pending-rows/v1");
    const missing = rowsWithoutCriterion().map((row) => row.id).sort();
    expect(pending.rows.map((row) => row.id).sort()).toEqual(missing);
    for (const row of pending.rows) {
      const rubric = findRow(row.id);
      expect(rubric?.owner, row.id).toBe(row.owner);
      expect(rubric?.requiredBy, row.id).toBe("owner");
      expect(row.reason.length, row.id).toBeGreaterThan(20);
    }
  });

  it("gives every rubric row an owner PR", () => {
    for (const row of allRows()) expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], row.id).toContain(row.owner);
  });
});
