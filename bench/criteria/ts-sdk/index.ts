// Criteria of the ts-sdk area (bench/data/rubrics/ts-sdk.json). Each criterion file exports one or more
// criteria built with defineCriterion; add them to this array. See bench/AUTHORING.md.
import type { Criterion } from "../../core/criterion.js";
import { a1 } from "./a1.js";
import { e1 } from "./e1.js";
import { p1 } from "./p1.js";

export const criteria: Criterion[] = [a1, p1, e1];
