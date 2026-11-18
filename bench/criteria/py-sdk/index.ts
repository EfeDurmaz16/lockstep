// Criteria of the py-sdk area (bench/data/rubrics/py-sdk.json). Each criterion file exports one or more
// criteria built with defineCriterion; add them to this array. See bench/AUTHORING.md.
import type { Criterion } from "../../core/criterion.js";
import { a1, a2, a3 } from "./auth.js";
import { c1, c2, c3, c5 } from "./config.js";
import { d1 } from "./docs.js";
import { e1, e2 } from "./errors.js";
import { n1, n2, n3, n5 } from "./naming.js";
import { g1, g3, n4, v4, x1, x2 } from "./packaging.js";
import { p1, p2, p3 } from "./pagination.js";
import { r1, r2, r3 } from "./retries.js";
import { t4, t5 } from "./models.js";
import { c6 } from "./runtime.js";
import { l1, l2, l3, v1 } from "./telemetry.js";
import { t1, t2 } from "./types.js";
import { w1 } from "./w1.js";

// Buyer-first rows first, then the wire and security rows, then the rest.
export const criteria: Criterion[] = [d1, a1, t1, n3, e1, p1, t2, n2, c6, r2, p2, p3, r1, r3, a2, a3, n1, n5, e2, t4, t5, c1, c2, c3, c5, l1, l2, l3, v1, x1, x2, v4, g1, g3, n4, w1];
