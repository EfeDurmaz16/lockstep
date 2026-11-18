export const SDK_QUALITY_PROTOCOL = "sdk-quality-review-v1" as const;

export const SDK_QUALITY_FINDING_CATEGORIES = [
  "operation-design",
  "request-types",
  "response-types",
  "errors",
  "pagination",
  "documentation",
  "agent-usability",
  "runtime-safety",
] as const;

export const SDK_QUALITY_SEVERITIES = ["blocker", "major", "minor", "note"] as const;
export const SDK_QUALITY_ROLES = ["critic", "adversary"] as const;
export const SDK_QUALITY_REVIEW_AXES = [
  "operation-input-ergonomics",
  "typed-streaming-events",
  "auth-provider-lifecycle",
  "granular-timeouts",
  "parameter-error-docstrings",
  "runtime-ci-matrix",
  "ir-diff-semver",
] as const;

export type SdkQualityFindingCategory = (typeof SDK_QUALITY_FINDING_CATEGORIES)[number];
export type SdkQualitySeverity = (typeof SDK_QUALITY_SEVERITIES)[number];
export type SdkQualityRole = (typeof SDK_QUALITY_ROLES)[number];
export type SdkQualityReviewAxis = (typeof SDK_QUALITY_REVIEW_AXES)[number];

export interface SdkQualityEvidence {
  path: string;
  lineStart: number;
  lineEnd: number;
  snippet: string;
  sha256: string;
}

export interface SdkQualityFinding {
  findingId: string;
  operationId: string;
  targetSide: "A" | "B";
  axis: SdkQualityReviewAxis;
  category: SdkQualityFindingCategory;
  severity: SdkQualitySeverity;
  title: string;
  claim: string;
  consequence: string;
  recommendation: string;
  confidence: number;
  evidence: SdkQualityEvidence[];
}

export interface SdkQualityReviewRun {
  format: 1;
  protocol: typeof SDK_QUALITY_PROTOCOL;
  reviewId: string;
  runId: string;
  reviewerId: string;
  role: SdkQualityRole;
  bundleSha256: string;
  artifactTreeSha256Before: string;
  artifactTreeSha256After: string;
  proposalOnly: true;
  findings: SdkQualityFinding[];
}

export interface SdkQualityDecisionItem {
  findingId: string;
  outcome: "accepted" | "rejected" | "deferred";
  rationale: string;
}

export interface SdkQualityHumanDecision {
  format: 1;
  protocol: typeof SDK_QUALITY_PROTOCOL;
  reviewId: string;
  authority: "human";
  decidedBy: string;
  decidedAt: string;
  criticRunId: string;
  adversaryRunId: string;
  decisions: SdkQualityDecisionItem[];
}

export interface SdkQualityArtifactProvenance {
  artifactId: string;
  kind: "published-sdk" | "generated-sdk" | "handwritten-sdk";
  language: string;
  version: string;
  source: string;
  artifactSha256: string;
}

export interface SdkQualitySpecEvidence {
  source: string;
  sha256: string;
}

interface SdkQualityProvenanceBase {
  format: 1;
  pairId: string;
  snapshotDate: string;
  left: SdkQualityArtifactProvenance;
  right: SdkQualityArtifactProvenance;
  commonOperations: string[];
  limitations: string[];
}

export interface SdkQualitySameSpecProvenance extends SdkQualityProvenanceBase {
  relation: "same-spec";
  spec: SdkQualitySpecEvidence;
  leftSpecSha256: string;
  rightSpecSha256: string;
}

export interface SdkQualitySameApiProvenance extends SdkQualityProvenanceBase {
  relation: "same-api";
  apiId: string;
  apiEvidence: SdkQualitySpecEvidence;
}

export type SdkQualityPairProvenance = SdkQualitySameSpecProvenance | SdkQualitySameApiProvenance;

