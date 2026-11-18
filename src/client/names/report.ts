/**
 * `lockstep names`: every operation, the name it got, the rule that chose it
 * and the alternatives that lost. The TypeScript, Python, CLI, MCP and Go
 * columns are read back from the same surface plan the emitters use, so the
 * report cannot say a name the kit does not ship.
 */
import type { ApiIR, Operation } from "../../ir.js";
import { buildSurfacePlan, goMethodNames, setLockForAliases, type SurfaceNamespacePlan, type SurfacePlan } from "../../generate.js";
import { namingFromLock, type Lockfile } from "../../lockfile.js";
import type { NamingOverlay } from "./overlay.js";
import { operationKey, type NameAlternative, type NamePlan, type NameRule } from "./solve.js";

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
  /** The engine's spelling for surfaces that do not consume it yet. */
  proposed: { cli: string; mcp: string; go: string };
}

export interface NamesReport {
  api: string;
  version: string;
  style: NamePlan["style"];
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

function chain(namespaces: readonly SurfaceNamespacePlan[] | undefined, resource: string, lang: "ts" | "py"): string {
  const row = namespaces?.find((item) => item[lang].resource === resource);
  if (!row || row.path.length < 2) return resource;
  const parts: string[] = [];
  for (let depth = 1; depth <= row.path.length; depth += 1) {
    const node = namespaces?.find((item) => item.path.length === depth && item.path.every((part, index) => part === row.path[index]));
    if (!node) return resource;
    parts.push(depth === 1 ? node[lang].resource : node[lang].accessor);
  }
  return parts.join(".");
}

export function buildNamesReport(api: ApiIR, options: { naming?: NamingOverlay; lockfile?: Lockfile } = {}): NamesReport {
  const naming = namingFromLock(api, options.lockfile, options.naming);
  const plan = naming.plan!;
  let surface: SurfacePlan;
  setLockForAliases(api, options.lockfile);
  try {
    surface = buildSurfacePlan(api, true, naming);
  } finally {
    setLockForAliases(api, undefined);
  }
  const go = goMethodNames(api, surface);
  const ops: Operation[] = api.resources.flatMap((resource) => resource.operations);
  const byRule: Record<string, number> = {};
  const adjusted: Record<string, number> = {};
  const fallbacks: string[] = [];
  const rows = ops.map((op, index): NamesReportRow => {
    const planned = plan.byKey.get(operationKey(op))!;
    const emitted = surface.operations[index]!;
    byRule[planned.rules.method] = (byRule[planned.rules.method] ?? 0) + 1;
    for (const rule of planned.rules.adjusted) adjusted[rule] = (adjusted[rule] ?? 0) + 1;
    const ts = `${chain(surface.namespaces, emitted.semantic.ts.resource, "ts")}.${emitted.semantic.ts.method}`;
    const python = `${chain(surface.namespaces, emitted.semantic.py.resource, "py")}.${emitted.semantic.py.method}`;
    // A name the author or the route spelled out is never a fallback, whatever it looks like.
    const inferred = planned.rules.method === "crud" || planned.rules.adjusted.includes("collision");
    const tsNamespace = ts.split(".").slice(0, -1).some((part) => /_/.test(part));
    // The engine says when its collision ladder ran out of meaningful words; the
    // spelling checks below catch what an emitter's own alias ladder adds after it.
    const ladder = planned.rules.adjusted.includes("collision.fallback");
    if (ladder || tsNamespace || (inferred && isFallbackName(emitted.semantic.ts.method, "ts"))) fallbacks.push(`ts ${ts}`);
    if (!ladder && inferred && isFallbackName(emitted.semantic.py.method, "python")) fallbacks.push(`python ${python}`);
    return {
      operationId: op.id,
      httpMethod: planned.httpMethod,
      path: op.path,
      name: planned.name,
      rule: { resource: planned.rules.resource, method: planned.rules.method, adjusted: planned.rules.adjusted },
      why: planned.why,
      alternatives: planned.alternatives,
      emitted: {
        ts,
        python,
        cli: `${emitted.cli.resource} ${emitted.cli.command}`,
        mcp: `${emitted.mcp.resource}_${emitted.mcp.verb}`,
        go: go.get(op) ?? "",
      },
      proposed: { cli: planned.surfaces.cli, mcp: planned.surfaces.mcp, go: planned.surfaces.go },
    };
  });
  return {
    api: api.name,
    version: api.version,
    style: plan.style,
    summary: {
      operations: rows.length,
      resources: new Set(rows.map((row) => row.name.split(".").slice(0, -1).join("."))).size,
      byRule,
      adjusted,
      fallbacks,
    },
    rows,
  };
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
  const nameWidth = Math.min(44, Math.max(4, ...report.rows.map((row) => row.emitted.ts.length)));
  const routeWidth = Math.min(56, Math.max(9, ...report.rows.map((row) => `${row.httpMethod} ${row.path}`.length)));
  const lines = ["NAMES", "", ...head, "", `${"NAME".padEnd(nameWidth)}  ${"OPERATION".padEnd(routeWidth)}  RULE`];
  for (const row of report.rows) {
    lines.push(`${row.emitted.ts.padEnd(nameWidth)}  ${`${row.httpMethod} ${row.path}`.padEnd(routeWidth)}  ${ruleLabel(row)}`);
    const others = [
      row.emitted.python !== row.emitted.ts ? `python ${row.emitted.python}` : "",
      `cli ${row.emitted.cli}`,
      `mcp ${row.emitted.mcp}`,
      `go ${row.emitted.go}`,
    ].filter(Boolean);
    lines.push(`    ${others.join("  ")}`);
    if (options.why) for (const line of row.why) lines.push(`    why  ${line}`);
    for (const alt of row.alternatives) lines.push(`    alt  ${alt.name}  (${alt.rule}: ${alt.reason})`);
  }
  return `${lines.join("\n")}\n`;
}
