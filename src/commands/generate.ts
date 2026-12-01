/**
 * `lockstep generate`. The checker processes of the TypeScript gate start first (src/emit/ts-check.ts), before
 * the generation modules load (about 45 ms on a fast machine), so their warm-up overlaps that load too; the rest
 * is src/commands/generate-kit.ts.
 */
import { gateTargets } from "../emit/gate-flags.js";
import { startTsChecks } from "../emit/ts-check.js";
import { startTranspileWorkers } from "../ts-transpile.js";
import { exitAfterOutput } from "./exit.js";
import type { CommandContext } from "./registry.js";

/**
 * Transpile workers generate runs. One: its compiles fit in the time the main thread renders the other groups.
 * Paired, 7 rounds: two or three workers were no faster on petstore (0.73 s, 0.72 s against 0.72 s) or GitHub
 * (6.17 s against 6.01 s) and each added about 90 MB of peak memory.
 */
const TRANSPILE_WORKERS = 1;

export async function run(context: CommandContext): Promise<void> {
  const targets = gateTargets(context.argv);
  if ("error" in targets) {
    process.stderr.write(`${targets.error}\n`);
    return exitAfterOutput(2);
  }
  // The typecheck processes load the compiler and parse the standard library while the kit is generated.
  const tsChecks = targets.targets.includes("ts") ? startTsChecks(context.runtime.spawn) : undefined;
  // The transpile workers load the compiler meanwhile too, and compile the kit's modules beside generation.
  const stopTranspiles = startTranspileWorkers(TRANSPILE_WORKERS);
  try {
    const { generate } = await import("./generate-kit.js");
    await generate(context, targets.targets, tsChecks);
  } finally {
    // A no-op once the gates ran; stops the processes when generation threw before it reached them.
    if (tsChecks && typeof tsChecks !== "string") tsChecks.close();
    stopTranspiles?.();
  }
}
