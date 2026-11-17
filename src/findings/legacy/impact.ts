// Read-only adapter: `lockstep diff --json` (ImpactReport) and `lockstep pr-check --json`
// (its `report`) to kernel findings. Every change becomes a finding, safe ones at severity
// info. PR 8 deletes this when the change engine emits Finding (bench/data/kernel-debt.json).
import type { Change, ImpactReport } from "../../impact.js";
import type { Evidence, Finding, Severity, Tool } from "../types.js";
import { makeFinding } from "../fingerprint.js";
import { asArray, asObject, asOperationKey, codePart, num, sentence, str } from "./read.js";

const SEVERITY: Record<string, Severity> = { breaking: "high", warning: "medium", safe: "info" };

function describe(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

export function fromImpactJson(json: unknown): Finding[] {
  const doc = asObject(json, "diff or pr-check --json output");
  // pr-check wraps the impact report; diff prints it bare.
  const wrapped = doc.report && typeof doc.report === "object" && !Array.isArray(doc.changes);
  const tool: Tool = wrapped ? "pr-check" : "diff";
  const report = (wrapped ? asObject(doc.report, "pr-check report") : doc) as Partial<ImpactReport> & Record<string, unknown>;
  const lines = wrapped && doc.lines && typeof doc.lines === "object" ? (doc.lines as Record<string, unknown>) : {};
  const specPath = wrapped ? str(doc.specPath) : undefined;
  return asArray(report.changes, `${tool} changes`).map((value, index) => {
    const change = asObject(value, `${tool} change ${index}`) as Partial<Change> & Record<string, unknown>;
    const category = str(change.category) ?? "change";
    const level = str(change.kind) ?? "warning";
    const path = str(change.path) ?? "";
    const operationKey = asOperationKey(path);
    const anchors = [`at:${path}`];
    if (!operationKey && change.operationId) anchors.push(`op:${change.operationId}`);
    // Two enum changes on one field are two promises; the value tells them apart.
    if (category.startsWith("enum-")) anchors.push(`value:${describe(change.before ?? change.after)}`);
    const line = num(lines[str(change.id) ?? ""]);
    const evidence: Evidence[] = [
      { class: "declared", source: "spec", ...(specPath ? { file: specPath } : {}), ...(line ? { line } : {}), anchor: path },
    ];
    if (change.observed === true) evidence.push({ class: "executed-wire", source: "api", anchor: path });
    const before = change.before === undefined ? undefined : `was ${describe(change.before)}`;
    const after = change.after === undefined ? undefined : `now ${describe(change.after)}`;
    return makeFinding({
      code: `LS-IMPACT-${codePart(category)}`,
      tool,
      kind: category,
      claim: sentence(`${level} ${category} at ${path}`, [before, after].filter(Boolean).join(", ") || undefined),
      blame: "spec",
      subject: "spec",
      ...(operationKey ? { operationKey } : {}),
      evidence,
      severity: SEVERITY[level] ?? "medium",
      confidence: change.observed === true ? "certain" : "high",
      anchors,
    });
  });
}
