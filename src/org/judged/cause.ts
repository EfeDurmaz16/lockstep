// One cause, one finding (design PR 10 sections 3.6 and 4.4): candidates that share one root cause (an input lag, a
// shared prefix, a whole region the SDK lacks) are grouped under one head finding; the members stay in the JSON,
// hidden with the reason grouped-under-cause.
import type { OrgFact } from "../facts.js";
import type { JudgedFinding } from "./types.js";

export interface CauseGroup {
  head: JudgedFinding;
  members: JudgedFinding[];
}

/** Groups candidates that share one root cause into one head finding. Rules in section 4.4. */
export function groupByCause(findings: readonly JudgedFinding[], facts: readonly OrgFact[]): JudgedFinding[] {
  void findings;
  void facts;
  throw new Error("PR 10 stage J1 not built: groupByCause");
}
