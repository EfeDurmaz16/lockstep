// Read-only adapter: `lockstep audit` report.json to kernel findings.
// lockstep.audit/v2 (audit on the evidence engine) already writes kernel findings: each one is
// returned as it is, after it is checked to be a Finding. A report of audit before the engine
// holds rows of its own shape; those are kept readable for recorded outputs and labels.
import type { Blame, Confidence, Finding, Severity } from "../types.js";
import { isFinding, makeFinding } from "../fingerprint.js";
import { asArray, asObject, codePart, sentence, str } from "./read.js";

/** One finding of an audit report written before the engine. Local: the module that wrote it is gone. */
interface OldAuditFinding {
  id: string;
  title: string;
  severity: string;
  class: "client" | "spec" | "harness";
  client: string;
  clientId?: string;
  step: string;
  stepId?: string;
  operationId?: string;
  cause: string;
  reproduce: string;
  confidence: string;
  difference?: { kind: string; path?: string };
}

const BLAME: Record<OldAuditFinding["class"], Blame> = { client: "sdk", spec: "spec", harness: "lockstep" };

export function auditSeverity(value: unknown): Severity {
  return value === "critical" || value === "high" || value === "medium" || value === "low" ? value : "info";
}

function confidence(value: unknown): Confidence {
  return value === "high" || value === "medium" || value === "low" ? value : "medium";
}

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "client";
}

/** The findings of <out>/report.json, as `lockstep audit` writes them. */
export function fromAuditJson(json: unknown): Finding[] {
  const doc = asObject(json, "audit report");
  return asArray(doc.findings, "audit report findings").map((value, index) => {
    if (isFinding(value)) return value;
    if (doc.schema === "lockstep.audit/v2") throw new Error(`audit report: findings[${index}] is not a kernel finding`);
    const row = asObject(value, `audit finding ${index}`) as Partial<OldAuditFinding> & Record<string, unknown>;
    const findingClass = row.class === "spec" || row.class === "harness" ? row.class : "client";
    const blame = BLAME[findingClass];
    const difference = row.difference && typeof row.difference === "object" ? row.difference : undefined;
    const kind = difference?.kind ?? findingClass;
    const client = str(row.clientId) ?? slug(str(row.client) ?? "client");
    const subject = blame === "sdk" ? `sdk:${client}` : blame === "spec" ? "spec" : "lockstep:harness";
    const anchors = [`op:${str(row.operationId) ?? str(row.stepId) ?? str(row.step) ?? "unknown"}`];
    if (difference?.path) anchors.push(`at:${difference.path}`);
    return makeFinding({
      code: `LS-AUDIT-${codePart(findingClass)}`,
      tool: "audit",
      kind,
      claim: sentence(str(row.title), str(row.cause)) || `Audit finding ${str(row.id) ?? index}.`,
      blame,
      subject,
      evidence: [
        {
          class: "executed-wire",
          source: subject,
          ...(difference?.path ? { anchor: difference.path } : {}),
          ...(str(row.cause) ? { excerpt: str(row.cause) } : {}),
        },
      ],
      severity: auditSeverity(row.severity),
      confidence: confidence(row.confidence),
      anchors,
      ...(str(row.reproduce) ? { repro: { command: str(row.reproduce) } } : {}),
    });
  });
}
