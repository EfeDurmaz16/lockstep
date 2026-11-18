// The frozen grade policy (design-pr1.md 7.1). The A rule is frozen from the first commit; the B, C
// and D bands may be moved once by calibration (B4), which then writes a policy-freeze ledger entry.
import { readFileSync } from "node:fs";
import { dataPath } from "./paths.js";
import type { Area } from "./types.js";

export type Grade = "A" | "B" | "C" | "D" | "F" | "ungraded";

export interface GradePolicy {
  schema: "bench.policy/v1";
  a: { minScore: 0.85; buyerFirstShare: 0.9 };
  bands: { b: number; c: number; d: number };
  /** More not-applicable rows than this share of an area prints a warning. */
  naWarnShare: number;
  frozen: boolean;
}

export function loadPolicy(root?: string): GradePolicy {
  const policy = JSON.parse(readFileSync(dataPath("policy.json", root), "utf8")) as GradePolicy;
  if (policy.schema !== "bench.policy/v1") throw new Error("policy.json: schema is not bench.policy/v1");
  if (policy.a.minScore !== 0.85 || policy.a.buyerFirstShare !== 0.9) throw new Error("policy.json: the A rule is frozen at score 0.85 and 0.9 of buyer-first rows");
  const { b, c, d } = policy.bands;
  if (!(b > c && c > d && d > 0 && b < 0.85)) throw new Error("policy.json: bands must satisfy 0.85 > b > c > d > 0");
  return policy;
}

/** The buyer-first rows that must pass: ceil(0.9 x applicable buyer-first rows). Partial does not count. */
export function buyerFirstRequired(applicable: number, policy: Pick<GradePolicy, "a">): number {
  return Math.ceil(policy.a.buyerFirstShare * applicable - 1e-9);
}

export interface GradeInput {
  area: Area;
  score: number;
  applicable: number;
  buyerFirst: { pass: number; applicable: number; required: number };
}

/**
 * A: score at least 0.85 and the buyer-first rule, on real subjects. B, C, D: score bands. Below D: F.
 * Without a real subject the grade is "ungraded" (house fixtures and traps can fail a row, never grade an area).
 */
export function gradeArea(score: GradeInput, realSubjects: boolean, policy: GradePolicy): Grade {
  if (!realSubjects || score.applicable === 0) return "ungraded";
  if (score.score >= policy.a.minScore && score.buyerFirst.pass >= score.buyerFirst.required) return "A";
  if (score.score >= policy.bands.b) return "B";
  if (score.score >= policy.bands.c) return "C";
  if (score.score >= policy.bands.d) return "D";
  return "F";
}
