// The docs-check report, version 2 (design PR 9 section 3.9), and its four printed forms. The v1 fields that
// drift-matrix/DM-06, DM-07 and fleet-report/FR-09 read (examples[].id, file, status, code) keep their names and
// meanings. Moved from the v1 docs-check report.ts and rewritten over kernel findings.
import { realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Finding } from "../findings/types.js";
import type { Disagreement } from "../triangulate/blame.js";
import type { AgentDocsFacts } from "./judge/agent-docs.js";
import type { NotJudgedReason, RunTier } from "./judge/types.js";
import type { BlockKind, HostClass, SiteManifest } from "./types.js";
import { isError } from "./findings.js";
import { docsCauses, type DocsCause } from "./causes.js";

export type OutputFormat = "text" | "json" | "markdown" | "github";

export interface ExampleRow {
  /** v1 fields, kept: criteria DM-06, DM-07 and FR-09 read id, file, status and code. */
  id: string;
  file: string;
  line: number;
  language: string;
  title?: string;
  status: "ok" | "drift" | "skipped";
  reason?: string;
  operations: string[];
  checkedAgainst: string[];
  code: string;
  corrected?: string;
  /** v2 fields. */
  block: string;
  kind: BlockKind;
  hostClass: HostClass;
  tier: RunTier | "none";
  /** Fingerprints into DocsReport.findings. */
  findings: string[];
}

export interface DocsCounts {
  pages: number;
  examples: number;
  checked: number;
  ok: number;
  drift: number;
  skipped: number;
  paramDocs: number;
  /** v1 names: errors = high or medium, warnings = low. */
  findings: number;
  errors: number;
  warnings: number;
  apiRelevant: number;
  judged: number;
  judgedShare: number;
  outOfScopeLanguage: number;
  byTier: Record<RunTier, number>;
  notJudged: Partial<Record<NotJudgedReason, number>>;
}

export interface DocsReport {
  schema: "lockstep.docs-check/v2";
  version: 2;
  source: string;
  spec?: string[];
  sdks: string[];
  cli?: string;
  site: Pick<SiteManifest, "origin" | "scope" | "platform" | "llms" | "specs" | "complete" | "stoppedBy"> & { pages: number; skipped: number };
  counts: DocsCounts;
  examples: ExampleRow[];
  /** Kernel findings, after the baseline. */
  findings: Finding[];
  /** The findings grouped by root cause (docs/causes.ts): every finding counted once, none dropped. */
  causes?: DocsCause[];
  suppressed: number;
  disagreements: Disagreement[];
  agentDocs?: AgentDocsFacts;
  /** v1 field, kept: most request examples call one host that is not a known API host. */
  unmatchedHost?: { host: string; skipped: number; requests: number };
  notes: string[];
}

/**
 * 2: no page read, or nothing judged (no block and no parameter row): a green would say nothing; with --strict,
 * also when most requests call a host that is not a known API host. 1: at least one finding of severity high or
 * medium (with --strict also low). 0 otherwise. Same policy as docsCheckExitCode in v1 (v1 docs-check report.ts:19-27).
 */
export function docsExitCode(report: DocsReport, strict = false): 0 | 1 | 2 {
  if (!report.counts.pages) return 2;
  if (strict && report.unmatchedHost) return 2;
  if (!report.counts.checked && !report.counts.paramDocs && !report.findings.length) return 2;
  if (report.counts.errors > 0) return 1;
  if (strict && report.counts.warnings > 0) return 1;
  return 0;
}

/** Findings that name a row, in report order. */
function findingsOf(report: DocsReport, row: ExampleRow): Finding[] {
  const wanted = new Set(row.findings);
  return report.findings.filter((finding) => wanted.has(finding.fingerprint));
}

/** Findings that name no example: parameter rows, endpoints in prose, agent docs, disagreements. */
function looseFindings(report: DocsReport): Finding[] {
  const named = new Set(report.examples.flatMap((row) => row.findings));
  return report.findings.filter((finding) => !named.has(finding.fingerprint));
}

function groupSkips(examples: readonly ExampleRow[]): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const example of examples) {
    if (example.status !== "skipped") continue;
    const reason = example.reason ?? "skipped";
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
}

function indent(text: string, pad: string): string {
  return text.split("\n").map((line) => `${pad}${line}`).join("\n");
}

function where(file: string | undefined, line: number | undefined): string {
  return `${file ?? "docs"}${line ? `:${line}` : ""}`;
}

