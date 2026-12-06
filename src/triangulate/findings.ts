// A disagreement as a kernel Finding (design PR 9 section 3.2). Blame comes from the verdict, never from a
// default: two voices or a tie give blame "ambiguous", subject "api-contract", and the claim text names both
// sides and no stale one.
import { EVIDENCE_CLASSES } from "../findings/evidence.js";
import { makeFinding } from "../findings/fingerprint.js";
import type { Evidence, Finding, FindingCode, Severity } from "../findings/types.js";
import { blameKind, type Disagreement, type Voice } from "./blame.js";

/** The subject of a finding that blames no artifact: the contract the artifacts disagree about. */
export const UNBLAMED_SUBJECT = "api-contract";

function rank(evidence: Evidence): number {
  return EVIDENCE_CLASSES.indexOf(evidence.class);
}

/** The voice's strongest piece of evidence, so a finding carries one row per voice. */
function evidenceOf(voice: Voice): Evidence {
  const rows = voice.claims.map((claim) => claim.evidence);
  return rows.reduce((best, row) => (rank(row) < rank(best) ? row : best), rows[0] as Evidence);
}

/**
 * Severity when the caller sets none: medium when an artifact is blamed, low when nothing is. A finding that
 * rests on static evidence is never above medium (design decision 7); the docs pipeline's capSeverity applies
 * its own caps on top.
 */
function defaultSeverity(disagreement: Disagreement): Severity {
  return disagreement.verdict.blamed.length > 0 ? "medium" : "low";
}

/** code "LS-TRI-<ASPECT>", kind "<aspect>-disagreement", subject: the first blamed artifact without its label
 *  ("sdk:python" style) or "api-contract" when nothing is blamed. anchors: aspect name, and the sorted artifact kinds.
 *  One Evidence per voice. evidenceClass is the weakest among the voices (kernel rule). */
export function disagreementToFinding(disagreement: Disagreement, context: { tool: Finding["tool"]; severity?: Finding["severity"] }): Finding {
  const { key, verdict, voices } = disagreement;
  const code = `LS-TRI-${key.aspect.toUpperCase()}` as FindingCode;
  const kinds = [...new Set(voices.flatMap((voice) => voice.artifacts.map(blameKind)))].sort();
  return makeFinding({
    code,
    tool: context.tool,
    kind: `${key.aspect}-disagreement`,
    claim: verdict.why,
    blame: verdict.blame,
    subject: verdict.blamed[0] ?? UNBLAMED_SUBJECT,
    operationKey: key.operation,
    evidence: voices.map(evidenceOf),
    severity: context.severity ?? defaultSeverity(disagreement),
    confidence: verdict.confidence,
    anchors: [...(key.name ? [key.name] : []), ...kinds],
  });
}
