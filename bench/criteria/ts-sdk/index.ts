// Criteria of the ts-sdk area (bench/data/rubrics/ts-sdk.json). Each criterion file exports one or more
// criteria built with defineCriterion; add them to this array. See bench/AUTHORING.md.
// B1 wrote the ten buyer-first rows (one file each); the other rows come from B2 author 1, one file per
// rubric section. The C2 follow-up wrote the thirteen rows PR 1 left pending (naming, models, media,
// streams, runtime, telemetry, release).
import type { Criterion } from "../../core/criterion.js";
import { a1 } from "./a1.js";
import { a2, a3, a4 } from "./auth.js";
import { c1, c2, c3, o1, o5, v2 } from "./client.js";
import { d1 } from "./d1.js";
import { d2 } from "./d2.js";
import { ag1, d3, te1, te2, v1 } from "./docs.js";
import { e1 } from "./e1.js";
import { e2, e3 } from "./errors.js";
import { e4, t5 } from "./models.js";
import { s3, s4 } from "./media.js";
import { n1 } from "./n1.js";
import { n3, n4 } from "./naming.js";
import { n5 } from "./n5.js";
import { p1 } from "./p1.js";
import { p2, p3, p4 } from "./pagination.js";
import { r3 } from "./r3.js";
import { ag2, te3 } from "./release.js";
import { r1, r2, r4 } from "./retries.js";
import { c4 } from "./runtime.js";
import { s1 } from "./s1.js";
import { s2 } from "./streams.js";
import { n2, t2, t3, t4, t6 } from "./surface.js";
import { t1 } from "./t1.js";
import { o2, o3, o4 } from "./telemetry.js";
import { w1 } from "./w1.js";

// Buyer-first rows, then the wire and security rows, then the rest.
export const criteria: Criterion[] = [n1, n5, e1, r3, p1, s1, a1, t1, d1, d2, r1, r2, r4, p2, p3, p4, a2, a3, a4, e2, e3, n2, t4, t6, c1, c2, c3, o1, o5, v2, t2, t3, v1, d3, ag1, te1, te2, w1, n3, n4, e4, s2, s3, s4, t5, c4, o2, o3, o4, te3, ag2];
