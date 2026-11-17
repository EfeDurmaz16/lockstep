import { realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { DocsCheckReport, ExampleResult, Finding, OutputFormat } from "./types.js";

export interface FormatOptions {
  /**
   * The repository root GitHub annotations are relative to: GITHUB_WORKSPACE in
   * Actions, else where the command was invoked. Defaults to process.cwd().
   */
  workspace?: string;
}

/**
 * Exit policy. 2: nothing could be checked (no pages, or every example and
 * parameter row was skipped), so a green would be a lie; with --strict, also
 * when most requests call a host no spec server names. 1: at least one error
 * finding, or any finding with --strict. 0: everything checked matched.
 */
export function docsCheckExitCode(report: DocsCheckReport, strict = false): 0 | 1 | 2 {
  if (!report.counts.pages) return 2;
  // Most requests went to a host the spec does not name: under --strict that is a setup error, not a pass.
  if (strict && report.unmatchedHost) return 2;
  if (!report.counts.checked && !report.counts.paramDocs && !report.prose.length) return 2;
  if (report.counts.errors > 0) return 1;
  if (strict && report.counts.warnings > 0) return 1;
  return 0;
}

/** The report without internal edit offsets, ready for JSON. */
export function reportJson(report: DocsCheckReport): unknown {
  const strip = (finding: Finding) => {
    const { edits: _edits, ...rest } = finding;
    return rest;
  };
  return {
    ...report,
    examples: report.examples.map((example) => ({ ...example, findings: example.findings.map(strip) })),
    prose: report.prose.map(strip),
  };
}

function groupSkips(examples: ExampleResult[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const example of examples) {
    if (example.status !== "skipped") continue;
    const reason = example.reason ?? "skipped";
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}

function indent(text: string, pad: string): string {
  return text.split("\n").map((line) => `${pad}${line}`).join("\n");
}

function where(file: string, line: number): string {
  return `${file}:${line}`;
}

export function formatDocsCheckText(report: DocsCheckReport): string {
  const c = report.counts;
  const out: string[] = [];
  out.push(`docs-check ${report.source}`);
  if (report.spec) out.push(`  spec   ${report.spec}`);
  for (const sdk of report.sdks) out.push(`  sdk    ${sdk}`);
  if (report.cli) out.push(`  cli    ${report.cli}`);
  if (report.crawl) out.push(`  crawl  ${report.crawl.fetched} fetched${report.crawl.index ? ` from ${report.crawl.index}` : ""}, ${report.crawl.skippedByRobots} blocked by robots.txt, ${report.crawl.failed.length} failed`);
  out.push("");
  out.push(`${c.pages} pages, ${c.examples} code blocks: ${c.checked} checked (${c.ok} ok, ${c.drift} drift), ${c.skipped} skipped. ${c.paramDocs} parameter rows checked.`);
  out.push(`${c.errors} errors, ${c.warnings} warnings.`);
  for (const example of report.examples.filter((item) => item.status === "drift")) {
    out.push("");
    out.push(`DRIFT ${where(example.file, example.line)} ${example.language}${example.title ? ` (${example.title})` : ""}${example.operations.length ? ` ${example.operations.join(", ")}` : ""}`);
    for (const finding of example.findings) out.push(`  ${finding.severity === "error" ? "error" : "warn "} ${finding.kind} line ${finding.line}: ${finding.message}`);
    out.push("  example:");
    out.push(indent(example.code, "    | "));
    if (example.corrected) {
      out.push("  suggested:");
      out.push(indent(example.corrected, "    | "));
    }
  }
  if (report.prose.length) {
    out.push("");
    out.push("Docs text and parameter rows:");
    for (const finding of report.prose) out.push(`  ${finding.severity === "error" ? "error" : "warn "} ${where(finding.file, finding.line)} ${finding.kind}: ${finding.message}`);
  }
  const executed = report.examples.flatMap((example) => example.executions.map((execution) => ({ example, execution })));
  if (executed.length) {
    out.push("");
    out.push(`Executed ${executed.length} requests:`);
    for (const { example, execution } of executed.slice(0, 40)) out.push(`  ${where(example.file, example.line)} ${execution.method} ${execution.url} -> ${execution.status ?? "-"} ${execution.note}`);
    if (executed.length > 40) out.push(`  ... ${executed.length - 40} more in --format json`);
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

function fenceFor(example: ExampleResult): string {
  const lang = example.language === "curl" || example.language === "cli" ? "bash" : example.language === "other" ? "" : example.language;
  return lang;
}

export function formatDocsCheckMarkdown(report: DocsCheckReport): string {
  const c = report.counts;
  const out: string[] = [];
  out.push(`# Docs check: ${report.source}`);
  out.push("");
  out.push(`| Pages | Code blocks | Checked | OK | Drift | Skipped | Param rows | Errors | Warnings |`);
  out.push(`| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |`);
  out.push(`| ${c.pages} | ${c.examples} | ${c.checked} | ${c.ok} | ${c.drift} | ${c.skipped} | ${c.paramDocs} | ${c.errors} | ${c.warnings} |`);
  out.push("");
  if (report.spec) out.push(`Spec: \`${report.spec}\``);
  for (const sdk of report.sdks) out.push(`SDK: \`${sdk}\``);
  out.push("");
  const findings = [...report.examples.flatMap((example) => example.findings), ...report.prose];
  if (findings.length) {
    out.push(`## Findings`);
    out.push("");
    out.push(`| Where | Kind | Severity | Operation | What is wrong |`);
    out.push(`| --- | --- | --- | --- | --- |`);
    for (const finding of findings) out.push(`| \`${mdEscape(where(finding.file, finding.line))}\` | ${finding.kind} | ${finding.severity} | ${finding.operation ? `\`${finding.operation}\`` : ""} | ${mdEscape(finding.message)} |`);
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

/**
 * A docs file as GitHub wants it in an annotation: relative to the repository root.
 * Page paths are relative to the docs folder, so `docs-check ./docs` would otherwise
 * annotate `guides/a.mdx` while the diff holds `docs/guides/a.mdx`.
 */
export function annotationPath(report: DocsCheckReport, file: string, workspace = process.cwd()): string {
  const root = resolve(report.source);
  const absolute = isAbsolute(file) ? file : file === report.source ? root : join(root, file);
  const out = relative(realPath(resolve(workspace)), realPath(absolute));
  if (!out || out.startsWith("..") || isAbsolute(out)) return absolute;
  return out.split(sep).join("/");
}

/** GitHub workflow commands: one annotation per finding, on the docs file (repository-relative) and line. */
export function formatDocsCheckGithub(report: DocsCheckReport, options: FormatOptions = {}): string {
  const findings = [...report.examples.flatMap((example) => example.findings), ...report.prose];
  const lines = findings.map((finding) => {
    const level = finding.severity === "error" ? "error" : "warning";
    const local = !/^https?:\/\//.test(finding.file);
    const props = local ? `file=${escapeProperty(annotationPath(report, finding.file, options.workspace))},line=${finding.line},title=${escapeProperty(`docs-check ${finding.kind}`)}` : `title=${escapeProperty(`docs-check ${finding.kind}`)}`;
    const message = local ? finding.message : `${finding.file}:${finding.line} ${finding.message}`;
    const example = finding.blockId ? report.examples.find((item) => item.id === finding.blockId) : undefined;
    const suggestion = example?.corrected ? `\nSuggested:\n${example.corrected}` : "";
    return `::${level} ${props}::${escapeData(message + suggestion)}`;
  });
  const c = report.counts;
  lines.push(`docs-check: ${c.checked} checked, ${c.drift} drift, ${c.skipped} skipped, ${c.errors} errors, ${c.warnings} warnings`);
  return `${lines.join("\n")}\n`;
}

export function formatDocsCheck(report: DocsCheckReport, format: OutputFormat, options: FormatOptions = {}): string {
  if (format === "json") return `${JSON.stringify(reportJson(report), null, 2)}\n`;
  if (format === "markdown") return formatDocsCheckMarkdown(report);
  if (format === "github") return formatDocsCheckGithub(report, options);
  return formatDocsCheckText(report);
}
