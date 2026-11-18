// Criteria of the drift-matrix area (bench/data/rubrics/drift-matrix.json). See bench/AUTHORING.md.
// One criterion per drift pair of the regrade matrix, finding quality, the fix loop and the mutation
// self-test, all in matrix.ts; the hand-written SDK audit and the clean kit are in support.ts.
import type { Criterion } from "../../core/criterion.js";
import { dm01, dm02, dm03, dm04, dm05, dm06, dm07, dm08, dm09, dm10, dm11, dm12, dm13, dm14 } from "./matrix.js";

export const criteria: Criterion[] = [dm01, dm02, dm03, dm04, dm05, dm06, dm07, dm08, dm09, dm10, dm11, dm12, dm13, dm14];
