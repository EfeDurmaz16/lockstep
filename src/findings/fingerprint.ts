import { createHash } from "node:crypto";
import { BLAMES, CONFIDENCES, SEVERITIES, TOOLS, type Finding } from "./types.js";
import { isEvidenceClass, weakestClass } from "./evidence.js";

const CODE = /^LS-[A-Z0-9]+(?:-[A-Z0-9]+)*$/;
const EXCERPT_MAX = 240;

/**
 * "lsf_" + the first 16 hex of sha256 over JSON [code, kind, blame, subject, operationKey ?? "", ...sorted anchors].
 * Never the claim text, a line number, a version or a date: rewording a claim or moving a line keeps a finding's
 * identity, so a baseline entry keeps suppressing it. Adapters build anchors from structured fields only (a
 * parameter, a field path, a phase, a route), never from message text.
 *
 * Blame is part of the identity on purpose (decided in F1, before PR 5 wires baselines): a finding whose blame
 * moves (ambiguous to sdk, spec to api) is a different claim about who must fix it, so its baseline entry and its
 * label come up for review again instead of carrying over silently.
 */
export function fingerprint(input: Pick<Finding, "code" | "kind" | "blame" | "subject" | "operationKey" | "anchors">): string {
  const anchors = [...(input.anchors ?? [])].sort();
  const material = JSON.stringify([input.code, input.kind, input.blame, input.subject, input.operationKey ?? "", ...anchors]);
  return `lsf_${createHash("sha256").update(material).digest("hex").slice(0, 16)}`;
}

/** Fills evidenceClass and fingerprint. The only constructor. Throws on a malformed code or an empty claim. */
export function makeFinding(input: Omit<Finding, "fingerprint" | "evidenceClass">): Finding {
  if (!CODE.test(input.code)) throw new Error(`finding code ${input.code} is not LS-<AREA>-<NAME> in upper case`);
  if (!input.claim.trim()) throw new Error(`finding ${input.code} has an empty claim`);
  const evidence = input.evidence.map((row) =>
    row.excerpt !== undefined && row.excerpt.length > EXCERPT_MAX ? { ...row, excerpt: `${row.excerpt.slice(0, EXCERPT_MAX - 3)}...` } : row,
  );
  const finding: Finding = {
    ...input,
    evidence,
    evidenceClass: weakestClass(evidence.map((row) => row.class)),
    fingerprint: fingerprint(input),
  };
  if (input.anchors && input.anchors.length === 0) delete finding.anchors;
  return finding;
}

export function isFinding(value: unknown): value is Finding {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.code === "string" &&
    CODE.test(row.code) &&
    typeof row.tool === "string" &&
    (TOOLS as readonly string[]).includes(row.tool) &&
    typeof row.kind === "string" &&
    typeof row.claim === "string" &&
    typeof row.blame === "string" &&
    (BLAMES as readonly string[]).includes(row.blame) &&
    typeof row.subject === "string" &&
    (row.operationKey === undefined || typeof row.operationKey === "string") &&
    Array.isArray(row.evidence) &&
    row.evidence.every((item) => item && typeof item === "object" && isEvidenceClass((item as { class?: unknown }).class) && typeof (item as { source?: unknown }).source === "string") &&
    isEvidenceClass(row.evidenceClass) &&
    typeof row.severity === "string" &&
    (SEVERITIES as readonly string[]).includes(row.severity) &&
    typeof row.confidence === "string" &&
    (CONFIDENCES as readonly string[]).includes(row.confidence) &&
    typeof row.fingerprint === "string" &&
    /^lsf_[0-9a-f]{16}$/.test(row.fingerprint) &&
    (row.anchors === undefined || (Array.isArray(row.anchors) && row.anchors.every((item) => typeof item === "string")))
  );
}
