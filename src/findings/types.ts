/** The commands that produce findings. */
export type Tool =
  | "check"
  | "verify"
  | "diff"
  | "pr-check"
  | "bump"
  | "audit"
  | "adapt"
  | "fleet"
  | "routes"
  | "recover"
  | "docs-check"
  | "trust"
  | "sync"
  | "org"
  | "migrate"
  | "audit-surface"
  | "triangulate"
  | "parity";

/** Which artifact is wrong. "input" means we were given too little to judge; "standin" is our own reference server. */
export type Blame = "spec" | "sdk" | "docs" | "api" | "cli" | "mcp" | "input" | "standin" | "lockstep" | "ambiguous";
export type Severity = "critical" | "high" | "medium" | "low" | "info";
export type Confidence = "certain" | "high" | "medium" | "low";

/** How a finding was observed. Ordered strongest first in EVIDENCE_CLASSES. */
export type EvidenceClass =
  | "executed-wire" // a request or response recorded on a real socket
  | "executed-result" // code was run and its value compared
  | "compiled" // a compiler or type checker said so
  | "artifact-diff" // two generated or published artifacts differ byte for byte
  | "registry-fact" // a package registry or manifest states it
  | "static-resolved" // read from source with the value followed to its origin
  | "absence-proof" // the whole readable source was searched and the thing is not there, with read coverage stated
  | "static-lexical" // matched a pattern in source text
  | "declared" // a document says so
  | "inferred";

export interface Evidence {
  class: EvidenceClass;
  /** Which artifact: "spec", "sdk:python", "docs", "api", "kit:cli", ... */
  source: string;
  /** Path inside the artifact, or a URL. */
  file?: string;
  line?: number;
  anchor?: string;
  /** Exchange.seq when class is executed-wire. */
  exchange?: number;
  /** At most 240 characters, secrets already redacted. */
  excerpt?: string;
}

export interface Repro {
  command?: string;
  curl?: string;
  snippet?: string;
  seed?: number;
}

export interface Fix {
  summary: string;
  command?: string;
  edit?: { file: string; start: number; end: number; text: string };
}

/** "LS-<AREA>-<NAME>", for example "LS-FLEET-VERB-DRIFT". Upper case letters, digits and dashes. */
export type FindingCode = `LS-${string}`;

export interface Finding {
  code: FindingCode;
  tool: Tool;
  /** The producing tool's own sub-kind ("missing-in-sdk", "invalid-enum"). Stable; part of the fingerprint. */
  kind: string;
  /** One sentence a buyer can check. */
  claim: string;
  blame: Blame;
  /** The artifact the finding is about, without a version: "sdk:python", "docs", "kit:mcp-server". */
  subject: string;
  /** OperationKey ("GET /v1/orders/{id}"). */
  operationKey?: string;
  evidence: Evidence[];
  /** The weakest class among `evidence`. */
  evidenceClass: EvidenceClass;
  severity: Severity;
  confidence: Confidence;
  fingerprint: string;
  repro?: Repro;
  fix?: Fix;
  /** Extra stable discriminators that went into the fingerprint (field path, parameter name). */
  anchors?: string[];
}

export const TOOLS: readonly Tool[] = [
  "check",
  "verify",
  "diff",
  "pr-check",
  "bump",
  "audit",
  "adapt",
  "fleet",
  "routes",
  "recover",
  "docs-check",
  "trust",
  "sync",
  "org",
  "migrate",
  "audit-surface",
  "triangulate",
  "parity",
];
export const BLAMES: readonly Blame[] = ["spec", "sdk", "docs", "api", "cli", "mcp", "input", "standin", "lockstep", "ambiguous"];
export const SEVERITIES: readonly Severity[] = ["critical", "high", "medium", "low", "info"];
export const CONFIDENCES: readonly Confidence[] = ["certain", "high", "medium", "low"];
