// The judged kinds of the org report (design PR 10 section 3.1): the one table that groups producer findings.
// A kernel Finding keeps the `kind` its producer chose, and frozen labels and precision cells are keyed by it;
// a judged kind is a group of producer kinds on top. A producer kind with no row here has no judged kind and is
// never shown (run.ts counts it in the limits).
import type { Finding, Severity } from "../../findings/index.js";

export type HeadlineKind =
  | "endpoint-missing-in-sdk"
  | "verb-or-path-differs"
  | "api-version-lag"
  | "generator-input-lag"
  | "surface-pins-old-sdk"
  | "docs-sample-wrong";
export type OtherKind =
  | "sdk-calls-undocumented"
  | "deprecated-still-shipped"
  | "release-lag"
  | "registry-vs-repo-mismatch"
  | "dead-package-pointer"
  | "mcp-tool-stale"
  | "types-differ"
  | "params-differ";
export type JudgedKind = HeadlineKind | OtherKind;

export interface KindRow {
  kind: JudgedKind;
  headline: boolean;
  /**
   * Which producer findings belong to this kind: by tool and by Finding.kind. First matching row wins. A member
   * with a string kind also maps a precision cell of that name (cells carry no tool); a RegExp member matches
   * findings only, and only together with its tool.
   */
  members: ReadonlyArray<{ tool?: Finding["tool"]; kind: string | RegExp }>;
  /** fact: checked by opening two links, gated by PR 2's 98 percent fact gate, never by the ledger.
   *  finding: a judgment, gated by the ledger. */
  basis: "fact" | "finding";
  /** The most a finding of this kind may be shown at, whatever its producer said. */
  maxSeverity: Severity;
  /** Labels asked of the labeling lane (PLAN: 150 per headline kind, 60 per other kind). */
  labelBudget: number;
  /** Which artifact the report names as behind when the finding is shown. "by-blame" reads Finding.blame. */
  staleArtifact: "sdk" | "sdk-generator-input" | "docs" | "cli" | "mcp" | "spec" | "by-blame";
}

const HEADLINE_BUDGET = 150;
const OTHER_BUDGET = 60;

/**
 * Docs kinds of PR 9 that are not about a code sample: a dead llms.txt link, a lossy Markdown twin and the two
 * spec findings. Every other docs-check kind (the v1 kinds, the PR 9 judges' kinds, and a PR 5 kind a docs judge
 * keeps) is a sample that differs from the reference or the SDK.
 */
const DOCS_NOT_SAMPLES = ["llms-dead-link", "twin-lossy", "spec-advertised-differs", "spec-schema-unsatisfiable"] as const;
const DOCS_ANY_SAMPLE = new RegExp(`^(?!(?:${DOCS_NOT_SAMPLES.join("|")})$)`);

/** The docs-check kinds of src/docs/findings.ts DOCS_CODES that are samples. Named one by one so precision cells map. */
const DOCS_SAMPLE_KINDS = [
  "unknown-endpoint",
  "wrong-method",
  "unknown-param",
  "missing-required",
  "unknown-field",
  "invalid-enum",
  "invalid-type",
  "unknown-response-field",
  "required-mismatch",
  "unknown-sdk-method",
  "unknown-sdk-argument",
  "missing-sdk-argument",
  "invalid-sdk-value",
  "unknown-cli-command",
  "unknown-cli-flag",
  "execution-rejected",
  "tab-mismatch",
  "route-gone-live",
  "response-field-live",
  "auth-live",
  "sample-does-not-compile",
  "sample-fails",
  "unknown-sdk-import",
  "expected-failure-passed",
] as const;

/** The kinds of the hand-built CLI and MCP audit (src/surface-audit/wording.ts SURFACE_WORDING), less its coverage row. */
const SURFACE_AUDIT_KINDS = [
  "entry-calls-deprecated",
  "entry-calls-unknown",
  "entry-verb-differs",
  "entry-path-differs",
  "hint-contradicts-method",
  "dead-default-host",
  "output-schema-contradicted",
] as const;

/**
 * PR 5's check engine kinds (tool "check", src/judge/codes.ts) that the sandbox-evidence probe turns into judged
 * kinds. RegExp members, so they match the engine's findings only and never map a precision cell: "wrong-method" is
 * also a docs-check kind, and judgedKindOfName must keep giving docs-sample-wrong for that cell.
 */
const CHECK_ROUTE = /^(wrong-route|wrong-method|wrong-operation)$/;
const CHECK_PARAMS = /^(param-missing|param-schema|query-undeclared|body-schema)$/;
const CHECK_TYPES = /^response-schema$/;

