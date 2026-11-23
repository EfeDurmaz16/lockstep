// Criteria of the architecture area (bench/data/rubrics/architecture.json): AR-01 to AR-13.
import type { Criterion } from "../../core/criterion.js";
import { ar04, ar05, ar06 } from "./kernel.js";
import { ar02, ar13 } from "./runs.js";
import { ar01, ar03, ar12 } from "./scale.js";
import { ar07, ar08, ar09, ar10, ar11 } from "./source.js";
import { ar14 } from "./reader.js";

export const criteria: Criterion[] = [ar01, ar02, ar03, ar04, ar05, ar06, ar07, ar08, ar09, ar10, ar11, ar12, ar13];
criteria.push(ar14);
