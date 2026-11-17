// Coverage numbers and the review table for one adapted SDK.
import type { ApiIR } from "../ir.js";
import { sdkOnlyRoutes } from "./map.js";
import type { CoverageReport, OperationMapping, SdkSurface } from "./types.js";

/** Below this share of sending methods with a readable route, adapt does not claim anything is missing. */
export const READABLE_FLOOR = 0.5;

export function readabilityOf(surface: SdkSurface): CoverageReport["readable"] {
  const methods = surface.methods.filter((method) => !method.aliasOf);
  const sending = methods.filter((method) => method.routes.length > 0 || method.unread.length > 0).length;
  const routed = methods.filter((method) => method.routes.length > 0).length;
  const ratio = sending ? routed / sending : 0;
  return { sending, routed, ratio: Math.round(ratio * 1000) / 1000, verdict: sending > 0 && ratio >= READABLE_FLOOR ? "read" : "unreadable" };
}

export function coverageOf(ir: ApiIR, surface: SdkSurface, mappings: OperationMapping[]): CoverageReport {
  return {
    package: surface.package,
    language: surface.language,
    ecosystem: surface.ecosystem,
    ...(surface.version ? { version: surface.version } : {}),
    total: mappings.length,
    byRoute: mappings.filter((row) => row.evidence === "route").length,
    byName: mappings.filter((row) => row.evidence === "name").length,
    missing: mappings.filter((row) => row.evidence === "none").map((row) => ({ operationId: row.operationId, method: row.method, path: row.path })),
    sdkOnly: sdkOnlyRoutes(ir, surface),
    high: mappings.filter((row) => row.confidence === "high" && row.evidence !== "none").length,
    medium: mappings.filter((row) => row.confidence === "medium").length,
    low: mappings.filter((row) => row.confidence === "low" && row.evidence !== "none").length,
    unplanned: mappings.filter((row) => row.target && !row.call).map((row) => row.operationId),
    readable: readabilityOf(surface),
  };
}

function label(coverage: CoverageReport): string {
  return `${coverage.package} (${coverage.ecosystem}${coverage.version ? ` ${coverage.version}` : ""}, ${coverage.language})`;
}

/** Terminal summary: the numbers, then every row a reviewer must look at. */
export function formatCoverageText(coverage: CoverageReport, mappings: OperationMapping[], wrote: string[]): string {
  const unreadable = coverage.readable.verdict === "unreadable";
  // Only a route the SDK was seen to send counts as mapped. A name match is a lead, not coverage.
  const lines = [
    `adapt ${label(coverage)}: ${coverage.byRoute} of ${coverage.total} operations mapped by route`,
    `  by route   ${coverage.byRoute}  (high ${coverage.high}, medium ${coverage.medium})`,
    `  by name    ${coverage.byName}  (route not readable, unverified, not counted as mapped)`,
    unreadable
      ? `  unknown    ${coverage.missing.length}  (the reader could not see enough of this SDK to call them missing)`
      : `  missing    ${coverage.missing.length}  (no SDK method sends the route)`,
    `  sdk-only   ${coverage.sdkOnly.length}  (routes the SDK sends that the spec does not declare)`,
  ];
  if (unreadable) {
    lines.push(`could not read this SDK: ${coverage.readable.routed} of ${coverage.readable.sending} public methods that send a request have a route the reader could read`);
  }
  if (coverage.unplanned.length) lines.push(`  adapter    ${coverage.unplanned.length} mapped operation(s) have no call plan and throw when called`);
  const review = mappings.filter((row) => row.evidence !== "none" && row.confidence !== "high");
  if (review.length) {
    lines.push("", "review:");
    for (const row of review) lines.push(`  ${row.confidence.padEnd(6)} ${row.method} ${row.path} -> ${row.target}: ${row.reasons.slice(1).join("; ") || row.reasons[0]}`);
  }
  if (coverage.missing.length) {
    lines.push("", unreadable ? "unknown (not read, not evidence of absence):" : "missing from the SDK:");
    for (const row of mappings.filter((entry) => entry.evidence === "none")) lines.push(`  ${row.method} ${row.path} (${row.operationId})${row.reasons.length > 1 ? `: ${row.reasons.slice(1).join("; ")}` : ""}`);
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
  const lines = [
    `# ${label(coverage)}`,
    "",
    "Mapped by the HTTP route each SDK method sends, read from source. A name is used only when a method's route could not be read, and such rows are low confidence.",
    "",
    "| Mapped by route | High | Medium | By name only | Missing | SDK-only routes |",
    "| ---: | ---: | ---: | ---: | ---: | ---: |",
    `| ${coverage.byRoute} of ${coverage.total} | ${coverage.high} | ${coverage.medium} | ${coverage.byName} | ${coverage.missing.length} | ${coverage.sdkOnly.length} |`,
    "",
    `Extraction: ${surface.extraction.callSites} call sites, ${surface.extraction.unparsed} unread (${Math.round(surface.extraction.ratio * 100)}%). ${coverage.readable.routed} of ${coverage.readable.sending} public methods that send a request have a readable route${coverage.readable.verdict === "unreadable" ? "; that is too few to call any operation missing, so rows without a target are unknown" : ""}.`,
    ...surface.notes.map((note) => `- ${note}`),
    "",
    "| Operation | Route | SDK method | Confidence | Evidence | Why |",
    "| --- | --- | --- | --- | --- | --- |",
    ...mappings.map((row) => `| ${cell(row.operationId)} | ${row.method} ${cell(row.path)} | ${row.target ? `\`${row.target}\`` : "missing"} | ${row.evidence === "none" ? "" : row.confidence} | ${row.evidence} | ${cell(row.reasons.join("; "))} |`),
  ];
  if (coverage.sdkOnly.length) {
    lines.push("", "## Routes the SDK sends that the spec does not declare", "", "| Route | SDK method | Where |", "| --- | --- | --- |");
    for (const row of coverage.sdkOnly) lines.push(`| ${row.verb} ${cell(row.path)} | \`${row.method}\` | ${row.site} |`);
  }
  return `${lines.join("\n")}\n`;
}
