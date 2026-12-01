/**
 * Coverage: what a run proved per operation and subject (DESIGN 4.10).
 *
 * One cell per (operation, subject of the run). An operation is "proven" only when every subject
 * of the run is proven for it; one absent toolchain therefore leaves every operation short of
 * "proven", and the report says so instead of rounding up.
 *
 * Pure: the same plan and calls give the same rows. Nothing here decides whether a run fails;
 * that is the gating rule in verdict.ts.
 */
import type { Blame } from "../findings/types.js";
import type { OperationKey } from "../match/key.js";
import type { JudgeStage, StageState } from "../judge/types.js";
import type { NotProvable, SubjectId } from "../subjects/types.js";
import type { CheckPlan } from "../engine/types.js";
import type { CellState, Coverage, CoverageCall, CoverageCell, CoverageSummary, OperationRow } from "./types.js";

/** A finding with one of these blames names a party that must fix something: the pair did not just stay unproven, it failed. */
const PARTY_BLAMES: readonly Blame[] = ["sdk", "cli", "mcp", "docs", "api"];

/** The order in which one stage's states of several calls are merged: a failure anywhere is a failure. */
const STAGE_RANK: Record<StageState, number> = { "not-applicable": 0, skipped: 1, pass: 2, fail: 3 };

interface Tally {
  calls: number;
  judged: number;
  proven: number;
  errorPath: number;
  blamed: boolean;
  /** A call of the pair carries a finding that fails the run. */
  gated: boolean;
  reason?: NotProvable;
  detail?: string;
  stages: Partial<Record<JudgeStage, StageState>>;
}

function emptyTally(): Tally {
  return { calls: 0, judged: 0, proven: 0, errorPath: 0, blamed: false, gated: false, stages: {} };
}

/**
 * The operation a call counts for. A kit call names it. A docs fence names its own key
 * ("README.md:70"), so the operation is the one its first recorded request routes to.
 */
function operationOf(plan: CheckPlan, known: ReadonlySet<string>, entry: CoverageCall): string | undefined {
  if (known.has(entry.call.operationKey)) return entry.call.operationKey;
  if (entry.result.kind !== "ran") return undefined;
  for (const record of entry.result.records) {
    const match = plan.contract.route(record.exchange.request.method, record.exchange.request.path);
    if (match.kind === "match") return match.value;
  }
  return undefined;
}

function failedStages(stages: Partial<Record<JudgeStage, StageState>>): string[] {
  return (Object.keys(stages) as JudgeStage[]).filter((stage) => stages[stage] === "fail").sort();
}

function stateOf(tally: Tally | undefined, planned: { reason: NotProvable; detail: string } | undefined): Pick<CoverageCell, "state" | "reason" | "detail"> {
  if (!tally || tally.calls === 0) {
    if (planned) return { state: planned.reason === "no-binding" ? "not-implemented" : "not-provable", reason: planned.reason, detail: planned.detail };
    return { state: "not-run" };
  }
  // A finding that fails the run on one call of the pair: the pair is not proven, whatever its other calls showed.
  if (tally.gated) return { state: "failed" };
  if (tally.proven > 0) return { state: "proven" };
  if (tally.blamed) return { state: "failed" };
  if (tally.judged > 0 && tally.errorPath === tally.judged) return { state: "error-path-only", detail: "every judged call ended in a declared error answer" };
  if (tally.reason !== undefined) {
    return { state: tally.reason === "no-binding" ? "not-implemented" : "not-provable", reason: tally.reason, ...(tally.detail ? { detail: tally.detail } : {}) };
  }
  if (tally.judged > 0) {
    const failed = failedStages(tally.stages);
    return { state: "not-provable", detail: failed.length ? `judged, not proven: stage ${failed.join(", ")} did not pass and no party is blamed for it` : "judged, not proven: no call ended in a 2xx answer with every stage passing" };
  }
  return { state: "not-provable", detail: "the call ran and was not judged" };
}

function provabilityOf(proven: number): 0 | 0.5 | 1 {
  return proven >= 2 ? 1 : proven === 1 ? 0.5 : 0;
}

function rowStatus(states: readonly CellState[]): OperationRow["status"] {
  if (states.includes("failed")) return "failed";
  if (states.length > 0 && states.every((state) => state === "proven")) return "proven";
  if (states.includes("proven")) return "partial";
  return "not-provable";
}

/** The subjects of a run in plan order; a subject that made a call and is not in the plan comes after them. */
function subjectsOf(plan: CheckPlan, calls: readonly CoverageCall[]): SubjectId[] {
  const out: SubjectId[] = [];
  for (const id of [...plan.subjects.map((subject) => subject.id), ...calls.map((entry) => entry.subject)]) if (!out.includes(id)) out.push(id);
  return out;
}

/**
 * `failing` holds the judge's fingerprints of the findings that fail the run (verdict.ts
 * `failingFingerprints`). Without it no pair is failed for a finding next to a proven call.
 */
