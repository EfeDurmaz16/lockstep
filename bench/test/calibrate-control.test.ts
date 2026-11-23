// The exemplar control (founder decision, 2026-11-23): an exemplar does not have to score A. The
// control passes when every row below pass has a current ruling and the rows ruled "instrument-gap"
// are at most 10 percent of the exemplar's applicable rows. One test per way it must fail or pass.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { controlLine, exemplarControl, INSTRUMENT_GAP_CEILING, referenceEntries, writeReference, type ReferenceRun } from "../calibrate/control.js";
import { controlPasses, formatExemplars, withRuling, type ExemplarRun } from "../calibrate/exemplars.js";
import type { ExemplarSettlement, SettlementsFile } from "../calibrate/settle.js";
import { referenceForArea, type ReferenceFile } from "../core/reference.js";
import type { CriterionId, Verdict, VerdictStatus } from "../core/types.js";

const row = (index: number): CriterionId => `ts-sdk/R${String(index).padStart(3, "0")}` as CriterionId;
const note = (index: number): string => `row ${index} does not hold: no retry on a dropped connection`;

/**
 * An exemplar run over `rows` rubric rows, built the way runExemplars builds one: verdicts get their
 * ruling from a settlements file through withRuling. `below` rows fail; the first `gaps` of them are
 * ruled instrument-gap and the rest exemplar-fails; `edit` then changes the settlements.
 */
function runOf(options: { rows: number; below: number; gaps: number; na?: number; edit?: (entries: ExemplarSettlement[]) => ExemplarSettlement[] }): ExemplarRun {
  const na = options.na ?? 0;
  const status = (index: number): VerdictStatus => (index < options.below ? "fail" : index < options.below + na ? "not-applicable" : "pass");
  const written: ExemplarSettlement[] = Array.from({ length: options.below }, (_, index) => ({
    row: row(index),
    exemplar: "some-sdk",
    status: "fail" as const,
    ruling: index < options.gaps ? ("instrument-gap" as const) : ("exemplar-fails" as const),
    why: index < options.gaps ? "bench cannot drive this call on the SDK" : "src/client.ts line 40 retries only on a status",
    note: note(index),
  }));
  const settlements: SettlementsFile = { schema: "bench.settlements/v1", calibration: [], exemplars: options.edit ? options.edit(written) : written };
  const verdicts = Array.from({ length: options.rows }, (_, index) => {
    const verdict: Verdict = { criterion: row(index), version: 1, subject: "exemplar:some-sdk", status: status(index), note: status(index) === "fail" ? note(index) : "holds", evidence: [], ms: 1 };
    return withRuling(verdict, "some-sdk", settlements);
  });
  const perRow = Object.fromEntries(verdicts.map((verdict) => [verdict.criterion, verdict.status]));
  const pass = options.rows - options.below - na;
  const applicable = options.rows - na;
  const score = { area: "ts-sdk" as const, rows: options.rows, applicable, pass, partial: 0, fail: options.below, unknown: 0, notApplicable: na, missingCriteria: [], notRun: [], score: pass / applicable, buyerFirst: { pass: 0, applicable: 0, required: 0 }, grade: "C" as const, perRow, subjects: ["exemplar:some-sdk"], warnings: [] };
  const run = { exemplar: "some-sdk", area: "ts-sdk" as const, loaded: true, note: `${options.rows} criteria of ts-sdk run`, verdicts, score };
  return { ...run, control: exemplarControl(run), ms: 1 };
}

