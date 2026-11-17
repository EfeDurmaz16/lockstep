// The review report: what a human must look at before the draft becomes the
// API contract. Conflicts between sources come first, then guesses.
import type { Provenance, RecoverReport } from "./types.js";

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

interface OperationRow {
  verb: string;
  path: string;
  id: string;
  provenance?: Provenance;
}

function operationRows(report: RecoverReport): OperationRow[] {
  const rows: OperationRow[] = [];
  const paths = (report.document.paths ?? {}) as Record<string, Record<string, Record<string, unknown>>>;
  for (const [path, item] of Object.entries(paths)) {
    for (const [verb, operation] of Object.entries(item)) {
      rows.push({ verb: verb.toUpperCase(), path, id: String(operation.operationId ?? ""), provenance: operation["x-lockstep-source"] as Provenance | undefined });
    }
  }
  return rows;
}

export function renderReview(report: RecoverReport): string {
  const lines: string[] = [];
  const summary = report.summary;
  lines.push(`# ${report.title}: recovery review`);
  lines.push("");
  lines.push(`Draft: \`openapi.json\` (OpenAPI 3.1). ${summary.operations} operations, ${summary.observed} with observed responses, ${summary.staticOnly} from static sources only${summary.excluded ? `, ${summary.excluded} left out because traffic contradicts them` : ""}. ${summary.schemas} named schemas.`);
  lines.push(`Operation confidence: ${summary.confidence.high} high, ${summary.confidence.medium} medium, ${summary.confidence.low} low. Review items: ${summary.review.high} high, ${summary.review.medium} medium, ${summary.review.low} low.`);
  lines.push("");
  lines.push("Every element of the draft carries `x-lockstep-source`: the evidence ids that support it, the number of samples, a confidence, and a note when something was guessed.");
  lines.push("");
  lines.push("## Sources");
  lines.push("");
  lines.push("| Id | Kind | Location | Read |");
  lines.push("| --- | --- | --- | ---: |");
  for (const source of report.sources) lines.push(`| ${escapeCell(source.id)} | ${source.kind} | ${escapeCell(source.location)} | ${source.items} |`);
  lines.push("");
  lines.push("## Review items");
  lines.push("");
  if (!report.review.length) lines.push("None.");
  for (const item of report.review) {
    lines.push(`### ${item.id} [${item.severity}] ${item.title}`);
    lines.push("");
    lines.push(item.detail);
    lines.push("");
    lines.push(`Draft: ${item.resolution}`);
    if (item.evidence.length) {
      lines.push("");
      for (const evidence of item.evidence.slice(0, 8)) lines.push(`- ${evidence.source}: ${evidence.where}`);
      if (item.evidence.length > 8) lines.push(`- and ${item.evidence.length - 8} more`);
    }
    lines.push("");
  }
  lines.push("## Operations");
  lines.push("");
  lines.push("| Verb | Path | operationId | Confidence | Sources | Why |");
  lines.push("| --- | --- | --- | --- | --- | --- |");
  for (const row of operationRows(report)) {
    lines.push(`| ${row.verb} | \`${escapeCell(row.path)}\` | ${escapeCell(row.id)} | ${row.provenance?.confidence ?? ""} | ${escapeCell((row.provenance?.sources ?? []).join(", "))} | ${escapeCell(row.provenance?.note ?? "")} |`);
  }
  if (report.notes.length) {
    lines.push("");
    lines.push("## Notes");
    lines.push("");
    for (const note of report.notes) lines.push(`- ${note}`);
  }
  lines.push("");
  lines.push("## Next");
  lines.push("");
  lines.push("```bash");
  lines.push("lockstep inspect openapi.json      # the draft as the compiler reads it");
  lines.push("lockstep generate openapi.json     # SDKs, CLI and MCP server from the draft");
  lines.push("lockstep check openapi.json --against <api-url>   # the draft against the real API");
  lines.push("```");
  lines.push("");
  return `${lines.join("\n")}`;
}

export function formatRecoverText(report: RecoverReport, out: string): string {
  const lines: string[] = [];
  const summary = report.summary;
  lines.push(`${report.title}: ${summary.operations} operation(s) recovered from ${report.sources.length} source(s). ${summary.observed} observed, ${summary.staticOnly} static only${summary.excluded ? `, ${summary.excluded} excluded` : ""}.`);
  lines.push(`Confidence: ${summary.confidence.high} high, ${summary.confidence.medium} medium, ${summary.confidence.low} low. ${summary.schemas} schema(s).`);
  lines.push("");
  for (const source of report.sources) lines.push(`  ${source.id.padEnd(28)} ${source.kind.padEnd(8)} ${String(source.items).padStart(5)} read  ${source.location}`);
  if (report.review.length) {
    lines.push("");
    lines.push(`Review (${report.review.length}), most important first:`);
    for (const item of report.review.slice(0, 15)) lines.push(`  ${item.id} [${item.severity}] ${item.title}`);
    if (report.review.length > 15) lines.push(`  and ${report.review.length - 15} more in ${out}/review.md`);
  }
  for (const note of report.notes) lines.push(`note: ${note}`);
  lines.push("");
  lines.push(`Next: lockstep generate ${out}/openapi.json && lockstep check ${out}/openapi.json`);
  return `${lines.join("\n")}\n`;
}
