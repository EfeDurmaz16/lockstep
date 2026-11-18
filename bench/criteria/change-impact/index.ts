// Criteria of the change-impact area (bench/data/rubrics/change-impact.json). See bench/AUTHORING.md.
// Gate rows (gate.ts), report rows (report.ts) and the release loop (release.ts).
import type { Criterion } from "../../core/criterion.js";
import { ch01, ch02, ch03, ch04 } from "./gate.js";
import { ch09, ch10 } from "./release.js";
import { ch05, ch06, ch07, ch08, ch11, ch12, ch13 } from "./report.js";

export const criteria: Criterion[] = [ch01, ch02, ch03, ch04, ch05, ch06, ch07, ch08, ch09, ch10, ch11, ch12, ch13];