describe("exemplar control", () => {
  it("the instrument-gap ceiling is 10 percent of the applicable rows", () => {
    expect(INSTRUMENT_GAP_CEILING).toBe(0.1);
  });

  it("passes a fully ruled exemplar with 10 percent instrument gaps, whatever its score", () => {
    const run = runOf({ rows: 100, below: 40, gaps: 10 });
    expect(run.score?.score).toBeCloseTo(0.6);
    expect(run.control).toMatchObject({ ok: true, applicable: 100, belowPass: 40, ruled: 40, instrumentGapLimit: 10, reasons: [] });
    expect(run.control.instrumentGaps).toHaveLength(10);
    expect(controlPasses([run])).toBe(true);
  });

  it("fails an exemplar with 11 percent instrument gaps, though every row is ruled", () => {
    const run = runOf({ rows: 100, below: 40, gaps: 11 });
    expect(run.control.ok).toBe(false);
    expect(run.control.ruled).toBe(40);
    expect(run.control.instrumentGaps).toHaveLength(11);
    expect(run.control.reasons).toEqual(["11 instrument-gap rows are 11.0% of 100 applicable rows, over the 10% ceiling (at most 10)"]);
    expect(controlPasses([run])).toBe(false);
  });

  it("fails an exemplar with one open ruling", () => {
    const run = runOf({ rows: 100, below: 40, gaps: 10, edit: (entries) => entries.map((entry) => (entry.row === row(20) ? { ...entry, ruling: "open" as const, why: "not reviewed" } : entry)) });
    expect(run.control.ok).toBe(false);
    expect(run.control.open).toEqual([row(20)]);
    expect(run.control.reasons).toEqual(["1 rulings are open"]);
  });

  it("fails an exemplar with a stale ruling (the note changed since it was written)", () => {
    const run = runOf({ rows: 100, below: 40, gaps: 10, edit: (entries) => entries.map((entry) => (entry.row === row(21) ? { ...entry, note: "the call timed out" } : entry)) });
    expect(run.control.stale).toEqual([row(21)]);
    expect(run.control.ok).toBe(false);
  });

  it("fails an exemplar with a below-pass row that has no ruling", () => {
    const run = runOf({ rows: 100, below: 40, gaps: 10, edit: (entries) => entries.filter((entry) => entry.row !== row(22)) });
    expect(run.control.unruled).toEqual([row(22)]);
    expect(run.control.ok).toBe(false);
  });

  it("counts a rubric row that was never run on the exemplar as unruled", () => {
    const run = runOf({ rows: 100, below: 40, gaps: 10 });
    const missing = { ...run, score: { ...run.score!, perRow: { ...run.score!.perRow, "ts-sdk/NEW": "unknown" as const } } };
    expect(exemplarControl(missing).unruled).toEqual(["ts-sdk/NEW"]);
    expect(exemplarControl(missing).ok).toBe(false);
  });

  it("measures the share on applicable rows: not-applicable rows are out of the denominator", () => {
    // 100 rows, 9 not applicable: 91 applicable rows allow floor(9.1) = 9 instrument gaps.
    expect(runOf({ rows: 100, below: 40, gaps: 9, na: 9 }).control).toMatchObject({ ok: true, applicable: 91, instrumentGapLimit: 9 });
    expect(runOf({ rows: 100, below: 40, gaps: 10, na: 9 }).control.ok).toBe(false);
  });

  it("counts an unknown row as an instrument gap whatever its ruling says", () => {
    // 10 applicable rows allow 1 gap; 2 unknown rows ruled exemplar-fails are still 2 gaps.
    const perRow: Record<string, VerdictStatus> = Object.fromEntries(Array.from({ length: 10 }, (_, index) => [row(index), index < 2 ? "unknown" : "pass"]));
    const verdicts = [0, 1].map((index) => ({ criterion: row(index), status: "unknown" as const, settled: "exemplar-fails: src/x.ts:1", ruling: "exemplar-fails" as const }));
    const control = exemplarControl({ exemplar: "some-sdk", area: "ts-sdk", loaded: true, note: "", verdicts, score: { applicable: 10, perRow } });
    expect(control.instrumentGaps).toEqual([row(0), row(1)]);
    expect(control.ok).toBe(false);
  });

  it("treats criterion-fixed and row-dropped on a row still below pass as stale", () => {
    for (const ruling of ["criterion-fixed", "row-dropped"] as const) {
      const run = runOf({ rows: 100, below: 40, gaps: 10, edit: (entries) => entries.map((entry) => (entry.row === row(30) ? { ...entry, ruling } : entry)) });
      expect(run.control.stale).toEqual([row(30)]);
      expect(run.control.ok).toBe(false);
    }
  });

  it("fails an exemplar that could not be run", () => {
    const run = { exemplar: "some-sdk", area: "ts-sdk" as const, loaded: false, note: "no bindings", verdicts: [] };
    const control = exemplarControl(run);
    expect(control.ok).toBe(false);
    expect(controlLine(control)).toBe("control FAIL: not run: no bindings");
    expect(controlPasses([{ ...run, control, ms: 1 }])).toBe(false);
    expect(controlPasses([])).toBe(false);
  });

  it("prints the control result and the reference score for each exemplar", () => {
    const text = formatExemplars([runOf({ rows: 100, below: 40, gaps: 11 })]);
    expect(text).toContain("some-sdk (ts-sdk): 60 pass, 0 partial, 40 fail, 0 unknown, 0 n/a of 100 run; reference score 60.0% (grade C)");
    expect(text).toContain("control FAIL: 100 applicable rows, 40 below pass (40 ruled, 0 open, 0 stale, 0 unruled), 11 instrument gaps (11.0%, at most 10)");
    expect(text).toContain("exemplar control: FAIL on 1 of 1 runs (some-sdk/ts-sdk)");
  });
});

