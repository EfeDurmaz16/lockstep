// Criteria of the ci-github area (bench/data/rubrics/ci-github.json). Each criterion file exports one or more
// criteria built with defineCriterion; add them to this array. See bench/AUTHORING.md.
import type { Criterion } from "../../core/criterion.js";
import { cg10 } from "./cg10.js";

export const criteria: Criterion[] = [cg10];
