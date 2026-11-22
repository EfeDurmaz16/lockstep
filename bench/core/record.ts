// When a run may be written to the ledger. A recorded run is the baseline every later PR is held to,
// so it must judge committed code with the repo's own fresh build, on a full plan, with every subject.
import { join } from "node:path";
import { distStale, treeClean } from "./paths.js";
import type { RunResult } from "./runner.js";

/** Why a run may not be recorded, or undefined when it may. */
export function recordRefusal(result: RunResult, env: { repoRoot: string; lockstepCli: string }, lockstepGiven: boolean): string | undefined {
  if (result.tier === "stage") return "--record writes run entries for the merge and nightly tiers only";
  if (result.plan.ids || result.plan.owner !== undefined || result.plan.areas) return "--record needs a full plan (no --id, --owner or --area)";
  if (result.plan.subjects) return "--record needs the tier's own kit set (no --kit)";
  if (result.plan.facts === false || result.plan.journeys === false || result.plan.perf === false) return "--record needs facts, journeys and perf (no --no-facts, --no-journeys or --no-perf)";
  if (lockstepGiven || env.lockstepCli !== join(env.repoRoot, "dist", "src", "cli.js")) return "--record judges the repo's own build (dist/src/cli.js), not a --lockstep path";
  const tree = treeClean(env.repoRoot);
  if (!tree.clean) return `--record needs a clean tree (commit or remove: ${tree.lines.slice(0, 3).join("; ")}${tree.lines.length > 3 ? "; ..." : ""})`;
  const stale = distStale(env.repoRoot);
  if (stale.length) return `--record needs a fresh build of HEAD (run pnpm build && pnpm build:bench; stale: ${stale.slice(0, 3).join(", ")}${stale.length > 3 ? ", ..." : ""})`;
  if (result.unresolved.length) return `--record needs every subject: ${result.unresolved.map((entry) => `${entry.spec} (${entry.reason})`).join("; ")}`;
  return undefined;
}

