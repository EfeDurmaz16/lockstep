import type { Change, ImpactReport } from "../impact.js";
import { BREAKING_OK_LABEL } from "../change/approvals.js";
import { bumpLabel, type BumpDecision } from "./bump.js";
import { explainChange, labelOf, subjectOf } from "./explain.js";
import type { HandwrittenReport } from "./handwritten.js";
import { SURFACE_LABEL, type KitSurface } from "./kit.js";
import { cell, type Annotation, type AnnotationLevel } from "./output.js";
import type { SdkImpact, SurfaceImpact } from "./sdk-impact.js";
import type { SpecLocator } from "./spec-lines.js";
import { BODY_LIMIT, marker, type CheckConclusion } from "./upsert.js";

/**
 * `lockstep pr-check`: what a spec pull request does to every SDK, as one
 * verdict, one comment and a set of annotations on the spec file.
 */

/** When the check fails. `breaking` is the default: a breaking change needs a human to say yes. */
export type FailPolicy = "breaking" | "observed" | "never";

/** Adding this label to the pull request accepts its breaking changes. Defined once, in src/change/approvals.ts. */
export { BREAKING_OK_LABEL } from "../change/approvals.js";

export interface Verdict {
  conclusion: CheckConclusion;
  /** One line, shown as the check title and the first line of the comment. */
  title: string;
  /** What to do next, when there is something to do. */
  action?: string;
  acknowledged: boolean;
}

