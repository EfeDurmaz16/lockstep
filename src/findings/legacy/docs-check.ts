// Read-only adapter: `lockstep docs-check --json` to kernel findings. A v2 report (schema
// lockstep.docs-check/v2) already carries kernel findings in `findings`, which pass through. A v1 report
// file (example findings and prose findings) is still converted, so recorded v1 files stay readable.
import type { EvidenceClass, Finding } from "../types.js";
import { isFinding, makeFinding } from "../fingerprint.js";
import { asArray, asObject, asOperationKey, codePart, num, sentence, str } from "./read.js";

function convert(value: unknown, where: string): Finding {
  const row = asObject(value, where);
  const kind = str(row.kind) ?? "unknown";
  // A docs example the reference server rejected was executed; every other kind was read from text.
  const evidenceClass: EvidenceClass = kind === "execution-rejected" ? "executed-wire" : "static-lexical";
  const operationKey = asOperationKey(str(row.operation)) ?? (kind === "unknown-endpoint" ? asOperationKey(str(row.found)) : undefined);
  const file = str(row.file);
  const anchors = [
    ...(file ? [`file:${file}`] : []),
    ...(str(row.found) !== undefined ? [`found:${str(row.found)}`] : []),
    ...(str(row.expected) !== undefined ? [`expected:${str(row.expected)}`] : []),
  ];
  return makeFinding({
    code: `LS-DOCS-${codePart(kind)}`,
    tool: "docs-check",
    kind,
    claim: sentence(str(row.message)) || `docs-check ${kind}.`,
    blame: "docs",
    subject: "docs",
    ...(operationKey ? { operationKey } : {}),
    evidence: [
      {
        class: evidenceClass,
        source: "docs",
        ...(file ? { file } : {}),
        ...(num(row.line) ? { line: num(row.line) } : {}),
        ...(str(row.found) ? { excerpt: str(row.found) } : {}),
      },
    ],
    severity: row.severity === "error" ? "medium" : "low",
    confidence: evidenceClass === "executed-wire" ? "high" : "medium",
    anchors,
  });
}

export function fromDocsCheckJson(json: unknown): Finding[] {
  const doc = asObject(json, "docs-check --json output");
  if (doc.schema === "lockstep.docs-check/v2") {
    return asArray(doc.findings ?? [], "docs-check findings").map((finding, index) => {
      if (!isFinding(finding)) throw new Error(`docs-check finding ${index} is not a kernel finding`);
      return finding;
    });
  }
  const examples = asArray(doc.examples, "docs-check examples");
  const out: Finding[] = [];
  for (const [index, value] of examples.entries()) {
    const example = asObject(value, `docs-check example ${index}`);
    for (const [at, finding] of asArray(example.findings ?? [], `docs-check example ${index} findings`).entries()) {
      out.push(convert(finding, `docs-check example ${index} finding ${at}`));
    }
  }
  for (const [index, finding] of asArray(doc.prose ?? [], "docs-check prose").entries()) out.push(convert(finding, `docs-check prose finding ${index}`));
  return out;
}
