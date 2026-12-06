// The org score (design PR 10 sections 3.8 and 4.11): a weighted share of checks that pass, printed only when at
// least 60 percent of the weight was measured. Pure: same checks, same score, byte for byte. There is no letter
// grade, no band and no color scale: the score is a number, always printed with the share of the checks behind it.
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

const OUTCOMES: readonly CheckOutcome[] = ["pass", "partial", "fail", "not-applicable", "unknown"];
const WEIGHTS: ReadonlySet<number> = new Set([10, 7.5, 5, 2.5]);
/** What a measured outcome is worth in algorithm 1. */
const WORTH: Readonly<Record<"pass" | "partial" | "fail", number>> = { pass: 1, partial: 0.5, fail: 0 };

/** n rounded to `places` decimals, half away from zero. */
function round(n: number, places: number): number {
  const scale = 10 ** places;
  return Math.round(n * scale) / scale;
}

/**
 * Pure. Throws on an algorithm version it does not know, and on a check whose outcome or weight is not a known value:
 * a malformed check list never becomes a number. Same input, same output, byte for byte.
 *
 * Algorithm 1: pass is worth 1, partial 0.5, fail 0, each times its weight. not-applicable enters no sum. unknown
 * leaves the value's denominator and enters measuredShare's. The 60 percent rule reads measuredShare as it is
 * returned (3 decimals), so the printed share and the printed value never disagree about the bar.
 */
export function score(checks: readonly CheckResult[], algorithmVersion: number = SCORE_ALGORITHM): OrgScore {
  if (algorithmVersion !== 1) throw new Error(`org score: unknown algorithm version ${String(algorithmVersion)} (this build knows 1)`);
  const counts: Record<CheckOutcome, number> = { pass: 0, partial: 0, fail: 0, "not-applicable": 0, unknown: 0 };
  let measured = 0;
  let unknown = 0;
  let earned = 0;
  for (const check of checks) {
    if (!OUTCOMES.includes(check.outcome)) throw new Error(`org score: check ${check.id} has an unknown outcome ${String(check.outcome)}`);
    if (!WEIGHTS.has(check.weight)) throw new Error(`org score: check ${check.id} has the weight ${String(check.weight)}, not 10, 7.5, 5 or 2.5`);
    counts[check.outcome] += 1;
    if (check.outcome === "not-applicable") continue;
    if (check.outcome === "unknown") {
      unknown += check.weight;
      continue;
    }
    measured += check.weight;
    earned += check.weight * WORTH[check.outcome];
  }
  // Weights are multiples of 2.5 and worths multiples of 0.5, so every sum above is exact in binary floating point and
  // does not depend on the order of the checks.
  const measuredShare = measured + unknown === 0 ? 0 : round(measured / (measured + unknown), 3);
  const base = { schema: "lockstep.org-score/v1" as const, algorithmVersion, measuredShare, measuredWeight: measured, unknownWeight: unknown };
  if (measuredShare < MIN_MEASURED_SHARE) {
    // Floored, so a share just under the bar never prints as "60 percent".
    const percent = Math.floor(round(measuredShare * 100, 6));
    return { ...base, value: null, nullBecause: `${percent} percent of the checks could be measured; ${MIN_MEASURED_SHARE * 100} percent are needed`, counts };
  }
  return { ...base, value: round((100 * earned) / measured, 1), counts };
}
