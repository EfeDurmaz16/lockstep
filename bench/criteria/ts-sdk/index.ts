// Criteria of the ts-sdk area (bench/data/rubrics/ts-sdk.json). Each criterion file exports one or more
// criteria built with defineCriterion; add them to this array. See bench/AUTHORING.md.
// B1 wrote the ten buyer-first rows (one file each); the other rows come from B2 author 1, one file per
// rubric section.
import type { Criterion } from "../../core/criterion.js";
import { a1 } from "./a1.js";
import { a2, a3, a4 } from "./auth.js";
import { c1, c2, c3, o1, o5, v2 } from "./client.js";
import { d1 } from "./d1.js";
import { d2 } from "./d2.js";
import { ag1, d3, te1, te2, v1 } from "./docs.js";
import { e1 } from "./e1.js";
import { e2, e3 } from "./errors.js";
import { n1 } from "./n1.js";
import { n5 } from "./n5.js";
import { p1 } from "./p1.js";
import { p2, p3, p4 } from "./pagination.js";
import { r3 } from "./r3.js";
import { r1, r2, r4 } from "./retries.js";
import { s1 } from "./s1.js";
import { n2, t2, t3, t4, t6 } from "./surface.js";
import { t1 } from "./t1.js";
import { w1 } from "./w1.js";

// Buyer-first rows, then the wire and security rows, then the rest.
export const criteria: Criterion[] = [n1, n5, e1, r3, p1, s1, a1, t1, d1, d2, r1, r2, r4, p2, p3, p4, a2, a3, a4, e2, e3, n2, t4, t6, c1, c2, c3, o1, o5, v2, t2, t3, v1, d3, ag1, te1, te2, w1];
