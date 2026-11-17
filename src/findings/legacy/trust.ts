// Read-only adapter: `lockstep trust` report.json (TrustReport findings) to kernel findings.
// spec-wire and auth-class findings both set the spec against the live API, so neither
// side is blamed. PR 5 deletes this (bench/data/kernel-debt.json).
import type { TrustFinding, TrustReport } from "../../trust.js";
import type { Finding } from "../types.js";
import { makeFinding } from "../fingerprint.js";
import { asArray, asObject, codePart, sentence, str } from "./read.js";
import { auditSeverity } from "./audit.js";

export function fromTrustJson(json: unknown): Finding[] {
  const doc = asObject(json, "trust report") as Partial<TrustReport> & Record<string, unknown>;
  const probes = new Map<string, string>();
  for (const value of Array.isArray(doc.probed) ? doc.probed : []) {
    const probe = asObject(value, "trust probe");
    const id = str(probe.operationId);
    const method = str(probe.method);
    const path = str(probe.path);
    if (id && method && path) probes.set(id, `${method.toUpperCase()} ${path}`);
  }
  return asArray(doc.findings, "trust findings").map((value, index) => {
    const row = asObject(value, `trust finding ${index}`) as Partial<TrustFinding> & Record<string, unknown>;
    const kind = str(row.kind) ?? "spec-wire";
    const step = str(row.step) ?? "unknown";
    const cause = str(row.cause) ?? "";
    let operationKey = probes.get(step);
    const anchors = [`op:${step}`];
    if (kind === "spec-wire") {
      // "spec: $.data[0].total: expected integer, observed string": the field is the discriminator.
      const field = /^[a-z-]+: (\$[^:\s]*):/.exec(cause)?.[1];
      if (field) anchors.push(`field:${field}`);
    } else if (kind === "auth-class") {
      const outlier = row.outlier && typeof row.outlier === "object" ? asObject(row.outlier, "trust outlier") : undefined;
      if (outlier) operationKey = probes.get(str(outlier.operationId) ?? "") ?? operationKey;
      const authClass = row.class && typeof row.class === "object" ? asObject(row.class, "trust auth class") : undefined;
      if (authClass && str(authClass.rule)) anchors.push(`rule:${str(authClass.rule)}`);
    }
    return makeFinding({
      code: `LS-TRUST-${codePart(kind)}`,
      tool: "trust",
      kind,
      claim: sentence(`${step}: the spec and the live API disagree`, cause),
      blame: "ambiguous",
      subject: "api",
      ...(operationKey ? { operationKey } : {}),
      evidence: [{ class: "executed-wire", source: "api", ...(cause ? { excerpt: cause } : {}) }],
      severity: auditSeverity(row.severity),
      confidence: "high",
      anchors,
    });
  });
}
