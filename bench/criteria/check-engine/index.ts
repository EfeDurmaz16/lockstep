// Criteria of the check-engine area (bench/data/rubrics/check-engine.json). See bench/AUTHORING.md.
// Every row has a criterion: the local check (local.ts), live targets (remote.ts), planted lies
// (lies.ts) and the big real specs (scale.ts).
import type { Criterion } from "../../core/criterion.js";
import { ce02, ce08, ce09 } from "./lies.js";
import { ce01, ce03, ce04, ce05, ce12, ce13, ce14, ce15 } from "./local.js";
import { ce06, ce07 } from "./remote.js";
import { ce10, ce11 } from "./scale.js";

export const criteria: Criterion[] = [ce01, ce02, ce03, ce04, ce05, ce06, ce07, ce08, ce09, ce10, ce11, ce12, ce13, ce14, ce15];
