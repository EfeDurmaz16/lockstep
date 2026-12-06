// The judged org report (design PR 10 section 3.10): PR 2's facts report embedded unchanged, plus every candidate
// with its disposition, the operation matrix, the checks, the score, the ledger, the story and the method page.
// The JSON is the contract the page, the text, the fleet view and the dashboard all read.
import type { FamilyReference } from "../judged/reference.js";
import type { CheckResult, OrgScore } from "../judged/score.js";
import type { JudgedFinding, JudgedLedgerSummary, JudgedLimits, JudgedMatrix, NotJudged } from "../judged/types.js";
import type { OrgFactsReport } from "./facts.js";
import type { Correction, MethodPage } from "./method.js";
import type { Story } from "./story.js";

/** A reference as the report keeps it: no in-memory model, markers, deprecation set or line map; the deprecation count instead. */
export type ReportedReference = Omit<FamilyReference, "model" | "markers" | "deprecated" | "lines"> & { deprecatedCount: number };

export interface JudgedReport {
  schema: "lockstep.org-report/v2";
  tool: { name: "lockstep"; version: string; judgeVersion: number; scoreAlgorithm: number };
  generatedAt: string;
  /** PR 2's facts report, embedded unchanged: inventory, facts, notCompared, probe, notes. */
  facts: OrgFactsReport;
  references: ReportedReference[];
  /** Every candidate with its disposition. Shown first, then facts, then hidden; each group sorted by severity, kind, surface, operation. */
  findings: JudgedFinding[];
  notJudged: NotJudged[];
  /** Every family's columns and operation rows; the fleet view's surfaces and matrix are made from this. */
  matrix: JudgedMatrix;
  checks: CheckResult[];
  score: OrgScore;
  ledger: JudgedLedgerSummary;
  story: Story;
  method: MethodPage;
  corrections: Correction[];
  limits: JudgedLimits;
  /** sha256 over the canonical JSON of everything above except generatedAt, limits.wallMs and tool.version. */
  digest: string;
  /** Shown on the first line of the page. */
  privacy: "private";
}

/**
 * Adds the schema, the story, the corrections, the privacy line and the digest. `parts.method` comes from buildMethod
 * (it needs the probe list, which the report does not hold); design 3.10 omitted it from parts and had no way to build it.
 */
export function buildReportModel(parts: Omit<JudgedReport, "schema" | "digest" | "story" | "privacy" | "corrections">, extra: { corrections: Correction[] }): JudgedReport {
  void parts;
  void extra;
  throw new Error("PR 10 stage R not built: buildReportModel");
}

export function reportDigest(report: Omit<JudgedReport, "digest">): string {
  void report;
  throw new Error("PR 10 stage R not built: reportDigest");
}

/** 2-space, sorted keys, trailing newline. */
export function toJudgedJson(report: JudgedReport): string {
  void report;
  throw new Error("PR 10 stage R not built: toJudgedJson");
}
