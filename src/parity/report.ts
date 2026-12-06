/** The parity report as text for a person and as lockstep.parity/1 JSON, with the README fence check when it ran. */
import type { FenceCheck } from "./fences.js";
import { PARITY_STATUSES, PARITY_SURFACES } from "./matrix.js";
import type { ParityAllowance, ParityCell, ParityReport } from "./types.js";

/** What each counted rule says, for the text report. */
const ALLOWANCE_TEXT: Readonly<Record<ParityAllowance, string>> = { "query-default": "a query parameter sent with the default the spec declares equals it left out" };

export function parityJson(report: ParityReport, fences?: FenceCheck): string {
  return `${JSON.stringify(fences ? { ...report, fences } : report, null, 2)}\n`;
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

function row(cell: ParityCell): string {
  return `  ${cell.example}  ${cell.surface}  ${cell.status}${cell.detail ? `  ${cell.detail.replace(/\s+/g, " ").slice(0, 400)}` : ""}`;
}

/** Which files the columns ran: a TypeScript source edited after generation reaches only lockstep verify, not ts, cli or mcp. */
function ranLines(report: ParityReport): string[] {
  const of = (form: "compiled" | "source") => PARITY_SURFACES.flatMap((surface) => (report.ran[surface]?.form === form ? [`${surface} ${report.ran[surface]!.file}`] : []));
  const compiled = of("compiled");
  const source = of("source");
  return [
    ...(compiled.length ? [`  ran compiled files: ${compiled.join(", ")}; a TypeScript source edited since generation does not reach them (lockstep verify finds it)`] : []),
    ...(source.length ? [`  ran source: ${source.join(", ")}`] : []),
  ];
}

export function parityText(report: ParityReport, kitDir: string, jobs?: number, fences?: FenceCheck): string {
  const examples = new Set(report.cells.map((cell) => cell.example)).size;
  const surfaces = report.surfaces.filter((surface) => surface !== "http");
  const surfaceCells = report.cells.filter((cell) => cell.surface !== "http").length;
  const control = PARITY_STATUSES.filter((status) => status === "match" || report.control[status] > 0);
  const lines = [
    `lockstep parity ${kitDir}: ${examples} example${examples === 1 ? "" : "s"} on ${surfaces.join(", ")}${report.shard ? `, shard ${report.shard[0]}/${report.shard[1]}` : ""}, ${surfaceCells} cells in ${seconds(report.wallMs)}${jobs ? ` with ${jobs} job${jobs === 1 ? "" : "s"}` : ""}`,
    `  ${PARITY_STATUSES.map((status) => `${status} ${report.totals[status]}`).join("  ")}`,
    `  compared with http, the spec's own request judged against the same contract (it matches by construction): ${control.map((status) => `${status} ${report.control[status]}`).join("  ")}`,
    ...ranLines(report),
  ];
  for (const [rule, entry] of Object.entries(report.allowances ?? {}) as Array<[ParityAllowance, { cells: number; examples: Array<{ example: string }> }]>) {
    const examples = new Set(entry.examples.map((item) => item.example)).size;
    lines.push(`  match only under ${rule} (${ALLOWANCE_TEXT[rule]}): ${entry.cells} cell${entry.cells === 1 ? "" : "s"} of ${examples} example${examples === 1 ? "" : "s"}`);
  }
  // A case the stand-in answered with a fallback (evidence.ts emptyListAnswer) says so on its http cell.
  const fallback = report.cells.filter((cell) => cell.surface === "http" && cell.status === "match" && cell.detail).length;
  if (fallback) lines.push(`  the stand-in answered an empty list for ${fallback} example${fallback === 1 ? "" : "s"}: no other value of the schema could be made, so they compare the request and an empty answer`);
  const differences = report.cells.filter((cell) => cell.status !== "match" && cell.status !== "excluded");
  if (differences.length) lines.push("", "Not matching:", ...differences.map(row));
  if (report.excluded.length) lines.push("", "Excluded:", ...report.excluded.map((item) => `  ${item.example}  ${item.surface}  ${item.reason}`));
  if (fences) {
    lines.push("", `README fences: ${fences.fences}, ${fences.included} tested examples, ${fences.statics} static, ${fences.findings.length} neither`);
    for (const finding of fences.findings) lines.push(`  ${finding.claim}`);
  }
  const findings = [...report.cells.flatMap((cell) => cell.findings), ...(fences?.findings ?? [])];
  if (findings.length) {
    const codes = new Map<string, number>();
    for (const finding of findings) codes.set(finding.code, (codes.get(finding.code) ?? 0) + 1);
    lines.push("", `Findings: ${[...codes].sort(([a], [b]) => (a < b ? -1 : 1)).map(([code, count]) => `${code} ${count}`).join(", ")}`);
  }
  return `${lines.join("\n")}\n`;
}
