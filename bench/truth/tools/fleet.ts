// fleet truth: the adapter (fleet-json.ts) splits one fleet finding into one finding per surface on the
// wrong side. A hand verdict judges the fleet finding as one unit, so truth keeps one finding per
// fleet row: the one for its first surface (the docs finding for an undocumented route). A PR 10 view
// row carries its own kernel findings; the first of them stands for the row.
import type { Finding } from "../../../src/findings/index.js";
import type { ScoredFinding } from "../types.js";
import { fleetViewRows } from "./fleet-json.js";

export interface FleetRow {
  id?: string;
  kind?: string;
  operations?: string[];
  surfaces?: string[];
}

/** The kernel finding that stands for one fleet row. */
export function fleetUnitOf(kernel: readonly Finding[], row: FleetRow): Finding | undefined {
  const routes = JSON.stringify([...(row.operations ?? [])].sort().map((route) => `route:${route}`));
  const first = (row.surfaces?.length ? row.surfaces : ["fleet"])[0];
  return kernel.find(
    (finding) =>
      finding.kind === row.kind &&
      finding.subject === (finding.blame === "docs" ? "docs" : first) &&
      JSON.stringify((finding.anchors ?? []).filter((anchor) => anchor.startsWith("route:"))) === routes,
  );
}

export function fleetUnits(json: unknown): ScoredFinding[] {
  const rows = fleetViewRows(json);
  const all = rows.flatMap((entry) => entry.kernels);
  const out: ScoredFinding[] = [];
  for (const { row, kernels } of rows) {
    const unit = Array.isArray(row.kernels) ? kernels[0] : fleetUnitOf(all, row);
    if (unit) out.push({ ...unit, tool: "fleet" });
  }
  return out;
}
