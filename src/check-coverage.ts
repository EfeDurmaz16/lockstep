/**
 * Coverage accounting for `lockstep check`.
 *
 * The old gate was all or nothing: one operation the compiler could not model
 * and nothing ran. This module holds the shapes that replace it. Every declared
 * operation gets exactly one status, the counts add up to the declared total,
 * and an omitted operation can never be counted as verified.
 */
import type { Omission } from "./ir.js";
import type { ExcusedViolation, OracleOperationLog, RecordedViolation } from "./raw-oracle.js";

/**
 * proven   exercised by a sampled scenario: TypeScript, Python and async Python
 *          each matched HTTP, and the raw-spec oracle accepted the requests.
 * swept    not in a scenario; one synthesized call through the generated
 *          TypeScript SDK matched HTTP and passed the oracle.
 * failed   exercised and wrong: a client disagreed with HTTP, or the oracle
 *          rejected a request the spec would not accept.
 * skipped  modeled and generated, but not exercised. The cause says why.
 * omitted  declared by the spec, not modeled by the compiler. Never verified.
 */
export type OperationStatus = "proven" | "swept" | "failed" | "skipped" | "omitted";

export interface OperationCoverage {
  /** `POST /notes/{id}/attachments` */
  operation: string;
  operationId?: string;
  resource?: string;
  status: OperationStatus;
  /** Languages whose generated client was executed on this operation. */
  languages: string[];
  /** What the raw-spec oracle said about requests to this operation. */
  oracle: "pass" | "fail" | "not-observed" | "unavailable";
  /** Why it failed, was skipped, or was omitted. Empty when verified. */
  causes: string[];
  /** Only on omitted rows: the overlay named it in waiveOmissions. */
  waived?: boolean;
}

export interface CoverageSummary {
  /** Operations the spec declares: modeled plus omitted. */
  declared: number;
  modeled: number;
  proven: number;
  swept: number;
  failed: number;
  skipped: number;
  /** Omitted and not waived. This is what the threshold judges. */
  omitted: number;
  waived: number;
  /** (proven + swept) / declared, one decimal. */
  percent: number;
  /** omitted / declared, one decimal. */
  omittedPercent: number;
  threshold: string;
  withinThreshold: boolean;
}

export interface OracleSummary {
  /** unavailable: no raw OpenAPI or Swagger document was given to check. */
  status: "pass" | "fail" | "unavailable";
  dialect?: "openapi" | "swagger";
  requests: number;
  operationsObserved: number;
  violations: RecordedViolation[];
  /** `--require-oracle`: an unavailable oracle fails the run. */
  required?: boolean;
  /** Requests check built itself without an input the kit exposes. Listed, not counted. */
  excused?: ExcusedViolation[];
  reason?: string;
}

/** `10%`, `0`, `3`: a share of declared operations, or an absolute count. */
export interface OmissionThreshold {
  kind: "percent" | "count";
  value: number;
  text: string;
}

export const DEFAULT_MAX_OMITTED = "10%";

export function parseOmissionThreshold(raw: string | undefined): OmissionThreshold {
  const text = (raw ?? DEFAULT_MAX_OMITTED).trim();
  const percent = /^(\d+(?:\.\d+)?)%$/.exec(text);
  if (percent) {
    const value = Number(percent[1]);
    if (value > 100) throw new Error(`--max-omitted ${text} is above 100%`);
    return { kind: "percent", value, text };
  }
  if (/^\d+$/.test(text)) return { kind: "count", value: Number(text), text };
  throw new Error(`--max-omitted takes a count (3) or a share of declared operations (10%), got ${JSON.stringify(text)}`);
}

export function withinOmissionThreshold(threshold: OmissionThreshold, omitted: number, declared: number): boolean {
  if (omitted === 0) return true;
  if (threshold.kind === "count") return omitted <= threshold.value;
  return declared > 0 && (omitted / declared) * 100 <= threshold.value;
}

function oneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

/** `/a/{id}/` and `/a/{note_id}` name the same route for joining two sources. */
export function routeKey(method: string, path: string): string {
  const clean = path.replace(/\{[^}]+\}/g, "{}").replace(/\/+$/, "") || "/";
  return `${method.toUpperCase()} ${clean}`;
}

