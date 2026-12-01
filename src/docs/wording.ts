// Every sentence about docs that a company may read (design PR 9 decision 11). One template per issue kind.
// A sentence says what the docs show and what the other artifact shows; it names a side as out of date only
// when a rule fixed the blame on it. Disagreement sentences are B1's (src/triangulate/blame.ts WHY, carried
// in BlameVerdict.why): they are reused here, never written a second time.
import type { Blame } from "../findings/types.js";
import { artifactName, type Disagreement } from "../triangulate/blame.js";
import type { ArtifactId } from "../triangulate/claims.js";
import type { DocsIssue } from "./judge/types.js";
import type { DocBlock } from "./types.js";

export interface SentenceContext {
  block?: DocBlock;
  blame: Blame;
  disagreement?: Disagreement;
}

const ARTIFACT = /^(spec|docs|api|(sdk|cli|mcp):.+)$/;

/** The artifacts besides the docs that the issue's evidence names, in a stable order: "the spec", "SDK harbor-node". */
export function otherSides(issue: Pick<DocsIssue, "evidence">): string[] {
  const out = new Set<string>();
  for (const row of issue.evidence) {
    if (row.source === "docs" || !ARTIFACT.test(row.source)) continue;
    out.add(artifactName(row.source as ArtifactId));
  }
  return [...out].sort();
}

function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function quote(value: string | undefined): string {
  return value === undefined ? "" : `\`${value.length > 80 ? `${value.slice(0, 77)}...` : value}\``;
}

function where(block: DocBlock | undefined): string {
  if (!block) return "The docs";
  return `The example at ${block.legacyId}`;
}

/** What the other side shows, or the default reader when no evidence row names one. */
function against(issue: DocsIssue, fallback: string): string {
  const sides = otherSides(issue);
  return sides.length ? joinNames(sides) : fallback;
}

type Template = (issue: DocsIssue, at: string, other: string) => string;

const nearest = (issue: DocsIssue, label: string): string => (issue.expected !== undefined ? `; ${label} ${quote(issue.expected)}` : "");

const TEMPLATES: Readonly<Record<string, Template>> = {
  "unknown-endpoint": (issue, at, other) => `${at} calls ${quote(issue.found)}, a route ${other} does not declare${nearest(issue, "the nearest route is")}.`,
  "wrong-method": (issue, at, other) => `${at} uses ${quote(issue.found)}, and ${other} declares ${quote(issue.expected)} for that path.`,
  "unknown-param": (issue, at, other) => `${at} sends query parameter ${quote(issue.found)}, which ${other} does not declare${nearest(issue, "the nearest name is")}.`,
  "missing-required": (issue, at, other) => `${at} leaves out ${quote(issue.expected ?? issue.found)}, which ${other} marks required.`,
  "unknown-field": (issue, at, other) => `${at} sends field ${quote(issue.found)}, which ${other} does not declare${nearest(issue, "the nearest name is")}.`,
  "invalid-enum": (issue, at, other) => `${at} sends ${quote(issue.found)}; ${other} allows ${issue.expected ?? "other values"}.`,
  "invalid-type": (issue, at, other) => `${at} sends ${quote(issue.found)}; ${other} declares ${issue.expected ?? "another type"}.`,
  "unknown-response-field": (issue, at, other) => `${at} shows response field ${quote(issue.found)}, which ${other} does not declare${nearest(issue, "the nearest name is")}.`,
  "required-mismatch": (issue, at, other) => `${at} marks ${quote(issue.found)} as ${issue.expected === "optional" ? "required" : "optional"}, and ${other} marks it ${issue.expected ?? "otherwise"}.`,
  "unknown-sdk-method": (issue, at, other) => `${at} calls ${quote(issue.found)}, which ${other} does not define${nearest(issue, "the nearest name is")}.`,
  "unknown-sdk-argument": (issue, at, other) => `${at} passes ${quote(issue.found)}, which ${other} does not take${nearest(issue, "the nearest name is")}.`,
  "missing-sdk-argument": (issue, at, other) => `${at} leaves out ${quote(issue.expected ?? issue.found)}, which ${other} requires.`,
  "invalid-sdk-value": (issue, at, other) => `${at} passes ${quote(issue.found)}; ${other} allows ${issue.expected ?? "other values"}.`,
  "unknown-sdk-import": (issue, at, other) => `${at} imports ${quote(issue.found)}, which ${other} does not export${nearest(issue, "the nearest export is")}.`,
  "unknown-cli-command": (issue, at, other) => `${at} runs ${quote(issue.found)}, a command ${other} does not define${nearest(issue, "the nearest command is")}.`,
  "unknown-cli-flag": (issue, at, other) => `${at} passes ${quote(issue.found)}, a flag ${other} does not define${nearest(issue, "the nearest flag is")}.`,
  "execution-rejected": (issue, at, other) => `${at} was sent and ${other} answered ${issue.found ?? "with a client error"}${issue.expected ? ` (${issue.expected})` : ""}.`,
  "tab-mismatch": (issue, at) => `${at} and another tab of the same example send different requests: ${quote(issue.found)} against ${quote(issue.expected)}.`,
  "route-gone-live": (issue, at, other) => `${at} calls ${issue.operation ? quote(issue.operation) : "a documented route"}, and ${other} answers ${issue.found ?? "that the route is not there"}.`,
  "response-field-live": (issue, at, other) => `${at} shows ${issue.expected ? `field ${quote(issue.expected)}` : "a response field"}; ${issue.found?.startsWith("the live answer") ? issue.found.replace(/^the live answer/, `the answer from ${other}`) : `the answer from ${other} differs${issue.found ? `: ${quote(issue.found)}` : ""}`}.`,
  "auth-live": (issue, at, other) => `${at} calls ${issue.operation ? quote(issue.operation) : "the API"} with no credential, and ${other} answers ${issue.found ?? "that one is needed"}.`,
  "sample-does-not-compile": (issue, at, other) => `${at} does not compile against ${other}${issue.found ? `: ${quote(issue.found)}` : ""}.`,
  "sample-fails": (issue, at, other) => `${at} ran against ${other} and exited with an error${issue.found ? `: ${quote(issue.found)}` : ""}.`,
  "expected-failure-passed": (_issue, at) => `${at} is marked as an example that is meant to be refused, and it was accepted.`,
  "llms-dead-link": (issue, at) => `${at === "The docs" ? "The llms.txt index" : at} links to ${quote(issue.found)}, which answers ${issue.expected ?? "an error status"}.`,
  "twin-lossy": (issue) => `The markdown twin holds fewer code examples than the page: ${quote(issue.found)}${issue.expected ? ` (the page shows ${issue.expected})` : ""}.`,
  "spec-schema-unsatisfiable": (issue, at, other) => `${at} is judged against ${other}'s schema ${quote(issue.found)}, which accepts no value${issue.expected ? ` (no body meets its ${issue.expected})` : ""}: no example of ${issue.operation ? quote(issue.operation) : "this operation"} can match it, so the fix belongs in the spec, not in the example.`,
  "spec-advertised-differs": (issue) => `The spec the docs advertise and the spec given differ${issue.found ? `: ${issue.found}` : ""}.`,
};

