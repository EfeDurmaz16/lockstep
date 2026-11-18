// Measured precision of a reader finding: the cell of src/data/precision.json for its kind and
// evidence class, written only by `bench truth --export`. Undefined while no cell exists, which is
// every reader kind today; landing B fills the table (design S6). A broken file throws, as
// loadPrecision does: a precision claim from a broken file is worse than none.
import { loadPrecision, precisionFor, type PrecisionCell, type PrecisionTable } from "../findings/precision.js";
import type { Finding } from "../findings/types.js";

let table: PrecisionTable | undefined;

export function precisionOf(finding: Pick<Finding, "kind" | "evidenceClass">): PrecisionCell | undefined {
  table ??= loadPrecision();
  return precisionFor(table, finding.kind, finding.evidenceClass);
}