export interface ModeledOutcome {
  method: string;
  path: string;
  operationId?: string;
  resource: string;
  /** How check reached it, if it did. */
  reached?: "scenario" | "sweep";
  languages: string[];
  /** SDK-vs-HTTP findings on this operation. */
  findings: string[];
  /** Why it was not reached. */
  skipReason?: string;
}

export function buildCoverage(input: {
  modeled: ModeledOutcome[];
  refused: Omission[];
  waived: Omission[];
  oracleAvailable: boolean;
  oracleLog: Map<string, OracleOperationLog>;
  violations: RecordedViolation[];
  threshold: OmissionThreshold;
}): { operations: OperationCoverage[]; summary: CoverageSummary } {
  const logByRoute = new Map<string, OracleOperationLog>();
  for (const [key, log] of input.oracleLog) {
    const [method = "", ...rest] = key.split(" ");
    logByRoute.set(routeKey(method, rest.join(" ")), log);
  }
  const violationsByRoute = new Map<string, RecordedViolation[]>();
  for (const violation of input.violations) {
    const [method = "", ...rest] = violation.operation.split(" ");
    const key = routeKey(method, rest.join(" "));
    violationsByRoute.set(key, [...(violationsByRoute.get(key) ?? []), violation]);
  }

  const operations: OperationCoverage[] = input.modeled.map((row) => {
    const key = routeKey(row.method, row.path);
    const violations = violationsByRoute.get(key) ?? [];
    const log = logByRoute.get(key);
    const oracle: OperationCoverage["oracle"] = !input.oracleAvailable
      ? "unavailable"
      : violations.length
        ? "fail"
        : log
          ? "pass"
          : "not-observed";
    const causes = [...row.findings, ...violations.map((violation) => `oracle: ${violation.message}`)];
    const status: OperationStatus = causes.length
      ? "failed"
      : row.reached === "scenario"
        ? "proven"
        : row.reached === "sweep"
          ? "swept"
          : "skipped";
    return {
      operation: `${row.method.toUpperCase()} ${row.path}`,
      ...(row.operationId ? { operationId: row.operationId } : {}),
      resource: row.resource,
      status,
      languages: row.reached ? row.languages : [],
      oracle,
      causes: status === "skipped" ? [row.skipReason ?? "not exercised"] : [...new Set(causes)],
    };
  });
  const omittedRow = (row: Omission, waived: boolean): OperationCoverage => ({
    operation: `${row.method ? `${row.method.toUpperCase()} ` : ""}${row.path}`,
    status: "omitted",
    languages: [],
    oracle: input.oracleAvailable ? "not-observed" : "unavailable",
    causes: [row.reason],
    ...(waived ? { waived: true } : {}),
  });
  operations.push(...input.refused.map((row) => omittedRow(row, false)), ...input.waived.map((row) => omittedRow(row, true)));

  const count = (status: OperationStatus) => operations.filter((row) => row.status === status).length;
  const declared = operations.length;
  const proven = count("proven");
  const swept = count("swept");
  const omitted = input.refused.length;
  return {
    operations,
    summary: {
      declared,
      modeled: input.modeled.length,
      proven,
      swept,
      failed: count("failed"),
      skipped: count("skipped"),
      omitted,
      waived: input.waived.length,
      percent: declared ? oneDecimal(((proven + swept) / declared) * 100) : 100,
      omittedPercent: declared ? oneDecimal((omitted / declared) * 100) : 0,
      threshold: input.threshold.text,
      withinThreshold: withinOmissionThreshold(input.threshold, omitted, declared),
    },
  };
}

const LIST_CAP = 12;

