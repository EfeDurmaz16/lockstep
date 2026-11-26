import { describe, expect, it } from "vitest";
import { openContract } from "../src/contract/doc.js";
import { GATING_BLAMES, exitCodeOf } from "../src/verdict/verdict.js";
import { lines, standInRun } from "./support/standin-run.js";
import { PINS, pinned } from "./support/pinned-specs.js";

// The false-red detector for the stand-in path: on the pinned regrade specs, one required-mode
// call per operation is sent by the control to the stand-in (ids fed back through the value pool),
// judged as the control and as an SDK that returns what it received, and turned into a verdict.
// A sender that follows the document must raise no finding against an SDK or the API and must
// not fail the run. Set STANDIN_RUN_REPORT=1 to print the counts.

describe("a stand-in run on the regrade specs, sent by the control", () => {
  for (const pin of PINS) {
    it(`${pin.name}: nothing gates and nothing is blamed on the sender or the API`, async () => {
      const contract = openContract(await pinned(pin));
      const run = await standInRun(contract);
      const blamed = run.findings.filter((finding) => GATING_BLAMES.includes(finding.blame));
      if (process.env.STANDIN_RUN_REPORT) {
        const byCode = new Map<string, number>();
        for (const finding of run.findings) byCode.set(`${finding.blame} ${finding.code}`, (byCode.get(`${finding.blame} ${finding.code}`) ?? 0) + 1);
        const summary = run.verdict.coverage;
        console.log(`${pin.name}: operations ${summary.operations}, proven ${summary.proven}, partial ${summary.partial}, failed ${summary.failed}, not provable ${summary.notProvable}; calls ${run.calls.length}; inputs refused ${run.refusedInputs.length}; findings ${run.findings.length} ${JSON.stringify([...byCode].sort())}; quarantined ${run.verdict.quarantined.length}; stand-in ${JSON.stringify(run.target.stats())}`);
        for (const line of lines(blamed).slice(0, 15)) console.log(`  ${line}`);
      }
      expect(lines(blamed).slice(0, 10)).toEqual([]);
      expect(run.verdict.gating).toEqual([]);
      expect(exitCodeOf(run.verdict)).toBe(0);
      expect(run.verdict.coverage.proven).toBeGreaterThan(0);
    }, 120_000);
  }
});
