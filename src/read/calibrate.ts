// Measured precision of a reader finding: the cell of src/data/precision.json for its kind and
// evidence class, written only by `bench truth --export`. A cell is keyed by the finding's own kind
// and class, as `bench truth` scores what was shown: a reader missing-in-sdk is absence-proof and
// finds the absence-proof cell, never the static-lexical cell the fleet's old readers fill.
// Undefined while no cell exists; the reader's drift cells come from the wire/reader/claims-checked
// set (design S6.1), and its absence-proof cell from labels that judge reader absences. A broken
// file throws, as loadPrecision does: a precision claim from a broken file is worse than none.
import { loadPrecision, precisionFor, type PrecisionCell, type PrecisionTable } from "../findings/precision.js";
import type { Finding } from "../findings/types.js";

let table: PrecisionTable | undefined;

/** The cell of one table for a finding's kind and evidence class. */
export function precisionIn(source: PrecisionTable, finding: Pick<Finding, "kind" | "evidenceClass">): PrecisionCell | undefined {
  return precisionFor(source, finding.kind, finding.evidenceClass);
}

export function precisionOf(finding: Pick<Finding, "kind" | "evidenceClass">): PrecisionCell | undefined {
  table ??= loadPrecision();
  return precisionIn(table, finding);
}
