// Docs issues as kernel findings (design PR 9 section 3.8). Three things live here and nowhere else:
//   - DOCS_CODES: one finding code per issue kind, "LS-DOCS-<KIND>", the same codes the PR 1 adapter
//     (src/findings/legacy/docs-check.ts) gives the v1 kinds, plus the codes the new judges add;
//   - capSeverity: the three severity caps of design decision 7, in one function;
//   - issueToFinding: blame from the rule (issue.blame), else from the disagreement that covers the same claim
//     key, else "ambiguous". No path sets blame "docs" by default.
import { EVIDENCE_CLASSES } from "../findings/evidence.js";
import { makeFinding } from "../findings/fingerprint.js";
import type { Blame, Confidence, Evidence, EvidenceClass, Finding, FindingCode, Severity } from "../findings/types.js";
import type { ClaimAspect } from "../triangulate/claims.js";
import type { Disagreement } from "../triangulate/blame.js";
import type { DocsIssue } from "./judge/types.js";
import type { DocBlock, DocsModel, ExampleGroup } from "./types.js";
import { issueSentence } from "./wording.js";

/** "LS-DOCS-" + the kind in upper case, dashes kept (the PR 1 adapter's codePart rule). */
function codeFor(kind: string): FindingCode {
  const part = kind.toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "UNKNOWN";
  return `LS-DOCS-${part}`;
}

/** Kinds the v1 docs-check reported (v1 docs-check types.ts FindingKind): same codes as the PR 1 adapter emits today. */
const V1_KINDS = [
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
] as const;

/** Kinds the PR 9 judges add (design 3.8). */
const NEW_KINDS = [
  "tab-mismatch",
  "route-gone-live",
  "response-field-live",
  "auth-live",
  "sample-does-not-compile",
  "sample-fails",
  "unknown-sdk-import",
  "expected-failure-passed",
  "llms-dead-link",
  "twin-lossy",
  "spec-advertised-differs",
  "spec-schema-unsatisfiable",
] as const;

export const DOCS_CODES: Readonly<Record<string, FindingCode>> = Object.freeze(Object.fromEntries([...V1_KINDS, ...NEW_KINDS].map((kind) => [kind, codeFor(kind)])));

/** The code of any kind. A judge may keep a PR 5 kind (auth-placement, content-type): it gets LS-DOCS-<KIND> by the same rule. */
export function docsCode(kind: string): FindingCode {
  return DOCS_CODES[kind] ?? codeFor(kind);
}

const SEVERITY_ORDER: readonly Severity[] = ["info", "low", "medium", "high", "critical"];
/** Evidence classes that may carry a high finding: something ran, was sent or was compiled. */
const STRONG: ReadonlySet<EvidenceClass> = new Set<EvidenceClass>(["executed-wire", "executed-result", "compiled"]);

function atMost(severity: Severity, cap: Severity): Severity {
  return SEVERITY_ORDER.indexOf(severity) > SEVERITY_ORDER.indexOf(cap) ? cap : severity;
}

/** The strongest class among the rows ("inferred" when there is none). */
export function strongestClass(evidence: readonly Evidence[]): EvidenceClass {
  let best = EVIDENCE_CLASSES.length - 1;
  for (const row of evidence) {
    const at = EVIDENCE_CLASSES.indexOf(row.class);
    if (at !== -1 && at < best) best = at;
  }
  return EVIDENCE_CLASSES[best]!;
}

/**
 * A binding that cannot gate: the group was bound to an operation by prose or adjacency alone. A group bound to no
 * operation is not a weak binding: its findings (an SDK method the SDK lacks, a flag the CLI lacks) do not rest on a
 * binding at all.
 */
export function weakBinding(group: ExampleGroup | undefined): boolean {
  return group !== undefined && group.operation !== undefined && !group.canGate;
}

/**
 * Decision 7, in order: a docs finding is never above high; only executed or compiled evidence may reach high
 * (static evidence at most medium); a finding on a binding that cannot gate at most low. The expected-failure rule (a block whose
 * contract says it fails and that failed gives no finding) is applied before an issue reaches here: checkDocs drops it.
 */
export function capSeverity(severity: Severity, evidence: readonly Evidence[], group: ExampleGroup | undefined): Severity {
  let out = atMost(severity, "high");
  if (!STRONG.has(strongestClass(evidence))) out = atMost(out, "medium");
  if (weakBinding(group)) out = atMost(out, "low");
  return out;
}

/** Which claim aspect an issue kind speaks about, to find the disagreement that covers it. */
const ASPECT_OF: Readonly<Record<string, ClaimAspect>> = {
  "unknown-endpoint": "operation",
  "route-gone-live": "operation",
  "wrong-method": "method",
  "unknown-param": "query-param",
  "unknown-field": "body-field",
  "missing-required": "required",
  "required-mismatch": "required",
  "invalid-enum": "enum-value",
  "invalid-type": "type",
  "unknown-response-field": "response-field",
  "response-field-live": "response-field",
  "auth-live": "auth",
  "unknown-sdk-argument": "body-field",
};

