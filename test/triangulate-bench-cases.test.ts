// The blame label set of PR 9 (bench/data/labels/wire/blame/cases.json, G9-04 and G9-05) run through the real
// lineageOf and triangulate. The bench gate rows have no registered scorer yet (bench lint keeps src/triangulate out
// of bench), so this test is where the numbers are measured; it prints them and holds the floor reached at
// fix-review, so a rule change that loses cases goes red. Held-out cases are printed apart (design 7.2).
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readBlameCases, scoreBlame, type BlameRunner } from "../bench/truth/tools/blame.js";
import { triangulate } from "../src/triangulate/blame.js";
import type { ArtifactClaim, LineageFacts } from "../src/triangulate/claims.js";
import { lineageOf } from "../src/triangulate/lineage.js";

const run: BlameRunner = (claims, facts) => {
  const lineage = facts as LineageFacts;
  const withLineage: ArtifactClaim[] = claims.map((claim) => ({ ...claim, operation: claim.operation as ArtifactClaim["operation"], lineage: lineageOf(claim.artifact, lineage) }));
  const { disagreements } = triangulate(withLineage, { facts: lineage });
  if (!disagreements.length) return [];
  return disagreements[0]!.verdict.blamed;
};

describe("blame label set through lineageOf and triangulate", () => {
  const file = readBlameCases(join(import.meta.dirname, "../bench/data/labels"));
  it("scores the 40 cases", () => {
    expect(file?.cases.length).toBe(40);
    const score = scoreBlame(file!.cases, run);
    console.log(`blame accuracy ${score.correct}/${score.cases} (tune ${score.bySplit.tune.correct}/${score.bySplit.tune.cases}, held-out ${score.bySplit.heldout.correct}/${score.bySplit.heldout.cases}); controls blamed ${score.controlsBlamed}/${score.controls}; wrong: ${score.wrong.map((item) => (typeof item === "string" ? item : JSON.stringify(item))).join(", ")}`);
    expect(score.controlsBlamed).toBe(0);
    expect(score.correct).toBeGreaterThanOrEqual(FLOOR);
  });
});

/** The accuracy at fix-review (G9-04 asks 36). Raise it when a rule change gains cases; never lower it. */
const FLOOR = 35;
