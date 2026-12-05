// Read-only adapter: `lockstep diff --json`, `pr-check --json` and `bump --json` to kernel findings.
// Those commands now print a ChangeSet (src/change/changeset.ts), whose `findings` array already holds
// every cause and surface change as a kernel Finding: it is returned as it is. The legacy documents
// (an ImpactReport, or pr-check's wrapper with its `report`) are still read, for recorded outputs.
import type { Evidence, Finding, Severity, Tool } from "../types.js";
import { isFinding, makeFinding } from "../fingerprint.js";
import { asArray, asObject, asOperationKey, codePart, num, sentence, str } from "./read.js";

/** The fields of a recorded legacy change this adapter reads (the old src/impact.ts Change, retired by PR 8). */
interface LegacyChange { id: string; kind: string; category: string; path: string; operationId?: string; before?: unknown; after?: unknown; observed?: boolean }
interface LegacyReport { changes: LegacyChange[] }

const SEVERITY: Record<string, Severity> = { breaking: "high", warning: "medium", safe: "info" };

function describe(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

export function fromImpactJson(json: unknown): Finding[] {
  const doc = asObject(json, "diff or pr-check --json output");
  // The ChangeSet's format string (src/change/model.ts CHANGESET_FORMAT), spelled here: the kernel imports no change module.
  const changeSet = typeof doc.format === "string" && doc.format.startsWith("lockstep.changeset/");
  // pr-check with no base prints its verdict and an empty findings array, no legacy changes.
  if (changeSet || (Array.isArray(doc.findings) && doc.changes === undefined && doc.report === undefined)) {
    return asArray(doc.findings, "ChangeSet findings").map((value, index) => {
      if (!isFinding(value)) throw new Error(`ChangeSet finding ${index} is not a kernel Finding`);
      return value;
    });
  }
  // pr-check wraps the impact report; diff prints it bare.
  const wrapped = doc.report && typeof doc.report === "object" && !Array.isArray(doc.changes);
  const tool: Tool = wrapped ? "pr-check" : "diff";
  const report = (wrapped ? asObject(doc.report, "pr-check report") : doc) as Partial<LegacyReport> & Record<string, unknown>;
  const lines = wrapped && doc.lines && typeof doc.lines === "object" ? (doc.lines as Record<string, unknown>) : {};
  const specPath = wrapped ? str(doc.specPath) : undefined;
  return asArray(report.changes, `${tool} changes`).map((value, index) => {
    const change = asObject(value, `${tool} change ${index}`) as Partial<LegacyChange> & Record<string, unknown>;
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
