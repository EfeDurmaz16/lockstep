import type { ApiIR, Omission } from "./ir.js";
import { omissionSeverity } from "./omissions.js";

/**
 * The part of `ir.degraded` that `generate`, `check` and the kit README must
 * say out loud. `inspect` lists every row; these surfaces print a count and,
 * in full, the rows that mean the kit may not reach or authenticate to the
 * API the way the spec says, because a green `check` over a kit that sends a
 * fallback credential, or only ever calls the default region, is the quiet
 * failure a buyer cannot see.
 */

/** Constructs whose rows change who the kit authenticates as, or where it sends requests. */
const REACH_PREFIXES = ["auth.", "servers.variables"];

export interface FidelitySummary {
  /** Constructs kept with reduced fidelity: severity `degraded`, an aggregated row counted by its `count`. */
  degraded: number;
  /** Of those, the rows that affect auth or the base URL, in full. */
  reach: Omission[];
  /** Every other degraded construct and how many times it occurs, most frequent first. */
  byConstruct: Array<{ construct: string; count: number }>;
}

function affectsReach(row: Omission): boolean {
  const construct = row.construct ?? "";
  return REACH_PREFIXES.some((prefix) => construct === prefix || construct.startsWith(prefix));
}

/** `undefined` when the IR kept everything at full fidelity (info rows do not count). */
export function fidelitySummary(ir: Pick<ApiIR, "degraded">): FidelitySummary | undefined {
  const rows = (ir.degraded ?? []).filter((row) => omissionSeverity(row) === "degraded");
  if (!rows.length) return undefined;
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (affectsReach(row)) continue;
    const construct = row.construct ?? "other";
    counts.set(construct, (counts.get(construct) ?? 0) + (row.count ?? 1));
  }
  return {
    degraded: rows.reduce((sum, row) => sum + (row.count ?? 1), 0),
    reach: rows.filter(affectsReach),
    byConstruct: [...counts]
      .map(([construct, count]) => ({ construct, count }))
      .sort((a, b) => b.count - a.count || a.construct.localeCompare(b.construct)),
  };
}

function rowLine(row: Omission): string {
  const where = row.method ? `${row.method.toUpperCase()} ${row.path}` : (row.pointer ?? row.path);
  return `[${row.construct ?? "other"}] ${where} - ${row.reason}`;
}

/** The headline: `12 constructs kept with reduced fidelity, 2 affect auth or the base URL; run lockstep inspect for the list`. */
export function fidelityHeadline(summary: FidelitySummary): string {
  const { degraded, reach } = summary;
  return `${degraded} construct${degraded === 1 ? "" : "s"} kept with reduced fidelity, ${reach.length} affect${reach.length === 1 ? "s" : ""} auth or the base URL; run lockstep inspect for the list`;
}

/** Terminal lines for `generate` and `check`: the headline, then each auth or base URL row in full. */
export function fidelityLines(ir: Pick<ApiIR, "degraded">, indent = ""): string[] {
  const summary = fidelitySummary(ir);
  if (!summary) return [];
  return [`${indent}${fidelityHeadline(summary)}`, ...summary.reach.map((row) => `${indent}  - ${rowLine(row)}`)];
}

/** The kit README lines, beside the omitted list. Bounded: auth and base URL rows in full, the rest as one count per construct. */
export function fidelityReadme(ir: Pick<ApiIR, "degraded">): string[] {
  const summary = fidelitySummary(ir);
  if (!summary) return [];
  return [
    `- Reduced fidelity: ${summary.degraded} construct${summary.degraded === 1 ? "" : "s"} the kit keeps with less fidelity than the spec states (each one, with a JSON pointer, is \`degraded\` in \`ir.json\` and in \`lockstep inspect\`)`,
    ...(summary.reach.length
      ? ["", "These affect who the kit authenticates as, or where it sends requests:", "", ...summary.reach.map((row) => `- ${rowLine(row)}`)]
      : []),
    ...(summary.byConstruct.length
      ? ["", "Other constructs kept with reduced fidelity:", "", ...summary.byConstruct.map((entry) => `- \`${entry.construct}\`: ${entry.count}`)]
      : []),
  ];
}
