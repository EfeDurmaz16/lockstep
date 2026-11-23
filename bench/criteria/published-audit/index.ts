// Criteria of the published-audit area (bench/data/rubrics/published-audit.json). See bench/AUTHORING.md.
// audit and trust rows (audit.ts) and adapt rows (adapt.ts); fixtures and the shared audit flow in support.ts.
import type { Criterion } from "../../core/criterion.js";
import { pa04, pa05, pa06, pa07, pa12 } from "./adapt.js";
import { pa01, pa02, pa03, pa08, pa09, pa10, pa11 } from "./audit.js";
import { pa13, pa14, pa15, pa16 } from "./reader.js";

export const criteria: Criterion[] = [pa01, pa02, pa03, pa04, pa05, pa06, pa07, pa08, pa09, pa10, pa11, pa12];
criteria.push(pa13, pa14, pa15, pa16);