export interface VerdictInputs {
  report: ImpactReport;
  policy: FailPolicy;
  /** The pull request carries the breaking-ok label, or --allow-breaking was passed. */
  acknowledged: boolean;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

export function decideVerdict({ report, policy, acknowledged }: VerdictInputs): Verdict {
  const total = report.changes.length;
  if (!total) return { conclusion: "success", title: "No API change in this spec edit", acknowledged };
  const failing = policy === "breaking"
    ? report.breaking
    : policy === "observed"
      ? (report.mode === "observed" ? report.observedFailures : 0)
      : 0;
  const what = policy === "observed" ? plural(failing, "breaking change") + " failed against the reference server" : plural(report.breaking, "breaking change");
  if (failing > 0 && !acknowledged) {
    return {
      conclusion: "failure",
      title: `${what}`,
      action: `If these are intended, add the label \`${BREAKING_OK_LABEL}\` to this pull request and rerun the check. Otherwise change the spec so existing clients keep working.`,
      acknowledged,
    };
  }
  if (report.breaking > 0) {
    return {
      conclusion: "success",
      title: acknowledged
        ? `${plural(report.breaking, "breaking change")}, accepted`
        : `${plural(report.breaking, "breaking change")} predicted${policy === "observed" ? ", none failed against the reference server" : ""}`,
      acknowledged,
    };
  }
  return { conclusion: "success", title: `${plural(total, "change")}, none breaking`, acknowledged };
}

/** The check could not compare: neutral, with a title that says so. Never success. */
export function noBaseVerdict(acknowledged: boolean): Verdict {
  return { conclusion: "neutral", title: "No base spec to compare", acknowledged };
}

export interface PrCheckResult {
  specPath: string;
  /** What the spec was compared with, e.g. `main (1a2b3c4), moved from openapi.yaml`. */
  baseLabel?: string;
  /** Set when there was no earlier spec: why. The report is then empty and means nothing. */
  noBase?: string;
  report: ImpactReport;
  impact: SdkImpact;
  verdict: Verdict;
  handwritten: HandwrittenReport[];
  annotations: Annotation[];
  /** Change id to the spec line that caused it, when the line is known. */
  lines: Record<string, number>;
  /** Head commit, for the comment footer. */
  sha?: string;
}

function levelFor(change: Change, verdict: Verdict): AnnotationLevel {
  if (change.kind === "breaking") return verdict.conclusion === "failure" ? "error" : "warning";
  return change.kind === "warning" ? "warning" : "notice";
}

/** One annotation per change, on the spec line that caused it. Line 1 when the line is not known. */
export function changeAnnotations(report: ImpactReport, specPath: string, locator: SpecLocator | undefined, verdict: Verdict): Annotation[] {
  return report.changes.map((change) => ({
    level: levelFor(change, verdict),
    file: specPath,
    line: locator?.lineOf(change) ?? 1,
    title: `${change.id} ${change.kind}: ${labelOf(change)}`,
    message: explainChange(change).replace(/`/g, ""),
    rule: `lockstep/${change.category}`,
    key: `${change.category}:${change.path}:${JSON.stringify(change.before ?? null)}:${JSON.stringify(change.after ?? null)}`,
  }));
}

export function commentMarker(specPath: string): string {
  return marker("pr-check", specPath);
}

function bumpCell(bump: BumpDecision | undefined): string {
  if (!bump) return "ships with the kit";
  if (bump.level === "none") return bump.note ? `no release (${bump.note})` : "no release";
  return `${bump.from} to ${bump.to} (${bumpLabel(bump)})`;
}

function methodList(impact: SurfaceImpact, limit: number): string {
  const part = (status: string, sign: string): string[] => impact.methods
    .filter((method) => method.status === status)
    .map((method) => `${sign}\`${method.name}\`${method.breaking ? " (breaking)" : ""}`);
  const all = [...part("removed", "removed "), ...part("added", "new "), ...part("changed", "")];
  if (!all.length) return "none";
  return all.length > limit ? `${all.slice(0, limit).join(", ")} and ${all.length - limit} more` : all.join(", ");
}

function fileList(impact: SurfaceImpact): string {
  if (!impact.files.length) return "unchanged";
  const names = impact.files.map((file) => `\`${file.file}\``);
  return names.length > 4 ? `${names.slice(0, 4).join(", ")} and ${names.length - 4} more` : names.join(", ");
}

function changeTable(changes: readonly Change[], specPath: string, specLines: Record<string, number>, observed: boolean): string[] {
  return [
    `| Id | Change | Where | What it means${observed ? " | Reference server" : ""} |`,
    `| --- | --- | --- | ---${observed ? " | ---" : ""} |`,
    ...changes.map((change) => {
      const line = specLines[change.id];
      const where = line ? `\`${specPath}:${line}\`` : `\`${specPath}\``;
      const seen = observed ? ` | ${change.observed ? "failed" : change.specAhead ? "spec ahead" : "not probed or passed"}` : "";
      return `| ${change.id} | ${cell(labelOf(change))}: \`${cell(subjectOf(change))}\` | ${where} | ${cell(explainChange(change))}${seen} |`;
    }),
  ];
}

const SURFACE_ORDER: readonly KitSurface[] = ["typescript", "python", "go", "cli", "mcp"];

/** The sticky comment. `detail` false drops the collapsible sections, for when the full text is too long. */
export function renderComment(result: PrCheckResult, detail = true): string {
  const { report, impact, verdict, specPath } = result;
  const lines: string[] = [commentMarker(specPath), "## Lockstep: API change impact", ""];
  const icon = verdict.conclusion === "failure" ? "Failing" : verdict.conclusion === "neutral" ? "Not checked" : "Passing";
  lines.push(`**${icon}: ${verdict.title}.**${verdict.action ? ` ${verdict.action}` : ""}`, "");
  if (result.noBase) {
    lines.push(`\`${specPath}\`: ${result.noBase}`, "", footer(result));
    return `${lines.join("\n")}\n`;
  }
  lines.push(
    `\`${specPath}\`: ${report.from.name} ${report.from.version} (${report.from.operations} operations) to ${report.to.name} ${report.to.version} (${report.to.operations} operations). ${
      report.mode === "observed"
        ? `Probed against a reference server built from the new spec: ${plural(report.observedFailures, "predicted change")} failed there.`
        : "Predicted from the spec diff. Nothing was executed."
    }`,
    "",
  );
  if (!report.changes.length) {
    lines.push("No SDK, CLI, MCP or docs change follows from this edit.", "", footer(result));
    return `${lines.join("\n")}\n`;
  }
  const observed = report.mode === "observed";
  const breaking = report.changes.filter((change) => change.kind === "breaking");
  const rest = report.changes.filter((change) => change.kind !== "breaking");
  if (breaking.length) lines.push(`### Breaking changes (${breaking.length})`, "", ...changeTable(breaking, specPath, result.lines, observed), "");
  if (rest.length) lines.push(`### Other changes (${rest.length})`, "", ...changeTable(rest, specPath, result.lines, observed), "");

  lines.push("### What changes in each SDK", "");
  lines.push("| Surface | Release | Methods | Files that regenerate |", "| --- | --- | --- | --- |");
  for (const surface of SURFACE_ORDER) {
    const row = impact.surfaces.find((candidate) => candidate.surface === surface);
    if (!row) continue;
    lines.push(`| ${SURFACE_LABEL[surface]} | ${cell(bumpCell(row.bump))} | ${cell(methodList(row, 6))} | ${cell(fileList(row))} |`);
  }
  lines.push("");
  lines.push(
    impact.kit.level === "none"
      ? "The generated kit needs no release."
      : `The generated kit releases as one version: **${impact.kit.from} to ${impact.kit.to}** (${bumpLabel(impact.kit)}${impact.kit.because.length ? `, because of ${impact.kit.because.join(", ")}` : ""}).`,
    "",
  );

  if (detail) {
    for (const surface of SURFACE_ORDER) {
      const row = impact.surfaces.find((candidate) => candidate.surface === surface);
      if (!row || (!row.methods.length && !row.files.length)) continue;
      lines.push(`<details><summary>${SURFACE_LABEL[surface]}: ${plural(row.methods.length, "method")}, ${plural(row.files.length, "file")}</summary>`, "");
      for (const method of row.methods) {
        lines.push(`- \`${method.name}\` ${method.status}${method.breaking ? ", breaking" : ""} (${method.changeIds.join(", ")})`);
      }
      if (row.methods.length && row.files.length) lines.push("");
      for (const file of row.files) lines.push(`- \`${file.file}\` ${file.status} (+${file.added} -${file.removed})`);
      lines.push("", "</details>");
    }
    lines.push("");
  }

  const docs = impact.docs;
  lines.push(`### Docs lines that call a changed operation (${docs.length})`, "");
  if (!docs.length) {
    lines.push("No docs line calls a changed operation.", "");
  } else {
    const shown = detail ? docs.slice(0, 40) : docs.slice(0, 8);
    for (const doc of shown) {
      lines.push(`- \`${doc.file}:${doc.line}\`${doc.source === "kit" ? " (generated)" : ""} calls \`${doc.operationId}\`${doc.breaking ? ", breaking" : ""} (${doc.changeIds.join(", ")}): \`${cell(doc.text.replace(/`/g, "'").slice(0, 100))}\``);
    }
    if (docs.length > shown.length) lines.push(`- and ${docs.length - shown.length} more`);
    lines.push("");
  }

  if (result.handwritten.length) {
    lines.push("### Hand-written SDKs", "");
    lines.push("| SDK | Calls removed operations | Changed operations its code must follow | Missing operations | Suggested bump |", "| --- | --- | --- | --- | --- |");
    for (const report2 of result.handwritten) {
      const count = (kind: string): number => report2.findings.filter((finding) => finding.kind === kind).length;
      lines.push(`| ${cell(report2.target.label)} | ${count("removed")} | ${count("changed")} | ${report2.scanned ? count("missing") : "not scanned"} | ${report2.suggestedBump} |`);
    }
    lines.push("");
    if (detail) {
      for (const report2 of result.handwritten) {
        const rows = report2.findings.filter((finding) => finding.kind !== "missing").slice(0, 20);
        if (!rows.length) continue;
        lines.push(`<details><summary>${cell(report2.target.label)}: where this change lands</summary>`, "");
        for (const finding of rows) {
          const where = finding.refs.map((ref) => `\`${ref.file}:${ref.line}\`${ref.symbol ? ` (\`${ref.symbol}\`)` : ""}`).join(", ") || "no code found";
          lines.push(`- \`${finding.method} ${finding.path}\` at ${where}: ${finding.changes.map((change) => `${change.id} ${labelOf(change)}`).join(", ")}`);
        }
        lines.push("", "</details>");
      }
      lines.push("");
    }
    lines.push("`lockstep sync` opens one issue per hand-written SDK with the full list.", "");
  }
  lines.push(footer(result));
  return `${lines.join("\n")}\n`;
}

/** Spec line per change id. Changes with no known line are left out. */
export function changeLines(report: ImpactReport, locator: SpecLocator | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const change of report.changes) {
    const line = locator?.lineOf(change);
    if (line) out[change.id] = line;
  }
  return out;
}

