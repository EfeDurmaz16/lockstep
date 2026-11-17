import { renderCause } from "./audit-difference.js";
import { AUDIT_RULES, NOT_COMPARED, ruleCounts, type NormalizationApplication } from "./audit-normalize.js";
import { NORMALIZE_RULES } from "./normalize.js";
import type { AuditFinding, AuditResult } from "./audit.js";

/** A rule application with the scenario it happened in. */
export interface AuditNormalizationRow extends NormalizationApplication {
  scenario: string;
  scenarioId?: string;
}

export function auditNormalizationRows(result: Pick<AuditResult, "runs">): AuditNormalizationRow[] {
  return result.runs.flatMap((run) =>
    (run.report.normalization ?? []).map((row) => ({
      ...row,
      scenario: run.scenario,
      ...(run.scenarioId ? { scenarioId: run.scenarioId } : {}),
    })),
  );
}

/** Rule catalog plus per-rule counts, for report.json. */
export function normalizationJson(rows: readonly AuditNormalizationRow[]): unknown {
  return {
    rules: ruleCounts(rows).map(({ rule, count }) => ({
      id: rule.id,
      family: rule.family,
      action: rule.action,
      removes: rule.removes,
      keeps: rule.keeps,
      applied: count,
    })),
    applications: rows,
    notCompared: NOT_COMPARED,
  };
}

function cell(value: string | undefined): string {
  return String(value ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");
}

function where(row: AuditNormalizationRow): string {
  return `${row.scenario} / ${row.step}${row.label ? ` / ${row.label}` : ""}`;
}

/** normalization.md: every rule, what it removes and keeps, and every time it fired. */
export function renderNormalization(rows: readonly AuditNormalizationRow[], exampleLimit = 50): string {
  const lines = [
    "# Normalization",
    "",
    "HTTP is the oracle. A live API is not reset between the HTTP run and the client run,",
    "so some differences are noise. These rules name that noise. Each one says which false",
    "positive it removes and which true positive it must not hide. Every time a rule waived",
    "a difference, it is listed below. What the audit does not compare at all is listed under",
    "Not compared.",
    "",
    "## Rules",
    "",
    "| Rule | Applied | Does | Removes | Never hides |",
    "| --- | ---: | --- | --- | --- |",
    ...ruleCounts(rows).map(({ rule, count }) =>
      `| ${rule.id} | ${count} | ${cell(rule.action)} | ${cell(rule.removes)} | ${cell(rule.keeps)} |`,
    ),
    "",
  ];
  const counted = rows.length;
  lines.push("## Applications", "");
  if (!counted) {
    lines.push("No rule waived a difference on this run.", "");
  } else {
    for (const rule of AUDIT_RULES) {
      const own = rows.filter((row) => row.rule === rule.id);
      if (!own.length) continue;
      lines.push(`### ${rule.id} (${own.length})`, "");
      lines.push("| Where | Path | HTTP | Client | Why |", "| --- | --- | --- | --- | --- |");
      for (const row of own.slice(0, exampleLimit)) {
        lines.push(`| ${cell(where(row))} | ${cell(row.path)} | ${cell(row.http)} | ${cell(row.client)} | ${cell(row.reason)} |`);
      }
      if (own.length > exampleLimit) lines.push("", `${own.length - exampleLimit} more in report.json.`);
      lines.push("");
    }
  }
  lines.push("## Not compared", "", ...NOT_COMPARED.map((item) => `- ${item}`), "");
  lines.push(
    "## Strict comparisons",
    "",
    "Everything not waived above is compared exactly.",
    "",
    "| Id | Applies | We do | We fail when |",
    "| --- | --- | --- | --- |",
    ...NORMALIZE_RULES.map((rule) => `| ${rule.id} | ${rule.applies} | ${cell(rule.action)} | ${cell(rule.fail_when)} |`),
    "",
  );
  return `${lines.join("\n")}\n`;
}

function findingRows(result: Pick<AuditResult, "runs">, finding: AuditFinding): AuditNormalizationRow[] {
  return auditNormalizationRows(result).filter((row) =>
    (finding.scenarioId ? row.scenarioId === finding.scenarioId : true) &&
    (finding.stepId && row.stepId ? row.stepId === finding.stepId : row.step === finding.step) &&
    (!finding.clientId || !row.clientId || row.clientId === finding.clientId),
  );
}

/** The --explain view: why each finding has its severity and confidence, then what was waived. */
export function renderExplain(result: Pick<AuditResult, "name" | "findings" | "runs">): string {
  const rows = auditNormalizationRows(result);
  const lines = [`# Explain: ${result.name}`, ""];
  if (!result.findings.length) {
    lines.push("No findings on the executed scenarios.", "");
  }
  for (const finding of result.findings) {
    lines.push(`## ${finding.id} ${finding.severity}, confidence ${finding.confidence}`, "");
    lines.push(`${finding.title}.`, "");
    lines.push(`- Cause: ${finding.cause}`);
    if (finding.difference) {
      lines.push(`- Where: ${finding.difference.path}`);
      lines.push(`- HTTP: ${finding.difference.http}`);
      lines.push(`- Client: ${finding.difference.client}`);
    }
    lines.push(`- Severity ${finding.severity}: ${finding.severityReason ?? "classified from the cause text"}`);
    lines.push(`- Impact: ${finding.impact}`);
    for (const reason of finding.confidenceReasons ?? []) lines.push(`- Confidence: ${reason}`);
    const others = (finding.differences ?? []).slice(1);
    if (others.length) {
      lines.push("", `Also different on this step (${others.length}):`, "");
      for (const item of others) lines.push(`- ${renderCause(item)}`);
    }
    const waived = findingRows(result, finding);
    if (waived.length) {
      lines.push("", "Waived on this step, so not part of the finding:", "");
      for (const row of waived) lines.push(`- ${row.rule} at ${row.path}: HTTP ${row.http}, client ${row.client}. ${row.reason}.`);
    }
    lines.push("");
  }
  lines.push("## Waived differences", "");
  if (!rows.length) {
    lines.push("No normalization rule fired.", "");
  } else {
    for (const { rule, count } of ruleCounts(rows)) {
      if (!count) continue;
      lines.push(`### ${rule.id}: ${count}`, "", `${rule.action} Never hides: ${rule.keeps}`, "");
      for (const row of rows.filter((item) => item.rule === rule.id)) {
        lines.push(`- ${where(row)}: ${row.path}, HTTP ${row.http}, client ${row.client}. ${row.reason}.`);
      }
      lines.push("");
    }
  }
  return `${lines.join("\n")}\n`;
}

/** One line for the CLI headline: how many differences the rules waived. */
export function normalizationSummary(result: Pick<AuditResult, "runs">): string | undefined {
  const rows = auditNormalizationRows(result);
  if (!rows.length) return undefined;
  const rules = new Set(rows.map((row) => row.rule)).size;
  return `  ${rows.length} differences waived by ${rules} normalization rule${rules === 1 ? "" : "s"} (normalization.md, or --explain)`;
}
