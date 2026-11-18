// Criteria of the ts-sdk area (bench/data/rubrics/ts-sdk.json). Each criterion file exports one or more
// criteria built with defineCriterion; add them to this array. See bench/AUTHORING.md.
// B1 wrote the ten buyer-first rows (one file each); the other rows come from B2 author 1.
import type { Criterion } from "../../core/criterion.js";
import { a1 } from "./a1.js";
import { d1 } from "./d1.js";
import { d2 } from "./d2.js";
import { e1 } from "./e1.js";
import { n1 } from "./n1.js";
import { n5 } from "./n5.js";
import { p1 } from "./p1.js";
import { r3 } from "./r3.js";
import { s1 } from "./s1.js";
import { t1 } from "./t1.js";

export const criteria: Criterion[] = [n1, n5, e1, r3, p1, s1, a1, t1, d1, d2];
