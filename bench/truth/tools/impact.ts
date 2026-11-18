// Change impact truth: Lockstep `diff` rows through the kernel adapter, and oasdiff changelog
// rows as a reference tool, judged by one rule (bench/data/labels/README.md, "change-impact").
import { fingerprint, type Severity } from "../../../src/findings/index.js";
import { fromImpactJson } from "../../../src/findings/legacy/index.js";
import type { LabelClass, ScoredFinding } from "../types.js";

export type Bucket = "break" | "sdk-break" | "warn" | "safe";
export const SEVERITY_OF_BUCKET: Record<Bucket, Severity> = { break: "high", "sdk-break": "high", warn: "medium", safe: "info" };
const RANK: Record<Severity, number> = { critical: 4, high: 3, medium: 2, low: 1, info: 0 };

/**
 * A row that names the change at a severity above its bucket over-calls it: false. Otherwise a row
 * on a change that can break an existing caller is a defect (an under-called break is still a
 * defect; the severity miss is counted apart), and a row on any other change is true-not-defect.
 */
export function judgeImpact(severity: Severity, bucket: Bucket): LabelClass {
  if (RANK[severity] > RANK[SEVERITY_OF_BUCKET[bucket]]) return "false";
  return bucket === "break" || bucket === "sdk-break" ? "defect" : "true-not-defect";
}

export function diffFindings(json: unknown): ScoredFinding[] {
  return fromImpactJson(json).map((finding) => ({ ...finding, tool: finding.tool }));
}

export interface OasdiffRow {
  id: string;
  text?: string;
  level: number;
  operation?: string;
  operationId?: string;
  path?: string;
  section?: string;
}

const OAS_SEVERITY: Record<number, Severity> = { 3: "high", 2: "medium", 1: "info" };

/** oasdiff `changelog -f json` rows as findings of the reference tool "oasdiff". */
export function oasdiffFindings(rows: readonly OasdiffRow[]): ScoredFinding[] {
  return rows.map((row) => {
    const code = `LS-REF-OASDIFF-${row.id.toUpperCase().replace(/[^A-Z0-9]+/g, "-")}` as const;
    const operationKey = row.operation && row.path ? `${row.operation.toUpperCase()} ${row.path}` : undefined;
    const anchors = [`text:${row.text ?? ""}`, ...(row.section ? [`section:${row.section}`] : [])];
    const base = { code, kind: row.id, blame: "spec" as const, subject: "spec", ...(operationKey ? { operationKey } : {}), anchors };
    return { ...base, tool: "oasdiff" as const, severity: OAS_SEVERITY[row.level] ?? "info", evidenceClass: "declared" as const, fingerprint: fingerprint(base) };
  });
}