const SHA256 = /^[a-f0-9]{64}$/;
const SAFE_ID = /^[a-z0-9][a-z0-9._-]{2,127}$/;
const OPERATION_REF = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/;
const HTTP_OPERATION = /^(DELETE|GET|HEAD|OPTIONS|PATCH|POST|PUT) \/\S+$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/i,
  /\bBearer\s+[A-Za-z0-9._~+/-]{12,}={0,2}\b/i,
  /\b(?:sk|rk|pk|pat|oat)_(?:live|test|prod)?_?[A-Za-z0-9_-]{12,}\b/i,
  /\bgh[opusr]_[A-Za-z0-9]{20,}\b/i,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
  /https?:\/\/[^\s/@:]+:[^\s/@]+@/i,
  /(?:api[_-]?key|access[_-]?token|client[_-]?secret|password|private[_-]?key)\s*[=:]\s*["'][^"'\n]{8,}["']/i,
];

function fail(label: string, message: string): never {
  throw new Error(`${label} ${message}`);
}

function objectValue(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(label, "must be an object");
  return value as Record<string, unknown>;
}

function exactKeys(record: Record<string, unknown>, keys: readonly string[], label: string): void {
  const allowed = new Set(keys);
  const unknown = Object.keys(record).filter((key) => !allowed.has(key)).sort();
  const missing = keys.filter((key) => !(key in record));
  if (unknown.length) fail(label, `contains unknown fields: ${unknown.join(", ")}`);
  if (missing.length) fail(label, `is missing fields: ${missing.join(", ")}`);
}

function stringValue(value: unknown, label: string, max = 2_000): string {
  if (typeof value !== "string" || value.length === 0) fail(label, "must be a non-empty string");
  if (value.length > max) fail(label, `must be at most ${max} characters`);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) fail(label, "contains control characters");
  return value;
}

function literalValue<T extends string>(value: unknown, values: readonly T[], label: string): T {
  if (typeof value !== "string" || !values.includes(value as T)) {
    fail(label, `must be one of ${values.join(", ")}`);
  }
  return value as T;
}

function shaValue(value: unknown, label: string): string {
  const result = stringValue(value, label, 64);
  if (!SHA256.test(result)) fail(label, "must be a lowercase SHA-256");
  return result;
}

function idValue(value: unknown, label: string): string {
  const result = stringValue(value, label, 128);
  if (!SAFE_ID.test(result)) fail(label, "must be a stable lowercase identifier");
  return result;
}

function operationRefValue(value: unknown, label: string): string {
  const result = stringValue(value, label, 256);
  if (!OPERATION_REF.test(result) || result.includes("..") || result.includes("//")) {
    fail(label, "must be a portable operation reference");
  }
  return result;
}

function integerValue(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) fail(label, "must be a positive integer");
  return value as number;
}

function relativeEvidencePath(value: unknown, label: string): string {
  const result = stringValue(value, label, 300);
  if (result.startsWith("/") || /^[A-Za-z]:[\\/]/.test(result) || result.includes("\\")) {
    fail(label, "must be a portable relative path");
  }
  if (result.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) {
    fail(label, "contains traversal or empty segments");
  }
  if (!/^sources\/[ab]\/[a-z0-9][a-z0-9._-]*\.txt$/.test(result)) {
    fail(label, "must name a blinded source file");
  }
  return result;
}

function stringArray(value: unknown, label: string, maxItems: number): string[] {
  if (!Array.isArray(value) || value.length > maxItems) fail(label, `must be an array with at most ${maxItems} items`);
  return value.map((item, index) => stringValue(item, `${label}[${index}]`));
}

export function assertSdkQualitySafeText(value: string, label = "review text"): void {
  for (const pattern of SECRET_PATTERNS) {
    if (pattern.test(value)) fail(label, "contains secret-like material");
  }
}

function rejectPatch(value: string, label: string): void {
  if (/^diff --git /m.test(value) || /^@@ .* @@/m.test(value) || /^\*\*\* (?:Begin|Update|Add|Delete) File:/m.test(value)) {
    fail(label, "must propose a finding, not a patch");
  }
}

