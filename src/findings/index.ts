export {
  BLAMES,
  CONFIDENCES,
  SEVERITIES,
  TOOLS,
  type Blame,
  type Confidence,
  type Evidence,
  type EvidenceClass,
  type Finding,
  type FindingCode,
  type Fix,
  type Repro,
  type Severity,
  type Tool,
} from "./types.js";
export { fingerprint, isFinding, makeFinding } from "./fingerprint.js";
export { EVIDENCE_CLASSES, evidenceLocation, isEvidenceClass, weakestClass } from "./evidence.js";
export { loadPrecision, precisionFor, type PrecisionCell, type PrecisionTable } from "./precision.js";
