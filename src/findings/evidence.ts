import type { Evidence, EvidenceClass } from "./types.js";

/** Strongest first. The order is the contract: weakestClass() and precision cells depend on it. */
export const EVIDENCE_CLASSES: readonly EvidenceClass[] = [
  "executed-wire",
  "executed-result",
  "compiled",
  "artifact-diff",
  "registry-fact",
  "static-resolved",
  "absence-proof",
  "static-lexical",
  "declared",
  "inferred",
];

export function isEvidenceClass(value: unknown): value is EvidenceClass {
  return typeof value === "string" && (EVIDENCE_CLASSES as readonly string[]).includes(value);
}

/** The weakest class in the list. A finding with no evidence at all is "inferred". */
export function weakestClass(classes: readonly EvidenceClass[]): EvidenceClass {
  let weakest = -1;
  for (const value of classes) {
    const rank = EVIDENCE_CLASSES.indexOf(value);
    if (rank === -1) throw new Error(`unknown evidence class ${String(value)}`);
    if (rank > weakest) weakest = rank;
  }
  return weakest === -1 ? "inferred" : (EVIDENCE_CLASSES[weakest] as EvidenceClass);
}

/** "file:line#anchor", with whichever parts are present. "" when none are. */
export function evidenceLocation(evidence: Pick<Evidence, "file" | "line" | "anchor">): string {
  let out = evidence.file ?? "";
  if (evidence.line !== undefined) out += out ? `:${evidence.line}` : `line ${evidence.line}`;
  if (evidence.anchor) out += `#${evidence.anchor}`;
  return out;
}