export function parseSdkQualityEvidence(raw: unknown, label = "evidence"): SdkQualityEvidence {
  const record = objectValue(raw, label);
  exactKeys(record, ["path", "lineStart", "lineEnd", "snippet", "sha256"], label);
  const lineStart = integerValue(record.lineStart, `${label}.lineStart`);
  const lineEnd = integerValue(record.lineEnd, `${label}.lineEnd`);
  if (lineEnd < lineStart) fail(`${label}.lineEnd`, "must not precede lineStart");
  if (lineEnd - lineStart > 80) fail(label, "must cover at most 81 lines");
  const snippet = stringValue(record.snippet, `${label}.snippet`, 12_000);
  assertSdkQualitySafeText(snippet, `${label}.snippet`);
  return {
    path: relativeEvidencePath(record.path, `${label}.path`),
    lineStart,
    lineEnd,
    snippet,
    sha256: shaValue(record.sha256, `${label}.sha256`),
  };
}

export function parseSdkQualityFinding(raw: unknown, label = "finding"): SdkQualityFinding {
  const record = objectValue(raw, label);
  exactKeys(record, [
    "findingId",
    "operationId",
    "targetSide",
    "axis",
    "category",
    "severity",
    "title",
    "claim",
    "consequence",
    "recommendation",
    "confidence",
    "evidence",
  ], label);
  const evidenceRaw = record.evidence;
  if (!Array.isArray(evidenceRaw) || evidenceRaw.length < 1 || evidenceRaw.length > 8) {
    fail(`${label}.evidence`, "must contain between 1 and 8 entries");
  }
  const title = stringValue(record.title, `${label}.title`, 160);
  const claim = stringValue(record.claim, `${label}.claim`, 2_000);
  const consequence = stringValue(record.consequence, `${label}.consequence`, 2_000);
  const recommendation = stringValue(record.recommendation, `${label}.recommendation`, 2_000);
  for (const [field, text] of [["title", title], ["claim", claim], ["consequence", consequence], ["recommendation", recommendation]] as const) {
    assertSdkQualitySafeText(text, `${label}.${field}`);
    rejectPatch(text, `${label}.${field}`);
  }
  if (typeof record.confidence !== "number" || !Number.isFinite(record.confidence) || record.confidence < 0 || record.confidence > 1) {
    fail(`${label}.confidence`, "must be a number from 0 through 1");
  }
  const targetSide = literalValue(record.targetSide, ["A", "B"] as const, `${label}.targetSide`);
  const evidence = evidenceRaw.map((item, index) => parseSdkQualityEvidence(item, `${label}.evidence[${index}]`));
  const targetPrefix = `sources/${targetSide.toLowerCase()}/`;
  if (!evidence.some((item) => item.path.startsWith(targetPrefix))) {
    fail(`${label}.evidence`, `must cite target side ${targetSide}`);
  }
  return {
    findingId: idValue(record.findingId, `${label}.findingId`),
    operationId: operationRefValue(record.operationId, `${label}.operationId`),
    targetSide,
    axis: literalValue(record.axis, SDK_QUALITY_REVIEW_AXES, `${label}.axis`),
    category: literalValue(record.category, SDK_QUALITY_FINDING_CATEGORIES, `${label}.category`),
    severity: literalValue(record.severity, SDK_QUALITY_SEVERITIES, `${label}.severity`),
    title,
    claim,
    consequence,
    recommendation,
    confidence: record.confidence,
    evidence,
  };
}

