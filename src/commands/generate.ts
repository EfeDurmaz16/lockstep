/**
 * `lockstep generate`. The checker processes of the TypeScript gate start first (src/emit/ts-check.ts), before
 * the generation modules load (about 45 ms on a fast machine), so their warm-up overlaps that load too; the rest
 * is src/commands/generate-kit.ts.
 */
import { gateTargets } from "../emit/gate-flags.js";
import { startTsChecks } from "../emit/ts-check.js";
import { exitAfterOutput } from "./exit.js";
import type { CommandContext } from "./registry.js";

export async function run(context: CommandContext): Promise<void> {
  const targets = gateTargets(context.argv);
  if ("error" in targets) {
    process.stderr.write(`${targets.error}\n`);
    return exitAfterOutput(2);
  }
  // The typecheck processes load the compiler and parse the standard library while the kit is generated.
  const tsChecks = targets.targets.includes("ts") ? startTsChecks(context.runtime.spawn) : undefined;
  try {
    const { generate } = await import("./generate-kit.js");
    await generate(context, targets.targets, tsChecks);
  } finally {
    // A no-op once the gates ran; stops the processes when generation threw before it reached them.
    if (tsChecks && typeof tsChecks !== "string") tsChecks.close();
  }
}