/** The last dotted segment and the whole path, so "lines.0.quantity" matches a claim named "lines.0.quantity" or "quantity". */
function nameMatches(claimName: string | undefined, found: string | undefined, expected: string | undefined): boolean {
  if (claimName === undefined) return true;
  const names = [found, expected].filter((item): item is string => item !== undefined);
  return names.some((name) => name === claimName || name.split(/[=\s]/)[0] === claimName || claimName.endsWith(`.${name}`) || name.endsWith(`.${claimName}`));
}

/** The disagreement about the same operation and aspect as the issue, whose docs voice speaks about the issue's block. */
export function coveringDisagreement(issue: DocsIssue, disagreements: readonly Disagreement[]): Disagreement | undefined {
  const aspect = ASPECT_OF[issue.kind];
  if (!aspect || !issue.operation) return undefined;
  const blocks = new Set(issue.blocks);
  const candidates = disagreements.filter(
    (item) =>
      item.key.operation === issue.operation &&
      item.key.aspect === aspect &&
      nameMatches(item.key.name, issue.found, issue.expected) &&
      item.voices.some((voice) => voice.artifacts.includes("docs")),
  );
  const onBlock = candidates.find((item) => item.voices.some((voice) => voice.claims.some((claim) => claim.artifact === "docs" && claim.evidence.anchor !== undefined && blocks.has(claim.evidence.anchor))));
  return onBlock ?? candidates[0];
}

function confidenceOf(evidence: readonly Evidence[], group: ExampleGroup | undefined): Confidence {
  if (weakBinding(group)) return "low";
  const strongest = strongestClass(evidence);
  if (STRONG.has(strongest)) return "high";
  if (strongest === "static-resolved" || strongest === "artifact-diff" || strongest === "registry-fact") return "medium";
  return "low";
}

/** The group a block belongs to, as a request or a response. */
export function groupOfBlock(model: DocsModel, blockId: string | undefined): ExampleGroup | undefined {
  if (!blockId) return undefined;
  return model.groups.find((group) => group.requests.some((block) => block.id === blockId) || group.responses.some((block) => block.id === blockId));
}

/** The page row: file is the page, line the block's line, anchor the heading path (design 3.8). */
function pageEvidence(issue: DocsIssue, block: DocBlock | undefined): Evidence[] {
  if (!block) return issue.evidence.length ? [...issue.evidence] : [{ class: "inferred", source: "docs" }];
  const heading = block.anchor.headingPath.join(" > ");
  const first: Evidence = issue.evidence[0] ?? { class: "static-lexical", source: "docs" };
  const row: Evidence = {
    ...first,
    file: block.anchor.page,
    ...(first.line !== undefined ? { line: first.line } : block.anchor.line !== undefined ? { line: block.anchor.line } : {}),
    ...(heading ? { anchor: heading } : {}),
  };
  if (!heading) delete row.anchor;
  return [row, ...issue.evidence.slice(1)];
}

export interface IssueContext {
  model: DocsModel;
  disagreements: readonly Disagreement[];
}

/**
 * tool "docs-check"; subject "docs". Blame: the rule's (issue.blame), else the verdict of the disagreement that
 * covers the same claim key, else "ambiguous". anchors: the block ids, found and expected (never a line or text).
 * fix.edit is set only when the blame is docs and the issue carries one edit: file is the DocBlock id and the
 * offsets are inside the block code (the convention src/docs/write.ts plans from).
 */
export function issueToFinding(issue: DocsIssue, context: IssueContext): Finding {
  const blockIds = [...new Set(issue.blocks)].sort();
  const block = context.model.blocks.find((item) => item.id === issue.blocks[0]);
  const group = groupOfBlock(context.model, block?.id);
  const covering = issue.blame === undefined ? coveringDisagreement(issue, context.disagreements) : undefined;
  const blame: Blame = issue.blame ?? covering?.verdict.blame ?? "ambiguous";
  const evidence = pageEvidence(issue, block);
  const anchors = [...blockIds.map((id) => `block:${id}`), ...(issue.found !== undefined ? [`found:${issue.found}`] : []), ...(issue.expected !== undefined ? [`expected:${issue.expected}`] : [])];
  const edit = blame === "docs" && issue.edit ? issue.edit : undefined;
  return makeFinding({
    code: docsCode(issue.kind),
    tool: "docs-check",
    kind: issue.kind,
    claim: issueSentence(issue, { ...(block ? { block } : {}), blame, ...(covering ? { disagreement: covering } : {}) }),
    blame,
    subject: "docs",
    ...(issue.operation ? { operationKey: issue.operation } : {}),
    evidence,
    severity: capSeverity(issue.severity, issue.evidence, group),
    confidence: confidenceOf(issue.evidence, group),
    anchors,
    ...(edit ? { fix: { summary: `replace ${JSON.stringify(block?.code.slice(edit.start, edit.end) ?? "")} with ${JSON.stringify(edit.text)}`, edit: { file: edit.block, start: edit.start, end: edit.end, text: edit.text } } } : {}),
  });
}

/** Severity high or medium: the v1 "error" bucket. */
export function isError(finding: Pick<Finding, "severity">): boolean {
  return finding.severity === "critical" || finding.severity === "high" || finding.severity === "medium";
}
