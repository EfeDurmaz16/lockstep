// Scorecard: rows to row verdicts, row verdicts to an area score and grade. The denominator is the
// rubric row file, never the list of criteria that exist.
import { buyerFirstRequired, gradeArea, type Grade, type GradePolicy } from "./policy.js";
import type { Area, CriterionId, Rubric, Subject, Verdict, VerdictStatus } from "./types.js";

export interface AreaScore {
  area: Area;
  /** Rows in the rubric file. */
  rows: number;
  /** Rows minus not-applicable. */
  applicable: number;
  pass: number;
  partial: number;
  fail: number;
  unknown: number;
  notApplicable: number;
  /** Rows with no criterion (counted in unknown). */
  missingCriteria: CriterionId[];
  /** Rows that have a criterion this plan did not run (counted in unknown; the grade is then "ungraded"). */
  notRun: CriterionId[];
  /** (pass + 0.5 x partial) / applicable; 0 when applicable is 0. */
  score: number;
  buyerFirst: { pass: number; applicable: number; required: number };
  grade: Grade;
  perRow: Record<string, VerdictStatus>;
  subjects: string[];
  warnings: string[];
}

const WORST: readonly VerdictStatus[] = ["fail", "unknown", "partial", "pass"];

/**
 * One row over several subjects: the worst status wins (fail, unknown, partial, pass). not-applicable
 * only when it is not-applicable on every subject. No verdict at all is unknown.
 */
export function rowVerdict(verdicts: readonly Verdict[]): VerdictStatus {
  const applicable = verdicts.filter((verdict) => verdict.status !== "not-applicable");
  if (verdicts.length === 0) return "unknown";
  if (applicable.length === 0) return "not-applicable";
  for (const status of WORST) if (applicable.some((verdict) => verdict.status === status)) return status;
  return "unknown";
}

export interface ScoreOptions {
  /** Rows that have a criterion at all (registry). */
  withCriterion: ReadonlySet<string>;
  /** Rows whose criterion this plan ran. Default: every row with a criterion. */
  ran?: ReadonlySet<string>;
  /** The plan was filtered (--id, --owner): the area is reported, never graded. */
  partialPlan?: boolean;
}

export function scoreArea(rubric: Rubric, verdicts: readonly Verdict[], subjects: readonly Subject[], policy: GradePolicy, options: ScoreOptions): AreaScore {
  const perRow: Record<string, VerdictStatus> = {};
  const missingCriteria: CriterionId[] = [];
  const notRun: CriterionId[] = [];
  const ran = options.ran ?? options.withCriterion;
  let bfPass = 0;
  let bfApplicable = 0;
  for (const row of rubric.rows) {
    let status: VerdictStatus;
    if (!options.withCriterion.has(row.id)) {
      missingCriteria.push(row.id);
      status = "unknown";
    } else if (!ran.has(row.id)) {
      notRun.push(row.id);
      status = "unknown";
    } else {
      status = rowVerdict(verdicts.filter((verdict) => verdict.criterion === row.id));
    }
    perRow[row.id] = status;
    if (row.buyerFirst && status !== "not-applicable") {
      bfApplicable += 1;
      if (status === "pass") bfPass += 1;
    }
  }
  const count = (status: VerdictStatus): number => Object.values(perRow).filter((value) => value === status).length;
  const notApplicable = count("not-applicable");
  const applicable = rubric.rows.length - notApplicable;
  const pass = count("pass");
  const partial = count("partial");
  const score = applicable === 0 ? 0 : (pass + 0.5 * partial) / applicable;
  const buyerFirst = { pass: bfPass, applicable: bfApplicable, required: buyerFirstRequired(bfApplicable, policy) };
  const real = subjects.some((subject) => subject.real);
  const warnings: string[] = [];
  if (rubric.rows.length > 0 && notApplicable / rubric.rows.length > policy.naWarnShare) warnings.push(`${notApplicable} of ${rubric.rows.length} rows are not-applicable (more than ${Math.round(policy.naWarnShare * 100)}%)`);
  if (!real) warnings.push("no real subject: house fixtures and traps can fail a row but never grade an area");
  if (notRun.length) warnings.push(`${notRun.length} rows with a criterion were not run by this plan`);
  if (options.partialPlan) warnings.push("a filtered plan (--id or --owner) is reported, never graded");
  const grade = notRun.length || options.partialPlan ? "ungraded" : gradeArea({ area: rubric.area, score, applicable, buyerFirst }, real, policy);
  return {
    area: rubric.area,
    rows: rubric.rows.length,
    applicable,
    pass,
    partial,
    fail: count("fail"),
    unknown: count("unknown"),
    notApplicable,
    missingCriteria,
    notRun,
    score,
    buyerFirst,
    grade,
    perRow,
    subjects: subjects.map((subject) => subject.id),
    warnings,
  };
}