/** A request that was sent and judged by the contract judge carries the judge's own report as `found`. */
function sentReport(issue: DocsIssue): boolean {
  return issue.found !== undefined && issue.found.length > 40 && /\s/.test(issue.found) && issue.evidence.some((row) => row.class === "executed-wire");
}

const SENT: Template = (issue, at, other) => `${at} was sent, and the request does not match ${other}: ${issue.found}.`;

const FALLBACK: Template = (issue, at, other) => `${at} and ${other} differ on ${issue.kind}${issue.found ? `: ${quote(issue.found)}` : ""}${issue.expected ? `, expected ${quote(issue.expected)}` : ""}.`;

/** The default other side per kind, when no evidence row names one. */
function readerOf(kind: string): string {
  if (kind.startsWith("unknown-sdk") || kind.endsWith("sdk-argument") || kind === "invalid-sdk-value") return "the SDK source";
  if (kind.startsWith("unknown-cli")) return "the CLI source";
  if (kind.endsWith("-live") || kind === "execution-rejected") return "the API";
  return "the spec";
}

/**
 * The finding's claim. When a disagreement covers the issue, B1's sentence follows: it names every side, and
 * names a stale side only when its rule blamed one. With blame ambiguous and no disagreement, the template alone
 * names both sides and no stale one.
 */
export function issueSentence(issue: DocsIssue, context: SentenceContext): string {
  const template = sentReport(issue) ? SENT : (TEMPLATES[issue.kind] ?? FALLBACK);
  const base = template(issue, where(context.block), against(issue, readerOf(issue.kind)));
  if (context.disagreement) return `${base} ${context.disagreement.verdict.why}`;
  return base;
}

/** Notes the report prints, one sentence each. */
export const NOTES = {
  noSpec: "no spec given or advertised: requests and response samples were judged against nothing but the SDK and CLI sources given",
  noSdk: "no --sdk given: SDK calls in the examples were not judged",
  budget: (pages: number) => `stopped at ${pages} pages; more pages exist in scope (raise --max-pages)`,
  incomplete: (stoppedBy: string) => `the crawl stopped early (${stoppedBy}); pages after that point were not read`,
  unmatchedHost: (host: string, blocks: number) => `${blocks} examples call ${host}, which is not a known API host, so they were not judged. If it is this API, rerun with --host ${host}`,
  extraction: (pages: number) => `${pages} pages read fewer code blocks than the docs platform shows; their blocks were not judged`,
  llmsNotChecked: (why: "budget" | "no-answer") => `llms.txt was found but not read again in this run (${why === "budget" ? "the request budget was spent" : "no answer"}): its links were not checked`,
  agentDocsOff: "llms.txt, markdown twins and the advertised spec were not checked (--no-agent-docs, or a local source)",
} as const;
