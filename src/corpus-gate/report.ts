import { STAGES, type GateChange, type GateManifest, type GateSummary, type GateTable, type GateVerdict, type SpecResult, type StageName, type StageResult } from "./types.js";

export function summarize(results: SpecResult[]): GateSummary {
  const passed = Object.fromEntries(STAGES.map((stage) => [stage, 0])) as Record<StageName, number>;
  const failureClasses: Record<string, number> = {};
  let green = 0;
  let operations = 0;
  let omitted = 0;
  let unmeasuredCount = 0;
  for (const result of results) {
    for (const stage of STAGES) if (result.stages[stage].status === "pass") passed[stage] += 1;
    if (!result.failure) green += 1;
    else {
      const key = `${result.failure.stage}: ${result.failure.class}`;
      failureClasses[key] = (failureClasses[key] ?? 0) + 1;
      if (result.failure.class === "budget" || result.failure.class === "missing") unmeasuredCount += 1;
    }
    operations += result.metrics.operations ?? 0;
    omitted += result.metrics.omitted ?? 0;
  }
  const sortedClasses = Object.fromEntries(Object.entries(failureClasses).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));
  return { specs: results.length, passed, green, failureClasses: sortedClasses, operations, omitted, unmeasured: unmeasuredCount };
}

function cell(result: StageResult): string {
  if (result.status === "pass") return "pass";
  if (result.status === "skipped") return result.class === "budget" || result.class === "missing" ? "unmeasured" : "-";
  return result.class ?? result.status;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function escape(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

function change(row: GateChange): string {
  const where = row.stage ? `${row.stage} ` : "";
  return `| ${row.id} | ${row.kind} | ${where}${escape(String(row.before))} -> ${escape(String(row.after))} | ${escape(row.detail)} |`;
}

/** The Markdown twin of a table. It is written for a reviewer, so the verdict comes first. */
export function renderMarkdown(table: GateTable, manifest?: GateManifest): string {
  const names = new Map(manifest?.specs.map((spec) => [spec.id, spec]));
  const { summary } = table;
  const lines: string[] = [];
  const commit = table.subject.gitCommit ? table.subject.gitCommit.slice(0, 12) : "unknown commit";
  lines.push(`# Corpus gate ${table.date} (${commit})`, "");
  const gate = table.gate;
  if (gate) {
    const against = gate.against ? ` against \`${gate.against}\`${gate.againstCommit ? ` (${gate.againstCommit.slice(0, 12)})` : ""}` : "";
    const over = overAllowance(gate);
    const verdict =
      gate.verdict === "baseline"
        ? "BASELINE: no earlier green table, so this table is the first bar."
        : gate.verdict === "green"
          ? `GREEN${against}: no spec got worse.`
          : over
            ? `RED${against}: ${over}; ${plural(gate.regressions.length, "regression")}.`
            : `RED${against}: ${plural(gate.regressions.length, "regression")}.`;
    lines.push(`Verdict: ${verdict}`, "");
    if (gate.verdict === "baseline" && over) lines.push(`Not a usable bar: ${over}.`, "");
  }
  lines.push(
    `Corpus ${table.corpus.version}, ${table.selection.mode} selection of ${summary.specs} specs (manifest sha256 ${table.corpus.manifestSha256.slice(0, 12)}).`,
    `Runner: Node ${table.runner.node} on ${table.runner.platform}-${table.runner.arch}, ${table.runner.jobs} jobs, check --limit ${table.runner.checkLimit}, ${Math.round(table.runner.wallSeconds)} s wall${table.runner.ci ? ", CI" : ", local"}.`,
    "",
    "| Stage | Specs passing |",
    "| --- | ---: |",
    ...STAGES.map((stage) => `| ${stage} | ${summary.passed[stage]}/${summary.specs} |`),
    `| all stages | ${summary.green}/${summary.specs} |`,
    "",
    `Operations kept: ${summary.operations}. Operations omitted: ${summary.omitted}. Unmeasured: ${summary.unmeasured}.`,
    "",
  );
  if (gate && gate.regressions.length) {
    lines.push("## Regressions", "", "| Spec | Kind | Change | Detail |", "| --- | --- | --- | --- |", ...gate.regressions.map(change), "");
  }
  if (gate?.accepted?.length) {
    lines.push("## Accepted on purpose (--accept)", "", "| Spec | Kind | Change | Detail |", "| --- | --- | --- | --- |", ...gate.accepted.map(change), "");
  }
  if (gate && gate.improvements.length) {
    lines.push("## Improvements", "", "| Spec | Kind | Change | Detail |", "| --- | --- | --- | --- |", ...gate.improvements.map(change), "");
  }
  if (gate?.changed?.length) {
    lines.push("## Failing differently (not counted)", "", "| Spec | Kind | Change | Detail |", "| --- | --- | --- | --- |", ...gate.changed.map(change), "");
  }
  if (gate && gate.notCompared.length) {
    lines.push("## Not compared", "", ...gate.notCompared.map((row) => `- ${row.id}: ${row.reason}`), "");
  }
  const classes = Object.entries(summary.failureClasses);
  if (classes.length) {
    lines.push("## First failure classes", "", "| Stage: class | Specs |", "| --- | ---: |", ...classes.map(([key, count]) => `| ${key} | ${count} |`), "");
  }
  lines.push(
    "## Specs",
    "",
    "| Spec | Band | Ops | Omitted | Parse | Generate | Typecheck | Python | Check | Seconds |",
    "| --- | --- | ---: | ---: | --- | --- | --- | --- | --- | ---: |",
  );
  for (const result of table.results) {
    const spec = names.get(result.id);
    const label = spec ? `[${result.id}](${spec.url})` : result.id;
    const typecheck = result.stages.typecheck.status === "fail" && result.metrics.typeErrors ? `${result.metrics.typeErrors} errors` : cell(result.stages.typecheck);
    const omitted = result.metrics.omittedByClass
      ? `${result.metrics.omitted} (${Object.entries(result.metrics.omittedByClass).map(([key, count]) => `${key} ${count}`).join(", ")})`
      : String(result.metrics.omitted ?? "-");
    lines.push(
      `| ${label} | ${result.band} | ${result.metrics.operations ?? "-"} | ${omitted} | ${cell(result.stages.parse)} | ${cell(result.stages.generate)} | ${typecheck} | ${cell(result.stages.python)} | ${cell(result.stages.check)} | ${Math.round(result.seconds)} |`,
    );
  }
  lines.push("");
  const failures = table.results.filter((result) => result.failure && result.failure.class !== "budget" && result.failure.class !== "missing");
  if (failures.length) {
    lines.push("## First failure per spec", "");
    for (const result of failures) {
      const failure = result.failure as { stage: StageName; class: string };
      const detail = result.stages[failure.stage].detail;
      lines.push(`- ${result.id}: ${failure.stage} ${failure.class}${detail ? `. ${escape(detail)}` : ""}`);
    }
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

/** Text naming an uncompared count over its allowance, or undefined when within it. */
function overAllowance(gate: GateVerdict): string | undefined {
  const uncompared = gate.uncompared;
  if (!uncompared || uncompared.ids.length <= uncompared.allowed) return undefined;
  return `${uncompared.ids.length} specs not compared (re-pinned or input unavailable), more than the ${uncompared.allowed} allowed`;
}

/** Short text for the terminal and the CI job summary. */
export function renderVerdict(table: GateTable): string {
  const gate = table.gate;
  if (!gate) return "no comparison ran\n";
  const over = overAllowance(gate);
  const unavailable = gate.inputUnavailable?.length ? `; ${gate.inputUnavailable.length} inputs unavailable (${gate.inputUnavailable.join(", ")})` : "";
  const tail = `${unavailable}${over ? `; ${over}` : ""}`;
  const head =
    gate.verdict === "baseline" || (gate.verdict === "red" && gate.against === undefined && gate.againstCommit === undefined && !gate.regressions.length)
      ? `corpus gate: ${gate.verdict === "baseline" ? "BASELINE" : "RED"} (no earlier green table)${tail}`
      : `corpus gate: ${gate.verdict.toUpperCase()}${gate.against ? ` against ${gate.against}` : ""}: ${plural(gate.regressions.length, "regression")}, ${plural(gate.improvements.length, "improvement")}, ${gate.notCompared.length} not compared${gate.changed?.length ? `, ${gate.changed.length} failing differently` : ""}${gate.accepted?.length ? `, ${gate.accepted.length} accepted` : ""}${tail}`;
  const line = (label: string) => (row: GateChange) => `  ${label} ${row.id}: ${row.stage ? `${row.stage} ` : ""}${row.before} -> ${row.after}. ${row.detail}`;
  const rows = gate.regressions.map(line("worse "));
  const accepted = (gate.accepted ?? []).map(line("accept"));
  const better = gate.improvements.map((row) => `  better ${row.id}: ${row.stage ? `${row.stage} ` : ""}${row.before} -> ${row.after}`);
  const changed = (gate.changed ?? []).map(line("differ"));
  return `${[head, ...rows, ...accepted, ...better, ...changed].join("\n")}\n`;
}
