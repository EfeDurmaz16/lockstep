/**
 * `lockstep names`: every operation, the name it got, the rule that chose it
 * and the alternatives that lost. The TypeScript, Python, CLI, MCP and Go
 * columns are the client model's names, the ones every emitter looks up and
 * bind checks, so the report cannot say a name the kit does not ship.
 */
import type { ApiIR } from "../../ir.js";
import { graphOfView } from "../../graph/legacy.js";
import { lockedClientConfig, migrateLockV1, type LockV2 } from "../../lock/v2.js";
import type { LockfileV1 } from "../../lock/v1-types.js";
import type { ClientModel } from "../model.js";
import { generationClientConfig, planClientNames, type ClientConfig, type GenerationSettings } from "../plan.js";
import type { NameAlternative, NameRule } from "./solve.js";
import { TARGETS, type TargetId } from "../targets/registry.js";

export interface NamesReportRow {
  operationId: string;
  httpMethod: string;
  path: string;
  /** Canonical dotted name. */
  name: string;
  rule: { resource: NameRule; method: NameRule; adjusted: readonly NameRule[] };
  why: readonly string[];
  alternatives: readonly NameAlternative[];
  /** What each generated surface calls this operation. */
  emitted: { ts: string; python: string; cli: string; mcp: string; go: string };
  /** Kept for readers of the report format: every surface now emits the model's names, so this equals `emitted`. */
  proposed: { cli: string; mcp: string; go: string };
  /** The model's spelling on each of the six targets: the identifier and the path a caller writes. */
  names: Partial<Record<TargetId, { name: string; path: string[] }>>;
}

export interface NamesReport {
  api: string;
  version: string;
  style: { readonly ids: "scoped" | "plain"; readonly authority: "path" | "operationId" | "owner-hint"; readonly nesting: "flat" | "nested"; readonly maxDepth: number };
  summary: {
    operations: number;
    resources: number;
    byRule: Record<string, number>;
    adjusted: Record<string, number>;
    /**
     * Emitted members a person would not have written: a last rung of the
     * collision ladder (tagged `collision.fallback` by the engine), an
     * underscore escape or a bare HTTP verb. Expected 0; `--strict` fails otherwise.
     */
    fallbacks: string[];
  };
  rows: NamesReportRow[];
}

const HTTP_VERBS = new Set(["post", "put", "patch"]);

/** A name only a collision ladder would write: a keyword escape, a numeric suffix, a raw id, or a bare HTTP verb. */
export function isFallbackName(member: string, lang: "ts" | "python"): boolean {
  if (lang === "ts" && /_/.test(member)) return true;
  if (/_\d+$/.test(member)) return true;
  if (lang === "python" && /__/.test(member)) return true;
  return HTTP_VERBS.has(member);
}

/**
 * The report of the kit a legacy view generates: the client model planned from the view's graph with the
 * generation's settings and the kit's lock pins (a format 1 lock is migrated in memory), and the canonical
 * plan its names were spelled from. Every column is a name the model gives that target.
 */
export function buildNamesReport(api: ApiIR, options: GenerationSettings & { lockfile?: LockV2 | LockfileV1; config?: ClientConfig } = {}): NamesReport {
  return plannedNamesReport(api, options).report;
}

/** buildNamesReport and the client model it read, so a caller that also prints the model plans once. */
export function plannedNamesReport(api: ApiIR, options: GenerationSettings & { lockfile?: LockV2 | LockfileV1; config?: ClientConfig } = {}): { report: NamesReport; model: ClientModel } {
  const graph = graphOfView(api);
  // `config`: the generation's own planner config (resolveInputs), else the compat defaults of the settings.
  const config = options.config ?? lockedClientConfig(generationClientConfig(options), options.lockfile);
  const lock = options.lockfile?.format === 1 ? migrateLockV1(options.lockfile, graph, config).lock : options.lockfile;
  const { model, canonical } = planClientNames(graph, config, lock);
  const byRule: Record<string, number> = {};
  const adjusted: Record<string, number> = {};
  const fallbacks: string[] = [];
  const rows = [...model.operations.values()].map((contract): NamesReportRow => {
    const planned = canonical.names.get(contract.key)!;
    byRule[planned.rules.method] = (byRule[planned.rules.method] ?? 0) + 1;
    for (const rule of planned.rules.adjusted) adjusted[rule] = (adjusted[rule] ?? 0) + 1;
    const tsSymbol = contract.names.ts;
    const pySymbol = contract.names.python;
    const ts = tsSymbol ? tsSymbol.path.join(".") : "";
    const python = pySymbol ? pySymbol.path.join(".") : "";
    const tsMethod = tsSymbol?.name ?? "";
    const cli = contract.names.cli ? contract.names.cli.path.join(" ") : "";
    const mcp = tsSymbol ? `${tsSymbol.namespace ?? tsSymbol.path[0] ?? ""}_${tsMethod}` : "";
    const go = contract.names.go ? `${contract.names.go.path[0] ?? ""}.${contract.names.go.name}` : "";
    // A name the author or the route spelled out is never a fallback, whatever it looks like.
    const inferred = planned.rules.method === "crud" || planned.rules.adjusted.includes("collision");
    const tsNamespace = ts.split(".").slice(0, -1).some((part) => /_/.test(part));
    // The engine says when its collision ladder ran out of meaningful words; the
    // spelling checks below catch what an emitter's own alias ladder adds after it.
    const ladder = planned.rules.adjusted.includes("collision.fallback");
    if (ladder || tsNamespace || (inferred && isFallbackName(tsMethod, "ts"))) fallbacks.push(`ts ${ts}`);
    if (!ladder && inferred && isFallbackName(pySymbol?.name ?? "", "python")) fallbacks.push(`python ${python}`);
    return {
      operationId: contract.operationId ?? planned.operationId,
      httpMethod: contract.route.method.toUpperCase(),
      path: contract.route.path,
      name: planned.full,
      rule: { resource: planned.rules.resource, method: planned.rules.method, adjusted: planned.rules.adjusted },
      why: planned.why,
      alternatives: planned.alternatives,
      emitted: { ts, python, cli, mcp, go },
      proposed: { cli, mcp, go },
      names: Object.fromEntries(TARGETS.flatMap((target) => {
        const symbol = contract.names[target];
        return symbol ? [[target, { name: symbol.name, path: [...symbol.path] }]] : [];
      })),
    };
  });
  const report: NamesReport = {
    api: api.name,
    version: api.version,
    style: { ids: canonical.style.ids, authority: canonical.style.authority, nesting: canonical.style.nesting, maxDepth: canonical.style.maxDepth },
    summary: {
      operations: rows.length,
      resources: new Set(rows.map((row) => row.name.split(".").slice(0, -1).join("."))).size,
      byRule,
      adjusted,
      fallbacks,
    },
    rows,
  };
  return { report, model };
}