function footer(result: PrCheckResult): string {
  const at = result.sha ? ` for \`${result.sha.slice(0, 7)}\`` : "";
  return `<sub>Lockstep pr-check${at}. This comment is updated in place on every push. Change ids match \`lockstep diff\`.</sub>`;
}

/** The comment, cut to GitHub's size limit by dropping detail first, then rows. */
export function fitComment(result: PrCheckResult): string {
  const full = renderComment(result, true);
  if (full.length <= BODY_LIMIT) return full;
  const short = renderComment(result, false);
  if (short.length <= BODY_LIMIT) return short;
  const note = "\n\n_Cut to fit GitHub's comment size limit. The job summary has the full report._\n";
  return `${short.slice(0, BODY_LIMIT - note.length - 8).trimEnd()}${note}`;
}

/** Terminal text: the same facts as the comment, without Markdown tables. */
export function formatPrCheck(result: PrCheckResult): string {
  const { report, impact, verdict } = result;
  const lines = [`PR CHECK ${verdict.conclusion.toUpperCase()}: ${verdict.title}`];
  if (result.noBase) return `${[...lines, `${result.specPath}: ${result.noBase}`].join("\n")}\n`;
  lines.push(
    `${result.specPath}: ${report.from.name} ${report.from.version} -> ${report.to.name} ${report.to.version} (${report.mode})${result.baseLabel ? `, against ${result.baseLabel}` : ""}`,
    "",
  );
  for (const change of report.changes) {
    lines.push(`  ${change.id} ${change.kind.padEnd(8)} ${labelOf(change)}: ${subjectOf(change)} (${result.specPath}${result.lines[change.id] ? `:${result.lines[change.id]}` : ""})`);
  }
  if (report.changes.length) lines.push("");
  for (const surface of SURFACE_ORDER) {
    const row = impact.surfaces.find((candidate) => candidate.surface === surface);
    if (!row) continue;
    lines.push(`  ${SURFACE_LABEL[surface].padEnd(15)} ${plural(row.methods.length, "method")}, ${plural(row.files.length, "file")}${row.bump ? `, ${bumpCell(row.bump)}` : ""}`);
  }
  lines.push(`  docs examples   ${impact.docs.length} affected`);
  for (const report2 of result.handwritten) {
    lines.push(`  ${report2.target.label}: ${report2.findings.filter((finding) => finding.kind !== "missing").length} changed or removed, ${report2.scanned ? report2.findings.filter((finding) => finding.kind === "missing").length : "?"} missing`);
  }
  if (verdict.action) lines.push("", verdict.action.replace(/`/g, ""));
  return `${lines.join("\n")}\n`;
}
