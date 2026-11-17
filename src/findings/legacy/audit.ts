// Read-only adapter: `lockstep audit` report.json (AuditResult findings) to kernel findings.
// PR 5 deletes this when audit emits Finding directly (bench/data/kernel-debt.json).
import type { AuditFinding } from "../../audit.js";
import type { Blame, Confidence, Finding, Severity } from "../types.js";
import { makeFinding } from "../fingerprint.js";
import { asArray, asObject, codePart, sentence, str } from "./read.js";

const BLAME: Record<AuditFinding["class"], Blame> = { client: "sdk", spec: "spec", harness: "lockstep" };

export function auditSeverity(value: unknown): Severity {
  return value === "critical" || value === "high" || value === "medium" || value === "low" ? value : "info";
}

function confidence(value: unknown): Confidence {
  return value === "high" || value === "medium" || value === "low" ? value : "medium";
}

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "client";
}

/** AuditResult.findings, as `lockstep audit` writes them to <out>/report.json. */
export function fromAuditJson(json: unknown): Finding[] {
  const doc = asObject(json, "audit report");
  return asArray(doc.findings, "audit report findings").map((value, index) => {
    const row = asObject(value, `audit finding ${index}`) as Partial<AuditFinding> & Record<string, unknown>;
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
