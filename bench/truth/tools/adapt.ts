// adapt truth: a recorded or live `adapt` report as findings. A mapping (operation to SDK method)
// is a fact row, not a drift finding, so it is scored for recall and claim precision but kept out
// of precision.json; "no SDK method sends this route" is the drift claim and is exported.
import { fingerprint, type EvidenceClass } from "../../../src/findings/index.js";
import type { ScoredFinding } from "../types.js";

export const ADAPT_MAPPING = "adapt-mapping";
export const ADAPT_MISSING = "adapt-missing";
/** Kinds that are fact rows: scored, never exported to precision.json. */
export const FACT_KINDS: readonly string[] = [ADAPT_MAPPING];

export interface AdaptReport {
  coverage?: { missing?: Array<{ method: string; path: string }> };
  mappings: Array<{ method: string; path: string; target?: string; evidence?: string; confidence?: string }>;
}

function finding(kind: string, subject: string, operationKey: string, anchors: string[], evidenceClass: EvidenceClass): ScoredFinding {
  const base = { code: kind === ADAPT_MAPPING ? ("LS-ADAPT-MAPPING" as const) : ("LS-ADAPT-MISSING" as const), kind, blame: "sdk" as const, subject, operationKey, anchors };
  return { ...base, tool: "adapt", severity: kind === ADAPT_MAPPING ? "info" : "medium", evidenceClass, fingerprint: fingerprint(base) };
}

export function mappingKey(operationKey: string, target: string): string {
  return `target:${operationKey}=>${target}`;
}

/** Mappings by route (the reader saw the SDK send the verb and path), and the routes called missing. */
export function adaptFindings(report: AdaptReport, sdk: string): ScoredFinding[] {
  const subject = `sdk:${sdk}`;
  const out: ScoredFinding[] = [];
  for (const row of report.mappings) {
    if (!row.target || row.evidence !== "route") continue;
    const key = `${row.method.toUpperCase()} ${row.path}`;
    out.push(finding(ADAPT_MAPPING, subject, key, [mappingKey(key, row.target)], "static-resolved"));
  }
  for (const row of report.coverage?.missing ?? []) {
    const key = `${row.method.toUpperCase()} ${row.path}`;
    out.push(finding(ADAPT_MISSING, subject, key, [`missing:${key}`], "absence-proof"));
  }
  return out;
}
