// The thirteen checks behind the score (design PR 10 sections 3.8 and 4.11). A fact check reads PR 2's facts; a
// finding check reads the shown judged findings of its kinds and says "unknown" when no surface it applies to was judged.
import type { OrgFact } from "../facts.js";
import type { ApiFamily, OrgInventory, OrgSurface } from "../types.js";
import type { JudgedKind } from "./kinds.js";
import type { Ledger } from "./ledger.js";
import type { CheckResult, CheckWeight } from "./score.js";
import type { JudgedFinding, NotJudged } from "./types.js";

export type CheckId =
  | "sdks-published"
  | "release-follows-code"
  | "registry-matches-repo"
  | "package-pointers-live"
  | "archived-says-so"
  | "sdks-built-from-current-input"
  | "reference-operations-in-sdks"
  | "verb-and-path-agree"
  | "no-deprecated-calls"
  | "docs-samples-hold"
  | "cli-mcp-pin-current-sdk"
  | "handbuilt-tools-current"
  | "types-agree";

export interface CheckDef {
  id: CheckId;
  weight: CheckWeight;
  basis: "fact" | "finding";
  kinds: readonly JudgedKind[];
  /** Which surfaces the check is about; a family with none gets "not-applicable". */
  appliesTo(family: ApiFamily): OrgSurface[];
}

function notBuilt(id: CheckId): CheckDef["appliesTo"] {
  return (family) => {
    void family;
    throw new Error(`PR 10 stage S not built: appliesTo for ${id}`);
  };
}

function check(id: CheckId, weight: CheckWeight, basis: CheckDef["basis"], kinds: readonly JudgedKind[]): CheckDef {
  return Object.freeze({ id, weight, basis, kinds: Object.freeze([...kinds]), appliesTo: notBuilt(id) });
}

/** Ids, weights, bases and kinds are frozen here (weights total 75: design 3.8); stage S writes appliesTo and evaluateChecks. */
export const CHECKS: readonly CheckDef[] = Object.freeze([
  check("sdks-published", 7.5, "fact", []),
  check("release-follows-code", 5, "fact", ["release-lag"]),
  check("registry-matches-repo", 2.5, "fact", ["registry-vs-repo-mismatch"]),
  check("package-pointers-live", 5, "fact", ["dead-package-pointer"]),
  check("archived-says-so", 2.5, "fact", ["release-lag"]),
  check("sdks-built-from-current-input", 7.5, "finding", ["api-version-lag", "generator-input-lag"]),
  check("reference-operations-in-sdks", 10, "finding", ["endpoint-missing-in-sdk"]),
  check("verb-and-path-agree", 10, "finding", ["verb-or-path-differs"]),
  check("no-deprecated-calls", 5, "finding", ["deprecated-still-shipped"]),
  check("docs-samples-hold", 7.5, "finding", ["docs-sample-wrong"]),
  check("cli-mcp-pin-current-sdk", 5, "finding", ["surface-pins-old-sdk"]),
  check("handbuilt-tools-current", 5, "finding", ["mcp-tool-stale"]),
  check("types-agree", 2.5, "finding", ["types-differ"]),
]);

export function evaluateChecks(input: {
  inventory: OrgInventory;
  findings: readonly JudgedFinding[];
  notJudged: readonly NotJudged[];
  ledger: Ledger;
  facts: readonly OrgFact[];
}): CheckResult[] {
  void input;
  throw new Error("PR 10 stage S not built: evaluateChecks");
}