export function parseSdkQualityReviewRun(raw: unknown): SdkQualityReviewRun {
  const label = "SDK quality review run";
  const record = objectValue(raw, label);
  exactKeys(record, [
    "format",
    "protocol",
    "reviewId",
    "runId",
    "reviewerId",
    "role",
    "bundleSha256",
    "artifactTreeSha256Before",
    "artifactTreeSha256After",
    "proposalOnly",
    "findings",
  ], label);
  if (record.format !== 1) fail(`${label}.format`, "must be 1");
  if (record.protocol !== SDK_QUALITY_PROTOCOL) fail(`${label}.protocol`, `must be ${SDK_QUALITY_PROTOCOL}`);
  if (record.proposalOnly !== true) fail(`${label}.proposalOnly`, "must be true");
  if (!Array.isArray(record.findings) || record.findings.length > 100) {
    fail(`${label}.findings`, "must be an array with at most 100 entries");
  }
  const before = shaValue(record.artifactTreeSha256Before, `${label}.artifactTreeSha256Before`);
  const after = shaValue(record.artifactTreeSha256After, `${label}.artifactTreeSha256After`);
  if (before !== after) fail(label, "cannot change the generated artifact tree");
  const findings = record.findings.map((item, index) => parseSdkQualityFinding(item, `${label}.findings[${index}]`));
  if (new Set(findings.map((finding) => finding.findingId)).size !== findings.length) {
    fail(`${label}.findings`, "contains duplicate finding IDs");
  }
  return {
    format: 1,
    protocol: SDK_QUALITY_PROTOCOL,
    reviewId: idValue(record.reviewId, `${label}.reviewId`),
    runId: idValue(record.runId, `${label}.runId`),
    reviewerId: idValue(record.reviewerId, `${label}.reviewerId`),
    role: literalValue(record.role, SDK_QUALITY_ROLES, `${label}.role`),
    bundleSha256: shaValue(record.bundleSha256, `${label}.bundleSha256`),
    artifactTreeSha256Before: before,
    artifactTreeSha256After: after,
    proposalOnly: true,
    findings,
  };
}

function parseDecisionItem(raw: unknown, label: string): SdkQualityDecisionItem {
  const record = objectValue(raw, label);
  exactKeys(record, ["findingId", "outcome", "rationale"], label);
  const rationale = stringValue(record.rationale, `${label}.rationale`, 2_000);
  assertSdkQualitySafeText(rationale, `${label}.rationale`);
  return {
    findingId: idValue(record.findingId, `${label}.findingId`),
    outcome: literalValue(record.outcome, ["accepted", "rejected", "deferred"] as const, `${label}.outcome`),
    rationale,
  };
}

export function parseSdkQualityHumanDecision(raw: unknown): SdkQualityHumanDecision {
  const label = "SDK quality human decision";
  const record = objectValue(raw, label);
  exactKeys(record, [
    "format",
    "protocol",
    "reviewId",
    "authority",
    "decidedBy",
    "decidedAt",
    "criticRunId",
    "adversaryRunId",
    "decisions",
  ], label);
  if (record.format !== 1) fail(`${label}.format`, "must be 1");
  if (record.protocol !== SDK_QUALITY_PROTOCOL) fail(`${label}.protocol`, `must be ${SDK_QUALITY_PROTOCOL}`);
  if (record.authority !== "human") fail(`${label}.authority`, "must be human");
  const decidedAt = stringValue(record.decidedAt, `${label}.decidedAt`, 30);
  if (!ISO_TIMESTAMP.test(decidedAt) || Number.isNaN(Date.parse(decidedAt))) {
    fail(`${label}.decidedAt`, "must be an ISO UTC timestamp");
  }
  if (!Array.isArray(record.decisions) || record.decisions.length > 200) {
    fail(`${label}.decisions`, "must be an array with at most 200 entries");
  }
  const decisions = record.decisions.map((item, index) => parseDecisionItem(item, `${label}.decisions[${index}]`));
  if (new Set(decisions.map((item) => item.findingId)).size !== decisions.length) {
    fail(`${label}.decisions`, "contains duplicate finding IDs");
  }
  return {
    format: 1,
    protocol: SDK_QUALITY_PROTOCOL,
    reviewId: idValue(record.reviewId, `${label}.reviewId`),
    authority: "human",
    decidedBy: stringValue(record.decidedBy, `${label}.decidedBy`, 200),
    decidedAt,
    criticRunId: idValue(record.criticRunId, `${label}.criticRunId`),
    adversaryRunId: idValue(record.adversaryRunId, `${label}.adversaryRunId`),
    decisions,
  };
}

function parseArtifact(raw: unknown, label: string): SdkQualityArtifactProvenance {
  const record = objectValue(raw, label);
  exactKeys(record, ["artifactId", "kind", "language", "version", "source", "artifactSha256"], label);
  const source = stringValue(record.source, `${label}.source`, 1_000);
  assertSdkQualitySafeText(source, `${label}.source`);
  return {
    artifactId: idValue(record.artifactId, `${label}.artifactId`),
    kind: literalValue(record.kind, ["published-sdk", "generated-sdk", "handwritten-sdk"] as const, `${label}.kind`),
    language: stringValue(record.language, `${label}.language`, 50),
    version: stringValue(record.version, `${label}.version`, 100),
    source,
    artifactSha256: shaValue(record.artifactSha256, `${label}.artifactSha256`),
  };
}

