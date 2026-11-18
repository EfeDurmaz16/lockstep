// `bench truth --export`: the shipped precision table (src/data/precision.json), one cell per
// finding kind and evidence class, from the judged labels of Lockstep's own tools. Reference tools
// (oasdiff) are scored for comparison but never exported. The file holds no clock time: date is
// the newest labeledAt of the data sets that fed it, so the same labels give the same bytes.
import { writeFileSync } from "node:fs";
import type { PrecisionTable } from "../../src/findings/index.js";
import { addToCell, finishCells } from "./score.js";
import { FACT_KINDS } from "./tools/adapt.js";
import { REFERENCE_TOOLS, type KindCell, type ToolScore } from "./types.js";

/** Cells for finding kinds Lockstep shows; fact rows (an adapt mapping) and reference tools stay out. */
export function exportPrecision(scores: readonly ToolScore[], corpusHash: string, date: string): PrecisionTable {
  const cells = new Map<string, KindCell>();
  for (const score of scores) {
    if ((REFERENCE_TOOLS as readonly string[]).includes(score.tool) || !score.inPrecision) continue;
    for (const cell of score.byKind) {
      if (FACT_KINDS.includes(cell.kind)) continue;
      for (let index = 0; index < cell.defect; index += 1) addToCell(cells, cell.kind, cell.evidenceClass, "defect");
      for (let index = 0; index < cell.trueNotDefect; index += 1) addToCell(cells, cell.kind, cell.evidenceClass, "true-not-defect");
      for (let index = 0; index < cell.false; index += 1) addToCell(cells, cell.kind, cell.evidenceClass, "false");
    }
  }
  return { schema: "lockstep.precision/v1", corpusHash, date, cells: finishCells(cells) };
}

export function precisionJson(table: PrecisionTable): string {
  return `${JSON.stringify(table, null, 2)}\n`;
}

export function writePrecision(path: string, table: PrecisionTable): void {
  writeFileSync(path, precisionJson(table));
}
