/**
 * `lockstep generate`. The checker processes of the TypeScript gate start first: at the CLI entry
 * (src/emit/ts-check-entry.ts), else here, before the generation modules load (about 45 ms on a fast machine), so
 * their warm-up overlaps that load too; the rest is src/commands/generate-kit.ts.
 */
import { gateTargets } from "../emit/gate-flags.js";
import { startTsChecks } from "../emit/ts-check.js";
import { parseRendererOverride, type RendererOverrides } from "../surfaces/registry.js";
import { startTranspileWorkers } from "../ts-transpile.js";
import { exitAfterOutput } from "./exit.js";
import type { CommandContext } from "./registry.js";

/**
 * Hidden and repeatable: `--renderer <surface>=<legacy|contract>` picks the renderer of the CLI, the MCP server or
 * the docs for one run, over the switch files (src/surfaces/<surface>/enabled.ts), so a contract renderer can be
 * measured before its switch flips (scripts/pr7/lockstep-contract.mjs). Removed with the legacy renderers (stage
 * x1-switch-cut). Not in help.
 */
export const RENDERER_FLAG = "--renderer";

/** The `--renderer` values of an argv, or the first one that is wrong. A surface named twice keeps the last. */
export function rendererOverrides(argv: readonly string[]): { renderers?: RendererOverrides } | { error: string } {
  const renderers: RendererOverrides = {};
  for (let at = 0; at < argv.length; at += 1) {
    if (argv[at] !== RENDERER_FLAG) continue;
    const value = argv[at + 1];
    if (value === undefined || value.startsWith("-")) return { error: `${RENDERER_FLAG} needs <surface>=<legacy|contract>` };
    const parsed = parseRendererOverride(value);
    if ("error" in parsed) return parsed;
    renderers[parsed.surface] = parsed.kind;
    at += 1;
  }
  return Object.keys(renderers).length ? { renderers } : {};
}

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
  // A wrong --renderer value is a usage error, said before anything starts.
  const renderers = rendererOverrides(context.argv);
  if ("error" in renderers) {
    process.stderr.write(`${renderers.error}\n`);
    return exitAfterOutput(2);
  }
  // The typecheck processes load the compiler and parse the standard library while the kit is generated. The CLI
  // entry started them already (src/emit/ts-check-entry.ts); a library caller or a test gets them started here.
  const tsChecks = targets.targets.includes("ts") ? (context.tsChecks ?? startTsChecks(context.runtime.spawn)) : undefined;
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