describe("the reference line", () => {
  const measured = { commit: "8759f219", dirty: false, at: "2026-11-23T00:00:00.000Z", tier: "merge", criteria: "c1", rubrics: "r1" };
  const entry = (exemplar: string, score: number, control: "pass" | "fail") => ({ exemplar, version: "1.2.3", area: "ts-sdk" as const, score, grade: "C" as const, rows: 51, applicable: 51, pass: 0, partial: 0, fail: 0, unknown: 0, belowPass: 20, unruled: 0, stale: 0, open: control === "pass" ? 0 : 2, instrumentGaps: 3, instrumentGapShare: 0.0588, control, reasons: [], measured });
  const file: ReferenceFile = { schema: "bench.exemplar-reference/v1", instrumentGapCeiling: 0.1, exemplars: [entry("stripe-node", 0.457, "pass"), entry("openai-node", 0.667, "pass")] };

  it("is the best-scoring exemplar of the area, with the others behind it", () => {
    const reference = referenceForArea("ts-sdk", file, { criteria: "c1", rubrics: "r1" });
    expect(reference?.best.exemplar).toBe("openai-node");
    expect(reference?.line).toBe("best public SDK scores 66.7% on this rubric (openai-node 1.2.3, grade C); the control passes on it; also stripe-node 45.7%");
    expect(reference?.current).toBe(true);
  });

  it("says so when the control does not pass on the exemplar, and when the criteria changed since", () => {
    const failing: ReferenceFile = { ...file, exemplars: [entry("openai-node", 0.667, "fail")] };
    const reference = referenceForArea("ts-sdk", failing, { criteria: "c2", rubrics: "r1" });
    expect(reference?.line).toContain("the control does not pass on it yet (2 open, 3 instrument gaps of 51 applicable rows), so read the score as provisional");
    expect(reference?.line).toContain("measured before the last change of the criteria, rubrics, rulings or exemplar pins");
    expect(reference?.current).toBe(false);
  });

  it("is not current when the rulings or the exemplar pins changed since it was measured", () => {
    const pinned: ReferenceFile = { ...file, exemplars: file.exemplars.map((item) => ({ ...item, measured: { ...measured, settlements: "s1", exemplarsLock: "l1" } })) };
    expect(referenceForArea("ts-sdk", pinned, { criteria: "c1", rubrics: "r1", settlements: "s1", exemplarsLock: "l1" })?.current).toBe(true);
    const ruled = referenceForArea("ts-sdk", pinned, { criteria: "c1", rubrics: "r1", settlements: "s2", exemplarsLock: "l1" });
    expect(ruled?.current).toBe(false);
    expect(ruled?.line).toContain("the control passed on it when measured, so read the score as provisional");
    expect(referenceForArea("ts-sdk", pinned, { criteria: "c1", rubrics: "r1", settlements: "s1", exemplarsLock: "l2" })?.current).toBe(false);
  });

  it("an exemplar that did not load keeps its score but not its control pass", () => {
    const root = mkdtempSync(join(tmpdir(), "bench-reference-"));
    try {
      mkdirSync(join(root, "bench", "data", "exemplars"), { recursive: true });
      writeFileSync(join(root, "bench", "data", "exemplars", "reference.json"), JSON.stringify({ ...file, exemplars: [entry("gh", 0.4388, "pass")].map((item) => ({ ...item, area: "cli" as const })) }));
      const written = writeReference([{ exemplar: "gh", area: "cli", loaded: false, note: "host crashed", verdicts: [] }], { ...measured, commit: "later" }, root);
      expect(written.exemplars).toHaveLength(1);
      expect(written.exemplars[0]).toMatchObject({ exemplar: "gh", score: 0.4388, control: "fail", reasons: ["not run: host crashed"] });
      expect(written.exemplars[0]!.measured.commit).toBe("8759f219");
      expect(referenceForArea("cli", written)?.line).toContain("the control does not pass on it yet");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("an area with no exemplar has no reference line", () => {
    expect(referenceForArea("check-engine", file)).toBeUndefined();
    expect(referenceForArea("ts-sdk", undefined)).toBeUndefined();
  });

  it("a control run becomes one reference entry per loaded exemplar and area", () => {
    const run = runOf({ rows: 100, below: 40, gaps: 10 });
    // The version comes from exemplars.lock.json, so the entry is built for a pinned exemplar.
    const entries = referenceEntries([{ ...run, exemplar: "openai-node" } as ReferenceRun, { exemplar: "stripe-python", area: "py-sdk", loaded: false, note: "no bindings", verdicts: [] }], measured);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ exemplar: "openai-node", area: "ts-sdk", score: 0.6, applicable: 100, belowPass: 40, instrumentGaps: 10, instrumentGapShare: 0.1, control: "pass", open: 0, stale: 0, unruled: 0 });
    expect(entries[0]!.version).toMatch(/^\d+\.\d+\.\d+/);
  });
});