function ruleLabel(row: NamesReportRow): string {
  return [row.rule.method, ...row.rule.adjusted].join(" + ");
}

function counts(record: Record<string, number>): string {
  const entries = Object.entries(record).sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]));
  return entries.length ? entries.map(([key, value]) => `${key} ${value}`).join(", ") : "none";
}

export function formatNamesReport(report: NamesReport, options: { format?: "text" | "markdown" | "json"; why?: boolean } = {}): string {
  const format = options.format ?? "text";
  if (format === "json") return `${JSON.stringify(report, null, 2)}\n`;
  const head = [
    `${report.api} ${report.version}: ${report.summary.operations} operations in ${report.summary.resources} resources`,
    `nesting ${report.style.nesting}, operationIds ${report.style.ids}, grouping by ${report.style.authority}`,
    `method rules: ${counts(report.summary.byRule)}`,
    `adjusted: ${counts(report.summary.adjusted)}`,
    `fallback names: ${report.summary.fallbacks.length}${report.summary.fallbacks.length ? ` (${report.summary.fallbacks.join(", ")})` : ""}`,
  ];
  if (format === "markdown") {
    const lines = [
      `# Names: ${report.api} ${report.version}`,
      "",
      ...head.map((line) => `- ${line}`),
      "",
      "| Operation | Name | Rule | Python | CLI | MCP | Go | Alternatives |",
      "| --- | --- | --- | --- | --- | --- | --- | --- |",
      ...report.rows.map((row) => {
        const alternatives = row.alternatives.map((alt) => `\`${alt.name}\` (${alt.reason})`).join("; ");
        return `| \`${row.httpMethod} ${row.path}\` | \`${row.emitted.ts}\` | ${ruleLabel(row)} | \`${row.emitted.python}\` | \`${row.emitted.cli}\` | \`${row.emitted.mcp}\` | \`${row.emitted.go}\` | ${alternatives} |`;
      }),
    ];
    return `${lines.join("\n")}\n`;
  }
  // The canonical name, then every target's spelling as a caller writes it (a CLI command is words, the rest a dotted path).
  const nameWidth = Math.min(44, Math.max(4, ...report.rows.map((row) => row.name.length)));
  const routeWidth = Math.min(56, Math.max(9, ...report.rows.map((row) => `${row.httpMethod} ${row.path}`.length)));
  const lines = ["NAMES", "", ...head, "", `${"NAME".padEnd(nameWidth)}  ${"OPERATION".padEnd(routeWidth)}  RULE`];
  for (const row of report.rows) {
    lines.push(`${row.name.padEnd(nameWidth)}  ${`${row.httpMethod} ${row.path}`.padEnd(routeWidth)}  ${ruleLabel(row)}`);
    const spelled = TARGETS.flatMap((target) => {
      const symbol = row.names[target];
      return symbol ? [`${target} ${symbol.path.join(target === "cli" ? " " : ".")}`] : [];
    });
    lines.push(`    ${spelled.join("  ")}`);
    if (options.why) for (const line of row.why) lines.push(`    why  ${line}`);
    for (const alt of row.alternatives) lines.push(`    alt  ${alt.name}  (${alt.rule}: ${alt.reason})`);
  }
  return `${lines.join("\n")}\n`;
}
