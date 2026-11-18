// Criteria of the cold-start area (bench/data/rubrics/cold-start.json). Each criterion file exports one or more
// criteria built with defineCriterion; add them to this array. See bench/AUTHORING.md.
import type { Criterion } from "../../core/criterion.js";
import { cs06 } from "./cs06.js";
import { cs08 } from "./cs08.js";
import { cs03, cs07, cs10 } from "./findings.js";
import { cs01, cs02, cs09 } from "./first-run.js";
import { cs04, cs05 } from "./publish.js";

export const criteria: Criterion[] = [cs01, cs02, cs03, cs04, cs05, cs06, cs07, cs08, cs09, cs10];