export const KINDS: readonly KindRow[] = Object.freeze([
  { kind: "endpoint-missing-in-sdk", headline: true, members: [{ kind: "missing-in-sdk" }], basis: "finding", maxSeverity: "high", labelBudget: HEADLINE_BUDGET, staleArtifact: "sdk" },
  { kind: "verb-or-path-differs", headline: true, members: [{ kind: "verb-drift" }, { kind: "path-drift" }, { kind: "prefix-drift" }, { tool: "check", kind: CHECK_ROUTE }], basis: "finding", maxSeverity: "high", labelBudget: HEADLINE_BUDGET, staleArtifact: "by-blame" },
  { kind: "api-version-lag", headline: true, members: [{ kind: "api-version-lag" }], basis: "finding", maxSeverity: "high", labelBudget: HEADLINE_BUDGET, staleArtifact: "sdk-generator-input" },
  { kind: "generator-input-lag", headline: true, members: [{ kind: "generator-input-lag" }, { kind: "manifest-endpoint-gap" }], basis: "finding", maxSeverity: "high", labelBudget: HEADLINE_BUDGET, staleArtifact: "sdk-generator-input" },
  { kind: "surface-pins-old-sdk", headline: true, members: [{ kind: "surface-pins-old-sdk" }], basis: "finding", maxSeverity: "medium", labelBudget: HEADLINE_BUDGET, staleArtifact: "by-blame" },
  {
    kind: "docs-sample-wrong",
    headline: true,
    members: [...DOCS_SAMPLE_KINDS.map((kind) => ({ tool: "docs-check" as const, kind })), { tool: "docs-check", kind: DOCS_ANY_SAMPLE }],
    basis: "finding",
    maxSeverity: "high",
    labelBudget: HEADLINE_BUDGET,
    staleArtifact: "by-blame",
  },
  { kind: "sdk-calls-undocumented", headline: false, members: [{ kind: "sdk-only" }, { kind: "undocumented" }], basis: "finding", maxSeverity: "medium", labelBudget: OTHER_BUDGET, staleArtifact: "by-blame" },
  { kind: "deprecated-still-shipped", headline: false, members: [{ kind: "deprecated-still-shipped" }, { kind: "endpoint-deprecated-live" }], basis: "finding", maxSeverity: "high", labelBudget: OTHER_BUDGET, staleArtifact: "sdk" },
  { kind: "release-lag", headline: false, members: [{ kind: "release-lag" }, { kind: "deprecated-or-archived-still-installable" }], basis: "fact", maxSeverity: "info", labelBudget: OTHER_BUDGET, staleArtifact: "sdk" },
  { kind: "registry-vs-repo-mismatch", headline: false, members: [{ kind: "registry-vs-repo-mismatch" }], basis: "fact", maxSeverity: "info", labelBudget: OTHER_BUDGET, staleArtifact: "sdk" },
  { kind: "dead-package-pointer", headline: false, members: [{ kind: "dead-package-pointer" }], basis: "fact", maxSeverity: "info", labelBudget: OTHER_BUDGET, staleArtifact: "sdk" },
  { kind: "mcp-tool-stale", headline: false, members: SURFACE_AUDIT_KINDS.map((kind) => ({ tool: "audit-surface" as const, kind })), basis: "finding", maxSeverity: "medium", labelBudget: OTHER_BUDGET, staleArtifact: "by-blame" },
  { kind: "types-differ", headline: false, members: [{ kind: "types-differ" }, { tool: "check", kind: CHECK_TYPES }], basis: "finding", maxSeverity: "medium", labelBudget: OTHER_BUDGET, staleArtifact: "by-blame" },
  { kind: "params-differ", headline: false, members: [{ kind: "param-drift" }, { tool: "check", kind: CHECK_PARAMS }], basis: "finding", maxSeverity: "medium", labelBudget: OTHER_BUDGET, staleArtifact: "by-blame" },
] satisfies KindRow[]);

const BY_KIND: ReadonlyMap<JudgedKind, KindRow> = new Map(KINDS.map((row) => [row.kind, row]));

/** The judged kind of a producer finding: the first row with a member whose tool (when it names one) and kind match. */
export function judgedKindOf(finding: Pick<Finding, "tool" | "kind">): JudgedKind | undefined {
  for (const row of KINDS) {
    for (const member of row.members) {
      if (member.tool !== undefined && member.tool !== finding.tool) continue;
      if (typeof member.kind === "string" ? member.kind === finding.kind : member.kind.test(finding.kind)) return row.kind;
    }
  }
  return undefined;
}

/**
 * The judged kind of a precision cell, which names a producer kind and no tool: the first row with a member whose
 * kind is that exact string. RegExp members never match here, so a tool-wide member cannot pool other tools' cells.
 */
export function judgedKindOfName(kind: string): JudgedKind | undefined {
  for (const row of KINDS) if (row.members.some((member) => member.kind === kind)) return row.kind;
  return undefined;
}

/** The row of a judged kind. Throws for a kind not in KINDS. */
export function kindRow(kind: JudgedKind): KindRow {
  const row = BY_KIND.get(kind);
  if (!row) throw new Error(`unknown judged kind ${String(kind)}`);
  return row;
}