function capped(rows: string[]): string[] {
  if (rows.length <= LIST_CAP) return rows;
  return [...rows.slice(0, LIST_CAP), `  ... and ${rows.length - LIST_CAP} more; --json lists every operation`];
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export function coverageLines(operations: OperationCoverage[], summary: CoverageSummary, sweepRan: boolean): string[] {
  const verified = summary.proven + summary.swept;
  const mark = summary.failed === 0 && summary.withinThreshold ? "✓" : "✗";
  const lines = [
    `${mark} ${verified} of ${plural(summary.declared, "declared operation")} verified (${summary.percent}%)`,
    `  proven   ${summary.proven}  TypeScript, Python and async Python matched HTTP in sampled scenarios`,
    `  swept    ${summary.swept}  ${sweepRan ? "TypeScript matched HTTP on one synthesized call each" : "sweep disabled"}`,
    `  failed   ${summary.failed}  a client or the raw-spec oracle disagreed`,
  ];
  lines.push(...capped(operations.filter((row) => row.status === "failed").map((row) => `  - ${row.operation}: ${row.causes[0] ?? "failed"}`)));
  lines.push(`  skipped  ${summary.skipped}  modeled and generated, not exercised`);
  lines.push(...capped(operations.filter((row) => row.status === "skipped").map((row) => `  - ${row.operation}: ${row.causes[0] ?? "not exercised"}`)));
  lines.push(`  omitted  ${summary.omitted + summary.waived}  declared by the spec, not modeled, never verified${summary.waived ? ` (${summary.waived} waived by overlay)` : ""}`);
  lines.push(...capped(operations.filter((row) => row.status === "omitted").map((row) => `  - ${row.waived ? "waived " : ""}${row.operation}: ${row.causes[0] ?? ""}`)));
  if (summary.omitted) {
    lines.push(summary.withinThreshold
      ? `  ${summary.omittedPercent}% of declared operations are omitted, within --max-omitted ${summary.threshold}`
      : `  ${summary.omittedPercent}% of declared operations are omitted, above --max-omitted ${summary.threshold}`);
  }
  return lines;
}

export function oracleLines(oracle: OracleSummary): string[] {
  if (oracle.status === "unavailable") {
    return [
      `${oracle.required ? "✗" : "-"} not run: ${oracle.reason ?? "no raw OpenAPI or Swagger document"}. The reference server is built from the same IR as the kit, so a construct the parser dropped is invisible to this run.`,
      ...(oracle.required ? ["  --require-oracle makes an unavailable oracle a failure"] : []),
    ];
  }
  const head = `${oracle.status === "pass" ? "✓" : "✗"} ${plural(oracle.requests, "request")} on ${plural(oracle.operationsObserved, "operation")} validated against the raw ${oracle.dialect === "swagger" ? "Swagger" : "OpenAPI"} document, ${plural(oracle.violations.length, "violation")}`;
  const excused = oracle.excused ?? [];
  return [
    head,
    ...capped(oracle.violations.map((row) => `  - ${row.operation}: ${row.message} (${row.phase}; sent by ${row.agents.join(", ")})`)),
    ...(excused.length
      ? [
        `  ${plural(excused.length, "rejection")} not counted: check built ${excused.length === 1 ? "that request" : "those requests"} itself without an input the kit exposes`,
        ...capped(excused.map((row) => `  - ${row.operation}: ${row.message} (${row.reason})`)),
      ]
      : []),
  ];
}

/** One line a reader can quote: what was proven, what was sampled, what was skipped and why. */
export function summaryLine(input: {
  summary: CoverageSummary;
  oracle: OracleSummary;
  /** Scenarios that ran, out of `proposed`. */
  scenarios: number;
  proposed: number;
  sampled: string[];
}): string {
  const { summary, oracle } = input;
  const parts = [
    `Proven: ${plural(summary.proven, "operation")} in 3 languages over ${input.scenarios} runnable of ${plural(input.proposed, "proposed scenario")}`,
    `Swept: ${plural(summary.swept, "operation")} in TypeScript only`,
    ...(summary.failed ? [`Failed: ${plural(summary.failed, "operation")}`] : []),
    `Sampled: ${input.sampled.length ? input.sampled.join(", ") : "nothing"}`,
    `Skipped: ${plural(summary.skipped, "modeled operation")} not exercised`,
    `Omitted: ${summary.omitted + summary.waived} of ${summary.declared} declared, not modeled and not verified`,
    oracle.status === "unavailable"
      ? `Oracle: not run${oracle.required ? ", required by --require-oracle" : ""}`
      : `Oracle: ${plural(oracle.requests, "request")} checked against the raw spec, ${plural(oracle.violations.length, "violation")}`,
  ];
  return `${parts.join(". ")}.`;
}
