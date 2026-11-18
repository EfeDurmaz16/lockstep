// Calibration rules on a synthetic run and a temp calibration file: a cell compares when its column's
// kit ran; the worst-of column takes the worst over the kits the report graded; bench unknown is
// counted apart; regrade "na" agrees with not-applicable; a verifier's "My call" replaces the
// worst-of value; a settlement settles only the cell it names.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { compareRun, type CalibrationCell } from "../calibrate/compare.js";
import { settlementFor } from "../calibrate/settle.js";
import type { RunResult } from "../core/runner.js";
import type { Verdict, VerdictStatus } from "../core/types.js";

const root = mkdtempSync(join(tmpdir(), "calibrate-test-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const cell = (row: string, subject: string, regrade: CalibrationCell["regrade"], kind: CalibrationCell["kind"] = "lockstep"): CalibrationCell => ({ row: `ts-sdk/${row}`, subject, kind, regrade, source: "test" });
mkdirSync(join(root, "bench", "data", "calibration", "2026-11-17"), { recursive: true });
writeFileSync(
  join(root, "bench", "data", "calibration", "2026-11-17", "ts-sdk.json"),
  JSON.stringify({
    schema: "bench.calibration/v1",
    area: "ts-sdk",
    report: "test",
    cells: [
      cell("A", "Harbor", "pass"),
      cell("A", "Resend", "partial"),
      cell("A", "New", "partial"),
      cell("A", "Old", "fail", "old"),
      cell("B", "Harbor", "na"),
      cell("C", "Harbor", "pass"),
      cell("D", "GitHub", "pass"),
      cell("E", "New", "fail"),
      cell("E", "My call", "partial", "verification"),
    ],
  }),
);
const verdict = (row: string, subject: string, status: VerdictStatus): Verdict => ({ criterion: `ts-sdk/${row}`, version: 1, subject, status, note: "", evidence: [], ms: 0 });
const run: Pick<RunResult, "verdicts" | "subjects"> = {
  subjects: [
    { id: "s-h", label: "kit harbor", kind: "kit", real: false, specId: "harbor" },
    { id: "s-r", label: "kit resend", kind: "kit", real: true, specId: "resend" },
  ],
  verdicts: [
    verdict("A", "s-h", "pass"),
    verdict("A", "s-r", "partial"),
    verdict("B", "s-h", "not-applicable"),
    verdict("C", "s-h", "unknown"),
    verdict("E", "s-h", "partial"),
    verdict("E", "s-r", "pass"),
  ],
};

describe("calibration", () => {
  it("compares per kit and over the worst-of column, and counts unknown and absent kits apart", () => {
    const [result] = compareRun(run, ["ts-sdk"], undefined, root);
    // A on Harbor, A on Resend and B na compare; the worst-of cells (A and E "New") name GitHub too,
    // which did not run, so they are the subset column, not counted.
    expect(result!.compared).toBe(3);
    expect(result!.agree).toBe(3);
    expect(result!.subset).toMatchObject({ compared: 2, agree: 2 });
    expect(result!.benchUnknown).toBe(1); // C
    expect(result!.notCompared).toBe(1); // D: GitHub did not run
    expect(result!.cells).toBe(9);
  });

  // F1: a kit whose generate failed fails every criterion unrun; the regrade judged a kit an older
  // build produced. Such a kit is left out, as if it had not run.
  it("leaves a kit whose generate failed out of the comparison", () => {
    const failed = (row: string): Verdict => ({ ...verdict(row, "s-r", "fail"), note: "the build shipped no kit for this spec: generate failed for resend (exit 1)" });
    const [result] = compareRun({ subjects: run.subjects, verdicts: [verdict("A", "s-h", "pass"), verdict("B", "s-h", "not-applicable"), failed("A"), failed("E")] }, ["ts-sdk"], undefined, root);
    // A on Resend is not compared (resend did not run as a kit); A on Harbor and B on Harbor are.
    expect(result!.compared).toBe(2);
    expect(result!.agree).toBe(2);
  });

  it("uses the verifier's call for the worst-of value, and a settlement settles only its own cell", () => {
    const github = { id: "s-g", label: "kit github", kind: "kit" as const, real: true, specId: "github" };
    const strict = compareRun({ subjects: [...run.subjects, github], verdicts: [...run.verdicts.map((entry) => (entry.criterion === "ts-sdk/E" && entry.subject === "s-r" ? { ...entry, status: "fail" as const } : entry)), verdict("E", "s-g", "pass")] }, ["ts-sdk"], undefined, root)[0]!;
    expect(strict.disagreements.map((entry) => [entry.row, entry.subject, entry.regrade, entry.bench])).toEqual([["ts-sdk/E", "New", "partial", "fail"]]);
    const settle = settlementFor({ schema: "bench.settlements/v1", calibration: [{ row: "ts-sdk/E", subject: "New", ruling: "criterion-stricter", why: "test" }], exemplars: [] });
    expect(settle(strict.disagreements[0]!)).toMatch(/^criterion-stricter/);
    expect(settle({ ...strict.disagreements[0]!, subject: "Harbor" })).toBeUndefined();
  });
});
