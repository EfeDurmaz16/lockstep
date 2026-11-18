// Tiers: stage (at most 5 minutes, after every stage), merge (at most 20 minutes, once per PR),
// nightly (not gated in PR 1). bench/data/tiers.json holds the budgets and the kit sets.
import { readFileSync } from "node:fs";
import type { Tier } from "./criterion.js";
import { dataPath } from "./paths.js";
import type { SurfaceArea } from "./types.js";

export interface TierConfig {
  /** 0 means not gated. */
  budgetMs: number;
  criterionTimeoutMs: number;
  /** Spec ids per surface area (see kits.ts pinnedSpec for the id forms). */
  kits: Record<SurfaceArea, string[]>;
  /** Kits every fact is read on. */
  factKits: string[];
  trapSpecs: string[];
  perf: boolean;
  journeys: string[];
}

export function loadTiers(root?: string): Record<Tier, TierConfig> {
  const file = JSON.parse(readFileSync(dataPath("tiers.json", root), "utf8")) as { schema: string; tiers: Record<Tier, TierConfig> };
  if (file.schema !== "bench.tiers/v1") throw new Error("tiers.json: schema is not bench.tiers/v1");
  for (const tier of ["stage", "merge", "nightly"] as const) if (!file.tiers[tier]) throw new Error(`tiers.json: no ${tier} tier`);
  return file.tiers;
}

export function budgetOk(config: TierConfig, wallMs: number): boolean {
  return config.budgetMs === 0 || wallMs <= config.budgetMs;
}
