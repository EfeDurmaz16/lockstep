// Coverage numbers and the review table for one adapted SDK. Whether the SDK was read well enough to
// call anything missing is the reader's judgment of the whole package (src/read), not a ratio inside
// the client sub-graph adapt chose: a client class whose own methods all read can sit in a package
// whose other modules send requests nobody read (stripe on PyPI). An operation is missing only when its
// absence is proven (src/read/claims/absence.ts); every other one with no route is not confirmed absent.
import type { ApiIR } from "../ir.js";
import { asVerb } from "../match/route.js";
import { proveAbsence } from "../read/claims/absence.js";
import type { ReadResult } from "../read/index.js";
import type { AnswerKey } from "../read/inputs.js";
import { judgedBasis } from "../read/judge.js";
import { sdkOnlyRoutes } from "./map.js";
import type { CoverageReport, OperationMapping, SdkSurface } from "./types.js";

/** Server path prefixes of the IR's base URL ("/v1"), for matching and for the witness. */
function basePathsOf(ir: ApiIR): string[] {
  const path = /^[a-z][a-z0-9+.-]*:\/\/[^/]*(\/[^?#]*)?/i.exec(ir.baseUrl ?? "")?.[1]?.replace(/\/+$/, "") ?? "";
  return path && path !== "/" ? [path] : [];
}

/** The judgment of the model adapt read from the same root, in the coverage report's terms. */
function judgmentOf(read: ReadResult | undefined): CoverageReport["judgment"] {
  if (!read) return { judged: false, basis: "no source model was read for this surface" };
  const model = read.model;
  return model.abstain ? { judged: false, basis: model.abstain.detail, code: model.abstain.code } : { judged: true, basis: judgedBasis(model) };
}

export interface CoverageInput {
  /** The SdkModel of the same root; without one nothing is judged, so nothing is called missing. */
  read?: ReadResult;
  /** The rows of the answer key the source ships, when the model found one. */
  answerKeys?: readonly AnswerKey[];
}

export function coverageOf(ir: ApiIR, surface: SdkSurface, mappings: OperationMapping[], input: CoverageInput = {}): CoverageReport {
  const judgment = judgmentOf(input.read);
  const basePaths = basePathsOf(ir);
  const others = mappings.flatMap((row) => {
    const method = asVerb(row.method);
    return method ? [{ method, path: row.path }] : [];
  });
  const missing: CoverageReport["missing"] = [];
  const unproven: CoverageReport["unproven"] = [];
  for (const row of mappings.filter((entry) => entry.evidence === "none")) {
    const method = asVerb(row.method);
    const proof = input.read && judgment.judged && method ? proveAbsence(input.read, { method, path: row.path }, { basePaths, others, ...(input.answerKeys ? { answerKeys: input.answerKeys } : {}) }) : undefined;
    (proof?.proven ? missing : unproven).push({ operationId: row.operationId, method: row.method, path: row.path });
  }
  const model = input.read?.model;
  return {
    package: surface.package,
    language: surface.language,
    ecosystem: surface.ecosystem,
    ...(surface.version ? { version: surface.version } : {}),
    total: mappings.length,
    byRoute: mappings.filter((row) => row.evidence === "route").length,
    byName: mappings.filter((row) => row.evidence === "name").length,
    missing,
    unproven,
    sdkOnly: sdkOnlyRoutes(ir, surface),
    high: mappings.filter((row) => row.confidence === "high" && row.evidence !== "none").length,
    medium: mappings.filter((row) => row.confidence === "medium").length,
    low: mappings.filter((row) => row.confidence === "low" && row.evidence !== "none").length,
    unplanned: mappings.filter((row) => row.target && !row.call).map((row) => row.operationId),
    readable: { sending: model?.sites.package ?? 0, routed: model?.sites.graph ?? 0, ratio: model?.graphShare ?? 0, verdict: judgment.judged ? "read" : "unreadable" },
    judgment,
  };
}

function label(coverage: CoverageReport): string {
  return `${coverage.package} (${coverage.ecosystem}${coverage.version ? ` ${coverage.version}` : ""}, ${coverage.language})`;
}

/** "not judged: <reason>" or "judged: <basis>", the reader's own words. */
export function judgmentText(coverage: CoverageReport): string {
  return coverage.judgment.judged ? `judged: ${coverage.judgment.basis}` : `not judged: ${coverage.judgment.basis}${coverage.judgment.code ? ` (${coverage.judgment.code})` : ""}`;
}

/** Terminal summary: the numbers, then every row a reviewer must look at. */
export function formatCoverageText(coverage: CoverageReport, mappings: OperationMapping[], wrote: string[]): string {
  const unreadable = !coverage.judgment.judged;
  // Only a route the SDK was seen to send counts as mapped. A name match is a lead, not coverage.
  const lines = [
    `adapt ${label(coverage)}: ${coverage.byRoute} of ${coverage.total} operations mapped by route`,
    `  by route   ${coverage.byRoute}  (high ${coverage.high}, medium ${coverage.medium})`,
    `  by name    ${coverage.byName}  (route not readable, unverified, not counted as mapped)`,
    `  missing    ${coverage.missing.length}  (no SDK method sends the route, and the absence is proven)`,
    unreadable
      ? `  unknown    ${coverage.unproven.length}  (the reader could not see enough of this SDK to call them missing)`
      : `  unproven   ${coverage.unproven.length}  (no route read, absence not proven: not confirmed absent)`,
    `  sdk-only   ${coverage.sdkOnly.length}  (routes the SDK sends that the spec does not declare)`,
  ];
  if (unreadable) lines.push(`could not read this SDK: ${judgmentText(coverage)}`);
  if (coverage.unplanned.length) lines.push(`  adapter    ${coverage.unplanned.length} mapped operation(s) have no call plan and throw when called`);
  const review = mappings.filter((row) => row.evidence !== "none" && row.confidence !== "high");
  if (review.length) {
    lines.push("", "review:");
    for (const row of review) lines.push(`  ${row.confidence.padEnd(6)} ${row.method} ${row.path} -> ${row.target}: ${row.reasons.slice(1).join("; ") || row.reasons[0]}`);
  }
  const proven = new Set(coverage.missing.map((row) => row.operationId));
  const rowsOf = (missing: boolean) => mappings.filter((entry) => entry.evidence === "none" && proven.has(entry.operationId) === missing);
  for (const [heading, rows] of [["missing from the SDK:", rowsOf(true)], [unreadable ? "unknown (not read, not evidence of absence):" : "not confirmed absent (no route read; a string names it or code that could hold it was not read):", rowsOf(false)]] as const) {
    if (!rows.length) continue;
    lines.push("", heading);
    for (const row of rows) lines.push(`  ${row.method} ${row.path} (${row.operationId})${row.reasons.length > 1 ? `: ${row.reasons.slice(1).join("; ")}` : ""}`);
  }
  if (coverage.sdkOnly.length) {
    lines.push("", "sent by the SDK, not in the spec:");
    for (const row of coverage.sdkOnly) lines.push(`  ${row.verb} ${row.path} from ${row.method} (${row.site})`);
  }
  if (wrote.length) lines.push("", ...wrote.map((path) => `wrote ${path}`));
  return `${lines.join("\n")}\n`;
}

function cell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

/** The full table for a pull request or a review. */
export function formatCoverageMarkdown(coverage: CoverageReport, mappings: OperationMapping[], surface: SdkSurface): string {
  const missingIds = new Set(coverage.missing.map((row) => row.operationId));
  const lines = [
    `# ${label(coverage)}`,
    "",
    "Mapped by the HTTP route each SDK method sends, read from source. A name is used only when a method's route could not be read, and such rows are low confidence.",
    "",
    "| Mapped by route | High | Medium | By name only | Missing | Not confirmed absent | SDK-only routes |",
    "| ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    `| ${coverage.byRoute} of ${coverage.total} | ${coverage.high} | ${coverage.medium} | ${coverage.byName} | ${coverage.missing.length} | ${coverage.unproven.length} | ${coverage.sdkOnly.length} |`,
    "",
    `Extraction: ${surface.extraction.callSites} call sites, ${surface.extraction.unparsed} unread. Reader: ${judgmentText(coverage)}${coverage.judgment.judged ? "" : "; that is not enough to call any operation missing, so rows without a target are unknown"}.`,
    ...surface.notes.map((note) => `- ${note}`),
    "",
    "| Operation | Route | SDK method | Confidence | Evidence | Why |",
    "| --- | --- | --- | --- | --- | --- |",
    ...mappings.map((row) => `| ${cell(row.operationId)} | ${row.method} ${cell(row.path)} | ${row.target ? `\`${row.target}\`` : missingIds.has(row.operationId) ? "missing" : "not confirmed absent"} | ${row.evidence === "none" ? "" : row.confidence} | ${row.evidence} | ${cell(row.reasons.join("; "))} |`),
  ];
  if (coverage.sdkOnly.length) {
    lines.push("", "## Routes the SDK sends that the spec does not declare", "", "| Route | SDK method | Where |", "| --- | --- | --- |");
    for (const row of coverage.sdkOnly) lines.push(`| ${row.verb} ${cell(row.path)} | \`${row.method}\` | ${row.site} |`);
  }
  return `${lines.join("\n")}\n`;
}
