import { COMPARE_FAMILIES, COMPARE_INSTRUMENTS } from "./compare-spec.js";

export const SCORECARD_PATH = "experiments/compare/SCORECARD.md";

export const SCORECARD_EVIDENCE = [
  "experiments/compare/b-model/REPORT.md",
  "experiments/compare/b/REPORT.md",
  "experiments/compare/b-k10/REPORT.md",
  "experiments/compare/c6/REPORT.md",
  "experiments/benchmark/s7/REPORT.md",
  "experiments/compare/mech/REPORT.md",
  "experiments/compare/fresh/REPORT.md",
  "docs/compare-spec.md",
  "docs/limitations.md",
] as const;

export function scorecardIssues(markdown: string): string[] {
  const issues: string[] = [];
  for (const id of COMPARE_INSTRUMENTS) {
    if (!markdown.includes(`| ${id} |`)) issues.push(`missing instrument ${id}`);
  }
  for (const family of COMPARE_FAMILIES) {
    if (!markdown.includes(family)) issues.push(`missing family ${family}`);
  }
  for (const path of SCORECARD_EVIDENCE) {
    if (!markdown.includes(path)) issues.push(`missing evidence link ${path}`);
  }
  if (!/NOT COMPARABLE/.test(markdown)) issues.push("vendor task cells must say NOT COMPARABLE");
  if (!/25\/27/.test(markdown) || !/21\/27/.test(markdown)) {
    issues.push("B-model must report both 25/27 before and 21/27 after");
  }
  if (!/2\/5 vs 3\/5/.test(markdown) || !/2\/6 vs 3\/6/.test(markdown)) {
    issues.push("must report the two raw-fetch losses on polar and square");
  }
  if (!/0\/5/.test(markdown) || !/1\/1/.test(markdown) || !/2\/4/.test(markdown)) {
    issues.push("must report panel MB per family 1, 2, and 4");
  }
  if (!/^## Supported sentence/m.test(markdown)) issues.push("missing one supported sentence");
  const eRows = markdown.split("\n").filter((line) => line.includes("11ms") && line.includes("|") && /days|E /.test(line));
  if (eRows.length) issues.push("must not print regenerate time in the freshness days column");
  if (!/no number/.test(markdown)) issues.push("freshness must keep no-number cells");
  return issues;
}
