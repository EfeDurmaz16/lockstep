import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { coverageOf, formatCoverage, proposeScenarios, proposedYaml } from "../propose.js";
import { arg } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { loadProjectApi, userOut } from "./shared.js";

export async function run({ argv }: CommandContext): Promise<void> {
  const ir = loadProjectApi(argv);
  const limitRaw = arg("--limit", argv);
  const limit = limitRaw ? Number(limitRaw) : 20;
  const out = userOut(arg("--out", argv) ?? "scenarios/proposed.yaml");
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, proposedYaml(ir, limit));
  const coverage = coverageOf(ir, proposeScenarios(ir, limit));
  process.stdout.write(`${formatCoverage(coverage)}\n`);
  process.stdout.write(`wrote ${out}\n`);
  if (coverage.needsHuman) process.stdout.write("Replace placeholder values before running those scenarios.\n");
  process.stdout.write("Review delete steps. Do not run them on a shared sandbox without a human.\n");
}
