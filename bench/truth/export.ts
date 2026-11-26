// `bench truth --export`: the shipped precision table (src/data/precision.json), one cell per
// finding kind and evidence class, from the judged labels of Lockstep's own tools. Reference tools
// (oasdiff) are scored for comparison but never exported. The file holds no clock time: date is
// the newest labeledAt of the data sets that fed it, so the same labels give the same bytes.
import { writeFileSync } from "node:fs";
import type { PrecisionTable } from "../../src/findings/index.js";
import { addToCell, finishCells } from "./score.js";
import { FACT_KINDS } from "./tools/adapt.js";
import { READ_FACT_KINDS } from "./tools/read.js";
import { REFERENCE_TOOLS, type KindCell, type ToolScore } from "./types.js";

/** Cells for finding kinds Lockstep shows; fact rows (an adapt mapping, a reader not-judged row) and reference tools stay out. */
export function exportPrecision(scores: readonly ToolScore[], corpusHash: string, date: string): PrecisionTable {
  const cells = new Map<string, KindCell>();
  for (const score of scores) {
    if ((REFERENCE_TOOLS as readonly string[]).includes(score.tool) || !score.inPrecision) continue;
    for (const cell of score.byKind) {
      if (FACT_KINDS.includes(cell.kind) || READ_FACT_KINDS.includes(cell.kind)) continue;
      for (let index = 0; index < cell.defect; index += 1) addToCell(cells, cell.kind, cell.evidenceClass, "defect");
      for (let index = 0; index < cell.trueNotDefect; index += 1) addToCell(cells, cell.kind, cell.evidenceClass, "true-not-defect");
      for (let index = 0; index < cell.false; index += 1) addToCell(cells, cell.kind, cell.evidenceClass, "false");
    }
  }
  return { schema: "lockstep.precision/v1", corpusHash, date, outputs: outputsOf(scores), cells: finishCells(cells) };
}

/** The commit whose outputs the recorded data sets hold (the regrade runs every label file names). */
export const RECORDED_BUILD = "9338690";

/**
 * Which build the exported numbers describe. Recorded sets are constants of the label files (outputs
 * of the regrade build); only live sets measure the build that ran the export.
 */
function outputsOf(scores: readonly ToolScore[]): string {
  const exported = scores.filter((score) => !(REFERENCE_TOOLS as readonly string[]).includes(score.tool) && score.inPrecision);
  const live = exported.filter((score) => score.mode === "live").length;
  const recorded = exported.length - live;
  if (live === 0) return `recorded outputs of build ${RECORDED_BUILD} for all ${recorded} tool sets; these numbers do not move with a newer build until truth runs live`;
  return `${live} tool sets live from the exporting build, ${recorded} from recorded outputs of build ${RECORDED_BUILD}`;
}

export function precisionJson(table: PrecisionTable): string {
  return `${JSON.stringify(table, null, 2)}\n`;
}

export function writePrecision(path: string, table: PrecisionTable): void {
  writeFileSync(path, precisionJson(table));
}
