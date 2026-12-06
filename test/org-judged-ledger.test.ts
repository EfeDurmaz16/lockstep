// The show rule (design PR 10 sections 3.6 and 4.6): a finding kind is shown only when its labeled precision clears
// the bar for the severity it asks, pooling labels from the asked evidence class and weaker ones only.
import { describe, expect, it } from "vitest";
import type { EvidenceClass, PrecisionTable } from "../src/findings/index.js";
import { openLedger } from "../src/org/judged/ledger.js";

type Cell = { kind: string; evidenceClass: EvidenceClass; defect: number; n: number };

function table(cells: Cell[]): PrecisionTable {
  return {
    schema: "lockstep.precision/v1",
    corpusHash: "test",
    date: "2026-12-01",
    cells: cells.map((cell) => ({ ...cell, trueNotDefect: 0, false: cell.n - cell.defect, lowerBound: 0 })),
  };
}

const missing = (defect: number, n: number, evidenceClass: EvidenceClass = "static-lexical"): Cell => ({ kind: "missing-in-sdk", evidenceClass, defect, n });

describe("ledger show rule", () => {
  it("shows 95 of 100 at high", () => {
    const ruling = openLedger(table([missing(95, 100)])).rule("endpoint-missing-in-sdk", "static-lexical", "high");
    expect(ruling).toMatchObject({ show: true, severity: "high" });
    expect(ruling.show && ruling.demotedFrom).toBeFalsy();
  });

  it("demotes 94 of 100 to medium", () => {
    const ruling = openLedger(table([missing(94, 100)])).rule("endpoint-missing-in-sdk", "static-lexical", "critical");
    expect(ruling).toMatchObject({ show: true, severity: "medium", demotedFrom: "high" });
  });

  it("shows 55 of 60 at medium, and never above what was asked", () => {
    const ledger = openLedger(table([missing(55, 60)]));
    expect(ledger.rule("endpoint-missing-in-sdk", "static-lexical", "high")).toMatchObject({ show: true, severity: "medium", demotedFrom: "high" });
    expect(ledger.rule("endpoint-missing-in-sdk", "static-lexical", "low")).toMatchObject({ show: true, severity: "low" });
  });

  it("hides 30 of 30 and 59 of 59: too few labels, with how many more", () => {
    expect(openLedger(table([missing(30, 30)])).rule("endpoint-missing-in-sdk", "static-lexical", "high")).toMatchObject({ show: false, why: "too-few-labels", need: expect.stringMatching(/^30 more labels/) });
    expect(openLedger(table([missing(59, 59)])).rule("endpoint-missing-in-sdk", "static-lexical", "medium")).toMatchObject({ show: false, why: "too-few-labels", need: expect.stringMatching(/^1 more labels/) });
  });

  it("hides a kind with enough labels below the bar", () => {
    expect(openLedger(table([missing(50, 60)])).rule("endpoint-missing-in-sdk", "static-lexical", "medium")).toMatchObject({ show: false, why: "below-bar" });
  });

  it("pools the asked class with weaker classes only", () => {
    const ledger = openLedger(table([missing(50, 50, "compiled"), missing(50, 50, "static-lexical")]));
    const strong = ledger.cellFor("endpoint-missing-in-sdk", "compiled");
    expect(strong).toMatchObject({ n: 100, defect: 100, pooled: ["compiled", "static-lexical"] });
    const weak = ledger.cellFor("endpoint-missing-in-sdk", "static-lexical");
    expect(weak).toMatchObject({ n: 50, defect: 50, pooled: ["static-lexical"] });
    expect(ledger.rule("endpoint-missing-in-sdk", "compiled", "high")).toMatchObject({ show: true, severity: "high" });
    expect(ledger.rule("endpoint-missing-in-sdk", "static-lexical", "high")).toMatchObject({ show: false, why: "too-few-labels" });
  });

  it("pools the producer kinds of one judged kind", () => {
    const ledger = openLedger(table([{ kind: "verb-drift", evidenceClass: "static-lexical", defect: 40, n: 40 }, { kind: "path-drift", evidenceClass: "static-lexical", defect: 40, n: 40 }]));
    expect(ledger.cellFor("verb-or-path-differs", "static-lexical")).toMatchObject({ n: 80, defect: 80 });
  });

  it("lets the asked class's own cell hide a kind its pool would show", () => {
    const ledger = openLedger(table([missing(200, 200, "registry-fact"), missing(10, 20, "static-lexical")]));
    expect(ledger.cellFor("endpoint-missing-in-sdk", "registry-fact").n).toBe(220);
    expect(ledger.rule("endpoint-missing-in-sdk", "registry-fact", "high")).toMatchObject({ show: true, severity: "high" });
    expect(ledger.rule("endpoint-missing-in-sdk", "static-lexical", "high")).toMatchObject({ show: false, why: "own-cell-contradicts" });
  });

  it("hides every finding kind with an empty table", () => {
    const ledger = openLedger(table([]));
    expect(ledger.rule("endpoint-missing-in-sdk", "executed-wire", "high")).toMatchObject({ show: false, why: "no-labels" });
    const summary = ledger.summary();
    expect(summary.reliable).toEqual([]);
    expect(summary.notYetReliable).toHaveLength(11);
    expect(summary.notYetReliable.every((row) => row.have === undefined)).toBe(true);
  });

  it("reports reliable kinds at their best class", () => {
    const summary = openLedger(table([missing(95, 100), missing(5, 5, "compiled")])).summary();
    expect(summary.reliable).toEqual([expect.objectContaining({ kind: "endpoint-missing-in-sdk", at: "high", best: expect.objectContaining({ evidenceClass: "executed-wire", n: 105 }) })]);
  });

  it("throws on a malformed table", () => {
    const unbalanced = table([missing(3, 4)]);
    unbalanced.cells[0]!.false = 0;
    expect(() => openLedger(unbalanced)).toThrow(/do not add up/);
    expect(() => openLedger(table([missing(5, 4)]))).toThrow(/whole number/);
    expect(() => openLedger(table([{ ...missing(1, 1), evidenceClass: "guessed" as EvidenceClass }]))).toThrow(/unknown evidence class/);
    expect(() => openLedger({ ...table([]), schema: "lockstep.precision/v0" as "lockstep.precision/v1" })).toThrow(/schema/);
    const fractional = table([missing(1, 2)]);
    fractional.cells[0]!.n = 2.5;
    expect(() => openLedger(fractional)).toThrow(/whole number/);
  });

  it("reads the shipped precision file", () => {
    const ruling = openLedger().rule("endpoint-missing-in-sdk", "static-lexical", "high");
    expect(ruling.show).toBe(false);
  });
});
