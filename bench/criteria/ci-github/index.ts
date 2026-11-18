// Criteria of the ci-github area (bench/data/rubrics/ci-github.json). Each criterion file exports one or more
// criteria built with defineCriterion; add them to this array. See bench/AUTHORING.md.
import type { Criterion } from "../../core/criterion.js";
import { cg10 } from "./cg10.js";
import { cg01, cg02, cg09 } from "./drift-gate.js";
import { cg04, cg05, cg06 } from "./github.js";
import { cg03, cg08 } from "./docs-lines.js";
import { cg07 } from "./hygiene.js";
import { cg11 } from "./judged.js";

export const criteria: Criterion[] = [cg01, cg02, cg03, cg04, cg05, cg06, cg07, cg08, cg09, cg10, cg11];
