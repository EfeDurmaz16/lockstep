// precisionOf: the reader's lookup of a finding's measured precision in src/data/precision.json.
// The cell checked by hand is missing-in-sdk at static-lexical, read from the table file this test
// loads (2026-11-25, corpus e73f1ca4): n 109, defect 19, true-not-defect 20, false 70, lower bound
// 0.1145, the Wilson lower bound of 19 in 109. It is the fleet's old-reader cell (wire/fleet/findings);
// a reader missing-in-sdk is absence-proof, so it must never land in that cell. The reader's own
// absence-proof cell needs labels that judge reader absences: the wire/reader/claims-checked sample
// gives drift and sdk-only cells only (measured with its dataset row on a scratch copy, 2026-11-25:
// 54 judged rows, none missing-in-sdk). Its assertion below is skipped until such a cell exists.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadPrecision, type PrecisionCell, type PrecisionTable } from "../src/findings/precision.js";
import { wilsonLower } from "../src/stats/index.js";
import { precisionIn, precisionOf } from "../src/read/calibrate.js";
import { claimsFor, type RequestClaim } from "../src/read/claims/claim.js";
import { claimToFinding } from "../src/read/claims/findings.js";
import { readSdk } from "../src/read/index.js";
import { referenceFromSpec } from "../src/read/reference.js";
import { loadSpecView } from "../src/read/spec-view.js";

const TABLE_FILE = resolve("src/data/precision.json");
const DIR = resolve("test/fixtures/read/claims");
const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;

/** The table as the file holds it, read without the kernel loader. */
const onDisk = (): PrecisionTable => JSON.parse(readFileSync(TABLE_FILE, "utf8")) as PrecisionTable;
const byHand = (kind: string, evidenceClass: string): PrecisionCell | undefined => onDisk().cells.find((cell) => cell.kind === kind && cell.evidenceClass === evidenceClass);

/** A real reader finding: resend-go never sends GET /audiences, a proven absence against its spec. */
async function readerMissing() {
  const reference = referenceFromSpec(loadSpecView([resolve(DIR, "resend-go.yaml")]));
  const read = await readSdk(resolve(DIR, "resend-go"));
  const absent = claimsFor(read, reference).claims.find((claim): claim is Extract<RequestClaim, { kind: "absent" }> => claim.kind === "absent" && claim.operationKey === "GET /audiences")!;
  return claimToFinding(absent, { tool: "routes", subject: "sdk:resendlike", reference, model: read.model });
}

describe("precisionOf", () => {
  it("returns the hand-checked cell of the table file for its kind and evidence class", () => {
    const cell = precisionOf({ kind: "missing-in-sdk", evidenceClass: "static-lexical" });
    expect(cell).toEqual(byHand("missing-in-sdk", "static-lexical"));
    expect(cell).toEqual({ kind: "missing-in-sdk", evidenceClass: "static-lexical", n: 109, defect: 19, trueNotDefect: 20, false: 70, lowerBound: 0.1145 });
    expect(cell!.defect + cell!.trueNotDefect + cell!.false).toBe(cell!.n);
    expect(round4(wilsonLower(cell!.defect, cell!.n))).toBe(cell!.lowerBound);
  });

  it("is undefined for a kind with no cell, never a near cell", () => {
    // The reader never shows an absence as executed-wire: no label can ever fill this cell.
    expect(precisionOf({ kind: "missing-in-sdk", evidenceClass: "executed-wire" })).toBeUndefined();
    expect(byHand("missing-in-sdk", "executed-wire")).toBeUndefined();
  });

  it("keys a reader missing-in-sdk by absence-proof: it finds that cell when the table has one, and never the old readers' static-lexical cell", async () => {
    const finding = await readerMissing();
    expect(finding).toMatchObject({ kind: "missing-in-sdk", evidenceClass: "absence-proof" });
    const table = loadPrecision();
    expect(precisionIn(table, finding)).toEqual(byHand("missing-in-sdk", "absence-proof"));
    const cell: PrecisionCell = { kind: "missing-in-sdk", evidenceClass: "absence-proof", n: 10, defect: 6, trueNotDefect: 3, false: 1, lowerBound: round4(wilsonLower(6, 10)) };
    const withReader: PrecisionTable = { ...table, cells: [...table.cells, cell] };
    expect(precisionIn(withReader, finding)).toEqual(cell);
    expect(precisionIn(withReader, { ...finding, evidenceClass: "static-lexical" })).toEqual(byHand("missing-in-sdk", "static-lexical"));
  });

  // Skipped, not deleted: the table has no missing-in-sdk cell at absence-proof, and exporting with the
  // wire/reader/claims-checked row does not add one (its sample judged no reader absence). It turns on
  // when a labeled set that judges reader missing-in-sdk findings is scored and `pnpm bench truth
  // --export` writes the cell (a stick-only commit of src/data/precision.json); a separate product
  // commit then flips test/read-claims.test.ts's `precisionOf(finding)` toBeUndefined() (G1). Tracked in DECISIONS.md,
  // "One reader test stays skipped until labels judge reader absences (2026-11-26)".
  it.skip("returns the reader's own missing-in-sdk cell at absence-proof from the table file (skipped: no labeled set judges reader absences yet; wire/reader/claims-checked has none)", async () => {
    const finding = await readerMissing();
    const cell = byHand("missing-in-sdk", "absence-proof");
    expect(cell).toBeDefined();
    expect(precisionOf(finding)).toEqual(cell);
    expect(cell!.defect + cell!.trueNotDefect + cell!.false).toBe(cell!.n);
    expect(round4(wilsonLower(cell!.defect, cell!.n))).toBe(cell!.lowerBound);
  });
});
