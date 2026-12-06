// The judged org report (design PR 10 section 3.10): PR 2's facts report embedded unchanged, plus every candidate
// with its disposition, the operation matrix, the checks, the score, the ledger, the story and the method page.
// The JSON is the contract the page, the text, the fleet view and the dashboard all read.
import { canonicalJson, sha256Canonical } from "../../corpus-registry.js";
import { byText, compareJudged, compareNotJudged } from "../judged/order.js";
import type { FamilyReference } from "../judged/reference.js";
import type { CheckResult, OrgScore } from "../judged/score.js";
import type { JudgedFinding, JudgedLedgerSummary, JudgedLimits, JudgedMatrix, NotJudged } from "../judged/types.js";
import { toJson, type OrgFactsReport } from "./facts.js";
import type { Correction, MethodPage } from "./method.js";
import { buildStory, type Story } from "./story.js";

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

export function orderFindings(findings: readonly JudgedFinding[]): JudgedFinding[] {
  return [...findings].sort(compareJudged);
}

export function orderNotJudged(rows: readonly NotJudged[]): NotJudged[] {
  return [...rows].sort(compareNotJudged);
}

function orderCorrections(rows: readonly Correction[]): Correction[] {
  return [...rows].sort((a, b) => byText(a.date, b.date) || byText(a.fingerprint ?? "", b.fingerprint ?? "") || byText(a.was, b.was));
}

/**
 * Adds the schema, the story, the corrections, the privacy line and the digest, and puts the findings, the not-judged
 * rows and the corrections in their one order. `parts.method` comes from buildMethod (it needs the probe list, which
 * the report does not hold); design 3.10 omitted it from parts and had no way to build it.
 */
export function buildReportModel(parts: Omit<JudgedReport, "schema" | "digest" | "story" | "privacy" | "corrections">, extra: { corrections: Correction[] }): JudgedReport {
  const body = {
    ...parts,
    schema: "lockstep.org-report/v2" as const,
    findings: orderFindings(parts.findings),
    notJudged: orderNotJudged(parts.notJudged),
    corrections: orderCorrections(extra.corrections),
    privacy: "private" as const,
  };
  const withStory = { ...body, story: buildStory(body) };
  return { ...withStory, digest: reportDigest(withStory) };
}

/**
 * Paths left out of the digest: when the report was made, by which build, how long it took, and the command line
 * (design 4.1: no timestamp, no duration and no path of the local machine enters the digest; the command line holds
 * --out and the source folders as typed). Design 3.10 names the first three; the embedded facts report and the
 * proofs carry the same kinds of value, so they are left out too. `[]` walks every item of an array.
 */
export const DIGEST_EXCLUDED: readonly string[] = Object.freeze([
  "digest",
  "generatedAt",
  "tool.version",
  "limits.wallMs",
  "facts.generatedAt",
  "facts.tool.version",
  "facts.command",
  "facts.inventory.scannedAt",
  "facts.inventory.limits.wallMs",
  "facts.inventory.limits.restRemaining",
  "facts.inventory.limits.restResetAt",
  "facts.inventory.apis[].surfaces[].registry.checkedAt",
  "findings[].fix.proof.ranAt",
]);

function dropPath(value: unknown, path: readonly string[]): void {
  if (!value || typeof value !== "object" || !path.length) return;
  const [head, ...rest] = path as [string, ...string[]];
  const many = head.endsWith("[]");
  const key = many ? head.slice(0, -2) : head;
  const record = value as Record<string, unknown>;
  if (!rest.length && !many) {
    delete record[key];
    return;
  }
  const next = record[key];
  if (many) {
    if (Array.isArray(next)) for (const item of next) dropPath(item, rest);
    return;
  }
  dropPath(next, rest);
}

/** sha256 over the canonical JSON of the report without the paths of DIGEST_EXCLUDED. A full report may be passed. */
export function reportDigest(report: Omit<JudgedReport, "digest"> | JudgedReport): string {
  const doc = JSON.parse(canonicalJson(report)) as Record<string, unknown>;
  for (const path of DIGEST_EXCLUDED) dropPath(doc, path.split("."));
  return sha256Canonical(doc);
}

/** 2-space, sorted keys, trailing newline (the facts report's serializer, so both files read alike). */
export function toJudgedJson(report: JudgedReport): string {
  return toJson(report);
}
