/**
 * generate's gate flags, apart from src/emit/gates.ts so the generate command reads them before it loads the
 * generation modules (src/commands/generate.ts).
 */
import { SDK_TARGETS, type SdkTarget } from "./contract.js";

export type GateLevel = "offline" | "fast" | "full";

/** The level `generate` runs: `--gate=fast`, `--gate=full`, else offline (also spelled `--gate=offline`). */
export function gateLevel(argv: readonly string[]): GateLevel {
  if (argv.includes("--gate=full")) return "full";
  if (argv.includes("--gate=fast")) return "fast";
  return "offline";
}

/** `--skip-gates` (every language), `--skip-gates=ts,go`, and `--skip-go-gate` (an alias of `--skip-gates=go`). */
export function gateTargets(argv: readonly string[]): { targets: readonly SdkTarget[] } | { error: string } {
  const skipped = new Set<SdkTarget>();
  for (const value of argv) {
    if (value === "--skip-go-gate") skipped.add("go");
    if (value === "--skip-gates") for (const target of SDK_TARGETS) skipped.add(target);
    if (!value.startsWith("--skip-gates=")) continue;
    for (const name of value.slice("--skip-gates=".length).split(",")) {
      if (!(SDK_TARGETS as readonly string[]).includes(name)) return { error: `--skip-gates takes ts, python or go, got ${JSON.stringify(name)}` };
      skipped.add(name as SdkTarget);
    }
  }
  return { targets: SDK_TARGETS.filter((target) => !skipped.has(target)) };
}