export function buildCoverage(plan: CheckPlan, calls: readonly CoverageCall[], failing: ReadonlySet<string> = new Set()): Coverage {
  const keys = plan.contract.keys();
  const known = new Set<string>(keys);
  const subjects = subjectsOf(plan, calls);

  const tallies = new Map<string, Tally>();
  const tallyOf = (operation: string, subject: SubjectId): Tally => {
    const id = `${subject}\u0000${operation}`;
    let tally = tallies.get(id);
    if (!tally) tallies.set(id, (tally = emptyTally()));
    return tally;
  };
  for (const entry of calls) {
    const operation = operationOf(plan, known, entry);
    if (operation === undefined) continue;
    const tally = tallyOf(operation, entry.subject);
    tally.calls += 1;
    if (entry.result.kind === "not-provable") {
      if (tally.reason === undefined) {
        tally.reason = entry.result.reason;
        tally.detail = entry.result.detail;
      }
      continue;
    }
    const judged = entry.judged;
    if (!judged) continue;
    tally.judged += 1;
    if (judged.proven) tally.proven += 1;
    if (judged.errorPathOnly) tally.errorPath += 1;
    if (judged.findings.some((finding) => PARTY_BLAMES.includes(finding.blame))) tally.blamed = true;
    if (judged.findings.some((finding) => failing.has(finding.fingerprint))) tally.gated = true;
    for (const stage of Object.keys(judged.stages) as JudgeStage[]) {
      const next = judged.stages[stage];
      const before = tally.stages[stage];
      if (before === undefined || STAGE_RANK[next] > STAGE_RANK[before]) tally.stages[stage] = next;
    }
  }

  // Why an operation got no call at all, from the plan: no contract-valid input, or a flow that could not be planned.
  const planned = new Map<string, { reason: NotProvable; detail: string }>();
  for (const row of plan.flows.unplanned) if (!planned.has(row.operationKey)) planned.set(row.operationKey, { reason: row.reason, detail: row.detail });
  for (const row of plan.cases.skipped) planned.set(row.operationKey, { reason: "no-input", detail: row.reason });

  const cells: CoverageCell[] = [];
  const operations: OperationRow[] = [];
  for (const key of keys) {
    const row: OperationRow = { operation: key, status: "not-provable", provability: 0, subjects: [] };
    const operationId = plan.contract.operation(key as OperationKey)?.node.operationId?.value;
    if (operationId !== undefined) row.operationId = operationId;
    let weakest = Number.POSITIVE_INFINITY;
    for (const subject of subjects) {
      const tally = tallies.get(`${subject}\u0000${key}`);
      const state = stateOf(tally, planned.get(key));
      const cell: CoverageCell = {
        operationKey: key,
        subject,
        state: state.state,
        cases: tally?.calls ?? 0,
        proven: tally?.proven ?? 0,
        judged: (tally?.judged ?? 0) > 0,
        stages: tally?.stages ?? {},
        ...(state.reason !== undefined ? { reason: state.reason } : {}),
        ...(state.detail !== undefined ? { detail: state.detail } : {}),
      };
      cells.push(cell);
      weakest = Math.min(weakest, cell.proven);
      row.subjects.push({ subject, status: cell.state, judged: cell.judged, cases: cell.cases, proven: cell.proven, ...(cell.reason !== undefined ? { reason: cell.reason } : {}) });
    }
    row.status = rowStatus(row.subjects.map((subject) => subject.status));
    row.provability = subjects.length === 0 ? 0 : provabilityOf(weakest);
    operations.push(row);
  }

  // Operations the spec declares and the graph could not model: named, never counted as proven.
  const seen = new Set<string>(known);
  for (const diagnostic of plan.contract.graph.diagnostics) {
    if (diagnostic.severity !== "operation") continue;
    const name = diagnostic.operation ?? (diagnostic.method && diagnostic.path ? `${diagnostic.method.toUpperCase()} ${diagnostic.path}` : undefined);
    if (name === undefined || seen.has(name)) continue;
    seen.add(name);
    operations.push({
      operation: name,
      status: "omitted",
      provability: 0,
      subjects: subjects.map((subject) => ({ subject, status: "not-run" as const, judged: false, cases: 0, proven: 0, reason: diagnostic.code })),
    });
  }

  return { operations, cells, summary: summarize(operations, cells, subjects) };
}

function summarize(operations: readonly OperationRow[], cells: readonly CoverageCell[], subjects: readonly SubjectId[]): CoverageSummary {
  const count = (status: OperationRow["status"]): number => operations.filter((row) => row.status === status).length;
  const bySubject: CoverageSummary["bySubject"] = {};
  for (const subject of subjects) bySubject[subject] = { proven: 0, judged: 0, notProvable: 0 };
  for (const cell of cells) {
    const row = bySubject[cell.subject]!;
    if (cell.state === "proven") row.proven += 1;
    if (cell.judged) row.judged += 1;
    if (cell.state === "not-provable" || cell.state === "not-implemented" || cell.state === "not-run") row.notProvable += 1;
  }
  const total = operations.reduce((sum, row) => sum + row.provability, 0);
  return {
    operations: operations.length,
    proven: count("proven"),
    partial: count("partial"),
    failed: count("failed"),
    notProvable: count("not-provable"),
    omitted: count("omitted"),
    provabilityIndex: operations.length === 0 ? 0 : Math.round((total / operations.length) * 10_000) / 10_000,
    bySubject,
  };
}

/** True when the report may say "verified" and "100%": there is at least one operation and every row is proven. */
export function everyOperationProven(operations: readonly OperationRow[]): boolean {
  return operations.length > 0 && operations.every((row) => row.status === "proven");
}
