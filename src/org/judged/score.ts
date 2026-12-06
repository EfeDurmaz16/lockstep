// The org score (design PR 10 sections 3.8 and 4.11): a weighted share of checks that pass, printed only when at
// least 60 percent of the weight was measured. Pure: same checks, same score, byte for byte.
import type { Evidence } from "../../findings/index.js";

export type CheckOutcome = "pass" | "partial" | "fail" | "not-applicable" | "unknown";
export type CheckWeight = 10 | 7.5 | 5 | 2.5;

export interface CheckResult {
  /** CheckId. */
  id: string;
  family: string;
  outcome: CheckOutcome;
  basis: "fact" | "finding";
  weight: CheckWeight;
  /** One line: "0 of 212 reference operations missing in 4 judged SDKs", or why it is unknown. */
  note: string;
  evidence: Evidence[];
  /** Fingerprints of the shown findings behind a partial or fail. */
  findings: string[];
  /** Surfaces the check judged, and those it could not. */
  judged: string[];
  notJudged: string[];
}

export interface OrgScore {
  schema: "lockstep.org-score/v1";
  algorithmVersion: number;
  /** 0 to 100, one decimal. null when measuredShare is under MIN_MEASURED_SHARE. */
  value: number | null;
  /** measured weight / (measured + unknown weight), 3 decimals. */
  measuredShare: number;
  measuredWeight: number;
  unknownWeight: number;
  nullBecause?: string;
  counts: Record<CheckOutcome, number>;
}

export const SCORE_ALGORITHM = 1;
export const MIN_MEASURED_SHARE = 0.6;

/** Pure. Throws on an algorithm version it does not know. Same input, same output, byte for byte. */
export function score(checks: readonly CheckResult[], algorithmVersion: number = SCORE_ALGORITHM): OrgScore {
  void checks;
  void algorithmVersion;
  throw new Error("PR 10 stage S not built: score");
}