function level(finding: Finding): "error" | "warn " {
  return isError(finding) ? "error" : "warn ";
}

function percent(share: number): string {
  return `${Math.round(share * 1000) / 10}%`;
}

export function formatDocsText(report: DocsReport): string {
  const c = report.counts;
  const out: string[] = [];
  out.push(`docs-check ${report.source}`);
  for (const spec of report.spec ?? []) out.push(`  spec   ${spec}`);
  for (const sdk of report.sdks) out.push(`  sdk    ${sdk}`);
  if (report.cli) out.push(`  cli    ${report.cli}`);
  out.push(`  site   ${report.site.platform}, ${report.site.pages} pages${report.site.skipped ? `, ${report.site.skipped} skipped` : ""}${report.site.complete ? "" : `, stopped by ${report.site.stoppedBy ?? "a limit"}`}`);
  out.push("");
  out.push(`${c.pages} pages, ${c.examples} code blocks: ${c.checked} checked (${c.ok} ok, ${c.drift} drift), ${c.skipped} skipped. ${c.paramDocs} parameter rows checked.`);
  out.push(`${c.apiRelevant} API examples, ${c.judged} judged (${percent(c.judgedShare)}).`);
  out.push(`${c.errors} errors, ${c.warnings} warnings${report.suppressed ? `, ${report.suppressed} suppressed by the baseline` : ""}.`);
  if (report.findings.length) {
    const causes = (report.causes ?? docsCauses(report.findings)).length;
    out.push(`${report.findings.length} ${report.findings.length === 1 ? "finding" : "findings"} from ${causes} distinct ${causes === 1 ? "cause" : "causes"}.`);
  }
  for (const example of report.examples.filter((item) => item.status === "drift")) {
    out.push("");
    out.push(`DRIFT ${where(example.file, example.line)} ${example.language}${example.title ? ` (${example.title})` : ""}${example.operations.length ? ` ${example.operations.join(", ")}` : ""}`);
    for (const finding of findingsOf(report, example)) out.push(`  ${level(finding)} ${finding.kind} (${finding.blame}): ${finding.claim}`);
    out.push("  example:");
    out.push(indent(example.code, "    | "));
    if (example.corrected) {
      out.push("  suggested:");
      out.push(indent(example.corrected, "    | "));
    }
  }
  const loose = looseFindings(report);
  if (loose.length) {
    out.push("");
    out.push("Docs text, parameter rows and other findings:");
    for (const finding of loose) out.push(`  ${level(finding)} ${where(finding.evidence[0]?.file, finding.evidence[0]?.line)} ${finding.kind} (${finding.blame}): ${finding.claim}`);
  }
  const skips = groupSkips(report.examples);
  if (skips.length) {
    out.push("");
    out.push("Skipped, by reason:");
    for (const [reason, count] of skips) out.push(`  ${String(count).padStart(5)}  ${reason}`);
  }
  for (const note of report.notes) out.push(`note: ${note}`);
  return `${out.join("\n")}\n`;
}

