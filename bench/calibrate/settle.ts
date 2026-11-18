// Settlements (bench/data/calibration/settlements.json): the written ruling for every calibration
// disagreement and every row a gold exemplar fails. A disagreement is not averaged away: it is either
// a criterion that was wrong (fixed, with a version bump), a regrade cell the bench shows was wrong
// or graded a different input, or a row whose rule the exemplar does not meet (kept, or dropped in
// writing). The guard treats this file as part of the stick.
import { existsSync, readFileSync } from "node:fs";
import { dataPath } from "../core/paths.js";
import type { CriterionId, VerdictStatus } from "../core/types.js";
import type { Disagreement, RegradeStatus } from "./compare.js";

export type CalibrationRuling =
  /** The criterion was wrong and is fixed (version bumped); the cell now agrees or the note says why not. */
  | "criterion-fixed"
  /** The bench measured the rule on the wire or in the files and the regrade cell was wrong. */
  | "regrade-wrong"
  /** The regrade graded a different input (another spec version, kit, layout or flags). */
  | "different-input"
  /** The criterion applies the rule's test column more strictly or more fully than the regrade did. */
  | "criterion-stricter"
  /** Open: the criterion may be wrong; named owner PR must decide before it relies on the row. */
  | "open";
export type ExemplarRuling = "criterion-fixed" | "row-dropped" | "exemplar-fails" | "instrument-gap";

export interface CalibrationSettlement {
  row: CriterionId;
  /** The regrade column, or "*" for every column of the row. */
  subject: string;
  regrade?: RegradeStatus;
  bench?: VerdictStatus;
  ruling: CalibrationRuling;
  why: string;
}
export interface ExemplarSettlement {
  row: CriterionId;
  exemplar: string;
  status: VerdictStatus;
  ruling: ExemplarRuling;
  why: string;
}
export interface SettlementsFile {
  schema: "bench.settlements/v1";
  calibration: CalibrationSettlement[];
  exemplars: ExemplarSettlement[];
}

export function loadSettlements(root?: string): SettlementsFile {
  const path = dataPath("calibration/settlements.json", root);
  if (!existsSync(path)) return { schema: "bench.settlements/v1", calibration: [], exemplars: [] };
  const file = JSON.parse(readFileSync(path, "utf8")) as SettlementsFile;
  if (file.schema !== "bench.settlements/v1") throw new Error(`${path}: schema is not bench.settlements/v1`);
  return file;
}

/** The ruling for one disagreement: an entry for its row and column (or "*"), matching the statuses when the entry names them. */
export function settlementFor(file: SettlementsFile): (disagreement: Disagreement) => string | undefined {
  return (disagreement) => {
    const hit = file.calibration.find(
      (entry) =>
        entry.row === disagreement.row &&
        (entry.subject === "*" || entry.subject === disagreement.subject) &&
        (entry.regrade === undefined || entry.regrade === disagreement.regrade) &&
        (entry.bench === undefined || entry.bench === disagreement.bench),
    );
    return hit && hit.ruling !== "open" ? `${hit.ruling}: ${hit.why}` : undefined;
  };
}

export function exemplarSettlementFor(file: SettlementsFile, row: CriterionId, exemplar: string, status: VerdictStatus): ExemplarSettlement | undefined {
  return file.exemplars.find((entry) => entry.row === row && (entry.exemplar === exemplar || entry.exemplar === "*") && entry.status === status);
}
