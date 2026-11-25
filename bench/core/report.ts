// Text output of a run, a selftest, a lint and a guard result.
import type { LintResult } from "./lint.js";
import type { RunResult } from "./runner.js";
import type { AreaScore } from "./scorecard.js";
import type { SelftestResult } from "./selftest.js";

const pct = (value: number): string => `${(value * 100).toFixed(0)}%`;

function areaLine(score: AreaScore): string {
  const bf = `${score.buyerFirst.pass}/${score.buyerFirst.applicable} (need ${score.buyerFirst.required})`;
  return [
    score.area.padEnd(16),
    String(score.rows).padStart(4),
    String(score.pass).padStart(5),
    String(score.partial).padStart(5),
    String(score.fail).padStart(5),
    String(score.unknown).padStart(5),
    String(score.notApplicable).padStart(4),
    String(score.missingCriteria.length).padStart(6),
    pct(score.score).padStart(6),
    bf.padStart(14),
    `  ${score.grade}`,
  ].join(" ");
}

export function formatScorecard(result: RunResult, options: { rows?: boolean } = {}): string {
  const lines: string[] = [];
  const plan = [result.plan.areas ? `areas ${result.plan.areas.join(",")}` : "", result.plan.ids ? `ids ${result.plan.ids.join(",")}` : "", result.plan.owner !== undefined ? `owner PR ${result.plan.owner}` : ""].filter(Boolean).join(", ");
  lines.push(`bench run, tier ${result.tier}${plan ? ` (${plan})` : ""}, commit ${result.commit.slice(0, 9)}${result.dirty ? " (dirty)" : ""}`);
  lines.push(`subjects: ${result.subjects.map((subject) => `${subject.label}${subject.real ? " [real]" : ""}`).join("; ") || "none"}`);
  for (const missing of result.unresolved) lines.push(`  not resolved: ${missing.spec}: ${missing.reason}`);
  lines.push("");
  lines.push(`${"area".padEnd(16)} rows  pass  part  fail  unkn   na nocrit  score  buyer-first     grade`);
  for (const score of result.areas) lines.push(areaLine(score));
  const total = result.areas.reduce((sum, score) => sum + score.rows, 0);
  const missing = result.areas.reduce((sum, score) => sum + score.missingCriteria.length, 0);
  lines.push(`${"total".padEnd(16)} ${String(total).padStart(4)}   rows with no criterion: ${missing}`);
  // Old run files (before the reference line) have no references.
  const references = result.references ?? [];
  if (references.length) {
    lines.push("");
    lines.push("reference (the same rubric and criteria on the best public SDK of the surface; not a bar):");
    for (const reference of references) lines.push(`  ${reference.area.padEnd(16)} ${reference.line}`);
  }
  const warnings = result.areas.flatMap((score) => score.warnings.map((warning) => `${score.area}: ${warning}`));
  if (warnings.length) {
    lines.push("");
    lines.push("warnings:");
    for (const warning of [...new Set(warnings)].slice(0, 30)) lines.push(`  ${warning}`);
  }
  if (result.verdicts.length) {
    lines.push("");
    lines.push("verdicts:");
    const label = new Map(result.subjects.map((subject) => [subject.id, subject.label]));
    for (const verdict of result.verdicts) lines.push(`  ${verdict.status.padEnd(14)} ${verdict.criterion.padEnd(26)} ${(label.get(verdict.subject) ?? verdict.subject).padEnd(22)} ${verdict.note}`);
  }
  if (options.rows) {
    for (const score of result.areas) {
      lines.push("");
      lines.push(`${score.area}:`);
      for (const [row, status] of Object.entries(score.perRow)) lines.push(`  ${status.padEnd(14)} ${row}${score.missingCriteria.includes(row as never) ? "  (no criterion)" : score.notRun.includes(row as never) ? "  (not run)" : ""}`);
    }
  }
  if (result.facts.length) {
    lines.push("");
    lines.push("facts:");
    const label = new Map(result.subjects.map((subject) => [subject.id, subject.label]));
    for (const fact of result.facts) {
      lines.push(`  ${fact.ok ? "ok   " : "FALSE"} ${fact.fact} on ${label.get(fact.subject) ?? fact.subject}: ${fact.note}`);
      for (const reading of fact.readings) lines.push(`        ${reading.source.padEnd(11)} ${reading.value ?? `(unreadable: ${reading.unreadable})`}`);
    }
  }
  lines.push("");
  const budget = result.budget.limitMs ? `budget ${Math.round(result.budget.limitMs / 1000)} s: ${result.budget.ok ? "within" : "OVER"}` : "budget: not gated";
  lines.push(`tier time ${(result.wallMs / 1000).toFixed(1)} s, ${budget}`);
  lines.push("slowest:");
  for (const item of result.budget.slowest) lines.push(`  ${(item.ms / 1000).toFixed(1).padStart(7)} s  ${item.what}`);
  return `${lines.join("\n")}\n`;
}

export function formatSelftest(result: SelftestResult): string {
  const lines = [`selftest: ${result.criteria} criteria, ${result.fixtures} red fixtures`];
  for (const row of result.rows) lines.push(`  ${(row.got === "fail" ? "red" : `NOT RED (${row.got})`).padEnd(24)} ${row.criterion} / ${row.fixture}: ${row.describe}`);
  if (result.noFixture.length) lines.push(`no red fixture: ${result.noFixture.join(", ")}`);
  if (result.notApplied.length) lines.push(`mutations that did not apply: ${result.notApplied.map((row) => `${row.criterion}/${row.fixture} (${row.mutation})`).join(", ")}`);
  if (result.neverGreen.length) lines.push(`never green on a base subject (reported, not gating): ${result.neverGreen.join(", ")}`);
  lines.push(result.ok ? "selftest: every red fixture is red" : `selftest: FAILED (${result.notRed.length} not red, ${result.notApplied.length} not applied, ${result.noFixture.length} without a fixture)`);
  return `${lines.join("\n")}\n`;
}

export function formatLint(result: LintResult): string {
  const lines = result.problems.map((problem) => `  ${problem.rule.padEnd(12)} ${problem.message}`);
  for (const note of result.notes) lines.push(`  note: ${note}`);
  lines.unshift(result.ok ? "bench lint: ok" : `bench lint: ${result.problems.length} problems`);
  return `${lines.join("\n")}\n`;
}
