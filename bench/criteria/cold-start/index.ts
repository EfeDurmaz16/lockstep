// Criteria of the cold-start area (bench/data/rubrics/cold-start.json). Each criterion file exports one or more
// criteria built with defineCriterion; add them to this array. See bench/AUTHORING.md.
import type { Criterion } from "../../core/criterion.js";
import { cs08 } from "./cs08.js";

export const criteria: Criterion[] = [cs08];