function mdEscape(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

function fenceFor(example: ExampleRow): string {
  if (example.language === "curl" || example.language === "cli" || example.language === "shell") return "bash";
  return example.language === "other" ? "" : example.language;
}

export function formatDocsMarkdown(report: DocsReport): string {
  const c = report.counts;
  const out: string[] = [];
  out.push(`# Docs check: ${report.source}`);
  out.push("");
  out.push(`| Pages | Code blocks | Checked | OK | Drift | Skipped | Param rows | Judged share | Errors | Warnings |`);
  out.push(`| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |`);
  out.push(`| ${c.pages} | ${c.examples} | ${c.checked} | ${c.ok} | ${c.drift} | ${c.skipped} | ${c.paramDocs} | ${percent(c.judgedShare)} | ${c.errors} | ${c.warnings} |`);
  out.push("");
  for (const spec of report.spec ?? []) out.push(`Spec: \`${spec}\``);
  for (const sdk of report.sdks) out.push(`SDK: \`${sdk}\``);
  out.push("");
  if (report.findings.length) {
    out.push(`## Findings`);
    out.push("");
    out.push(`| Where | Kind | Severity | Blame | Operation | What differs |`);
    out.push(`| --- | --- | --- | --- | --- | --- |`);
    for (const finding of report.findings) {
      out.push(`| \`${mdEscape(where(finding.evidence[0]?.file, finding.evidence[0]?.line))}\` | ${finding.kind} | ${finding.severity} | ${finding.blame} | ${finding.operationKey ? `\`${finding.operationKey}\`` : ""} | ${mdEscape(finding.claim)} |`);
    }
    out.push("");
  }
  for (const example of report.examples.filter((item) => item.status === "drift")) {
    out.push(`### ${where(example.file, example.line)} (${example.language}${example.title ? `, ${example.title}` : ""})`);
    out.push("");
    out.push("Documented:");
    out.push("");
    out.push("```" + fenceFor(example));
    out.push(example.code);
    out.push("```");
    if (example.corrected) {
      out.push("");
      out.push("Suggested:");
      out.push("");
      out.push("```" + fenceFor(example));
      out.push(example.corrected);
      out.push("```");
    }
    out.push("");
  }
  const skips = groupSkips(report.examples);
  if (skips.length) {
    out.push(`## Skipped`);
    out.push("");
    out.push(`| Count | Reason |`);
    out.push(`| ---: | --- |`);
    for (const [reason, count] of skips) out.push(`| ${count} | ${mdEscape(reason)} |`);
    out.push("");
  }
  for (const note of report.notes) out.push(`- ${note}`);
  return `${out.join("\n")}\n`;
}

function escapeData(text: string): string {
  return text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

function escapeProperty(text: string): string {
  return escapeData(text).replace(/:/g, "%3A").replace(/,/g, "%2C");
}

/** Symlinks resolved (macOS /tmp is /private/tmp), so a workspace and a file under it compare equal. */
function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    try {
      return join(realpathSync(dirname(path)), path.slice(dirname(path).length + 1));
    } catch {
      return path;
    }
  }
}

export interface FormatOptions {
  /** The repository root GitHub annotations are relative to: GITHUB_WORKSPACE in Actions, else where the command was invoked. */
  workspace?: string;
}

/**
 * A docs file as GitHub wants it in an annotation: relative to the repository root. Page paths are relative to
 * the docs folder, so `docs-check ./docs` would otherwise annotate `guides/a.mdx` while the diff holds `docs/guides/a.mdx`.
 */
export function annotationPath(report: Pick<DocsReport, "source">, file: string, workspace = process.cwd()): string {
  const root = resolve(report.source);
  const absolute = isAbsolute(file) ? file : file === report.source ? root : join(root, file);
  const out = relative(realPath(resolve(workspace)), realPath(absolute));
  if (!out || out.startsWith("..") || isAbsolute(out)) return absolute;
  return out.split(sep).join("/");
}

/** GitHub workflow commands: one annotation per finding, on the docs file (repository-relative) and line. */
export function formatDocsGithub(report: DocsReport, options: FormatOptions = {}): string {
  const rowOf = new Map<string, ExampleRow>();
  for (const row of report.examples) for (const print of row.findings) if (!rowOf.has(print)) rowOf.set(print, row);
  const local = !/^https?:\/\//.test(report.source);
  const lines = report.findings
    .filter((finding) => finding.severity !== "info")
    .map((finding) => {
      const kind = isError(finding) ? "error" : "warning";
      const file = finding.evidence[0]?.file;
      const line = finding.evidence[0]?.line;
      const title = escapeProperty(`docs-check ${finding.kind}`);
      const onFile = local && file !== undefined && !/^https?:\/\//.test(file);
      const props = onFile ? `file=${escapeProperty(annotationPath(report, file, options.workspace))}${line ? `,line=${line}` : ""},title=${title}` : `title=${title}`;
      const message = onFile ? finding.claim : `${where(file, line)} ${finding.claim}`;
      const corrected = rowOf.get(finding.fingerprint)?.corrected;
      return `::${kind} ${props}::${escapeData(message + (corrected ? `\nSuggested:\n${corrected}` : ""))}`;
    });
  const c = report.counts;
  lines.push(`docs-check: ${c.checked} checked, ${c.drift} drift, ${c.skipped} skipped, ${c.errors} errors, ${c.warnings} warnings`);
  return `${lines.join("\n")}\n`;
}

/** The JSON body: the report as it is (it holds no timestamp and no internal offsets). */
export function docsReportJson(report: DocsReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

export function formatDocs(report: DocsReport, format: OutputFormat, options: FormatOptions = {}): string {
  if (format === "json") return docsReportJson(report);
  if (format === "markdown") return formatDocsMarkdown(report);
  if (format === "github") return formatDocsGithub(report, options);
  return formatDocsText(report);
}