function parseSpecEvidence(raw: unknown, label: string): SdkQualitySpecEvidence {
  const record = objectValue(raw, label);
  exactKeys(record, ["source", "sha256"], label);
  const source = stringValue(record.source, `${label}.source`, 1_000);
  assertSdkQualitySafeText(source, `${label}.source`);
  return {
    source,
    sha256: shaValue(record.sha256, `${label}.sha256`),
  };
}

function provenanceBase(record: Record<string, unknown>, label: string): SdkQualityProvenanceBase {
  const snapshotDate = stringValue(record.snapshotDate, `${label}.snapshotDate`, 10);
  const parsedDate = new Date(`${snapshotDate}T00:00:00Z`);
  if (!ISO_DATE.test(snapshotDate) || Number.isNaN(parsedDate.getTime()) || !parsedDate.toISOString().startsWith(snapshotDate)) {
    fail(`${label}.snapshotDate`, "must be a real YYYY-MM-DD date");
  }
  const commonOperations = stringArray(record.commonOperations, `${label}.commonOperations`, 10_000);
  if (!commonOperations.length) fail(`${label}.commonOperations`, "must not be empty");
  if (!commonOperations.every((operation) => HTTP_OPERATION.test(operation))) {
    fail(`${label}.commonOperations`, "must contain normalized HTTP method and path keys");
  }
  const sorted = [...commonOperations].sort();
  if (new Set(commonOperations).size !== commonOperations.length || JSON.stringify(sorted) !== JSON.stringify(commonOperations)) {
    fail(`${label}.commonOperations`, "must be unique and sorted");
  }
  const limitations = stringArray(record.limitations, `${label}.limitations`, 100);
  for (const [index, limitation] of limitations.entries()) {
    assertSdkQualitySafeText(limitation, `${label}.limitations[${index}]`);
  }
  return {
    format: 1,
    pairId: idValue(record.pairId, `${label}.pairId`),
    snapshotDate,
    left: parseArtifact(record.left, `${label}.left`),
    right: parseArtifact(record.right, `${label}.right`),
    commonOperations,
    limitations,
  };
}

export function parseSdkQualityPairProvenance(raw: unknown): SdkQualityPairProvenance {
  const label = "SDK quality pair provenance";
  const record = objectValue(raw, label);
  const relation = literalValue(record.relation, ["same-spec", "same-api"] as const, `${label}.relation`);
  const sharedKeys = ["format", "relation", "pairId", "snapshotDate", "left", "right", "commonOperations", "limitations"];
  if (relation === "same-spec") {
    exactKeys(record, [...sharedKeys, "spec", "leftSpecSha256", "rightSpecSha256"], label);
    if (record.format !== 1) fail(`${label}.format`, "must be 1");
    const base = provenanceBase(record, label);
    const spec = parseSpecEvidence(record.spec, `${label}.spec`);
    const leftSpecSha256 = shaValue(record.leftSpecSha256, `${label}.leftSpecSha256`);
    const rightSpecSha256 = shaValue(record.rightSpecSha256, `${label}.rightSpecSha256`);
    if (leftSpecSha256 !== spec.sha256 || rightSpecSha256 !== spec.sha256) {
      fail(label, "cannot claim same-spec when either side has a different spec hash");
    }
    return { ...base, relation, spec, leftSpecSha256, rightSpecSha256 };
  }
  exactKeys(record, [...sharedKeys, "apiId", "apiEvidence"], label);
  if (record.format !== 1) fail(`${label}.format`, "must be 1");
  const base = provenanceBase(record, label);
  return {
    ...base,
    relation,
    apiId: idValue(record.apiId, `${label}.apiId`),
    apiEvidence: parseSpecEvidence(record.apiEvidence, `${label}.apiEvidence`),
  };
}
