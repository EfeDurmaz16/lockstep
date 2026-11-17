import { STAGES, type GateChange, type GateManifest, type GateSummary, type GateTable, type SpecResult, type StageName, type StageResult } from "./types.js";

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
    const verdict =
      gate.verdict === "baseline"
        ? gate.maxUnavailable !== undefined
        ? `RED: ${gate.inputUnavailable?.length ?? 0} inputs unavailable, more than the ${gate.maxUnavailable} allowed.`
        : "BASELINE: no earlier green table, so this table is the first bar."
        : gate.verdict === "green"
          ? `GREEN${against}: no spec got worse.`
          : gate.maxUnavailable !== undefined
            ? `RED${against}: ${gate.inputUnavailable?.length ?? 0} inputs unavailable, more than the ${gate.maxUnavailable} allowed; ${plural(gate.regressions.length, "regression")}.`
            : `RED${against}: ${plural(gate.regressions.length, "regression")}.`;
    lines.push(`Verdict: ${verdict}`, "");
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
  if (gate && gate.improvements.length) {
    lines.push("## Improvements", "", "| Spec | Kind | Change | Detail |", "| --- | --- | --- | --- |", ...gate.improvements.map(change), "");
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

/** Short text for the terminal and the CI job summary. */
export function renderVerdict(table: GateTable): string {
  const gate = table.gate;
  if (!gate) return "no comparison ran\n";
  const unavailable = gate.inputUnavailable?.length
    ? `; ${gate.inputUnavailable.length} inputs unavailable${gate.maxUnavailable !== undefined ? `, more than the ${gate.maxUnavailable} allowed` : ""} (${gate.inputUnavailable.join(", ")})`
    : "";
  const head =
    gate.verdict === "baseline"
      ? `corpus gate: BASELINE (no earlier green table)${unavailable}`
      : `corpus gate: ${gate.verdict.toUpperCase()} against ${gate.against ?? "baseline"}: ${plural(gate.regressions.length, "regression")}, ${plural(gate.improvements.length, "improvement")}, ${gate.notCompared.length} not compared${unavailable}`;
  const rows = gate.regressions.map((row) => `  worse  ${row.id}: ${row.stage ? `${row.stage} ` : ""}${row.before} -> ${row.after}. ${row.detail}`);
  const better = gate.improvements.map((row) => `  better ${row.id}: ${row.stage ? `${row.stage} ` : ""}${row.before} -> ${row.after}`);
  return `${[head, ...rows, ...better].join("\n")}\n`;
}
