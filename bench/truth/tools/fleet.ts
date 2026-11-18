// fleet truth: the kernel adapter splits one fleet finding into one finding per surface on the
// wrong side. A hand verdict judges the fleet finding as one unit, so truth keeps one finding per
// fleet row: the one for its first surface (the docs finding for an undocumented route).
import type { Finding } from "../../../src/findings/index.js";
import { fromFleetJson } from "../../../src/findings/legacy/index.js";
import type { ScoredFinding } from "../types.js";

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
  const kernel = fromFleetJson(json);
  const rows = ((json as { findings?: FleetRow[] }).findings ?? []) as FleetRow[];
  const out: ScoredFinding[] = [];
  for (const row of rows) {
    const unit = fleetUnitOf(kernel, row);
    if (unit) out.push({ ...unit, tool: "fleet" });
  }
  return out;
}
