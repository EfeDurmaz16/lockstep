// `lockstep regenerate <base> <head>` (design-pr8 2.13): `diff --files` under its own name. The ChangeSet's
// file deltas per package, from the two kits the specs generate; the regex symbol diff of src/regen.ts is gone.
import { buildChangeSet } from "../change/changeset.js";
import { EXIT } from "../exit-policy.js";
import type { RuntimeContext } from "../runtime/context.js";
import { cliOptions, engineErrorExit, formatFiles, ioOf, parseArgs, rowFlags, specPair, type CommandIo, type SpecOptions } from "./diff.js";
import type { CommandContext } from "./registry.js";

export async function runRegenerate(argv: readonly string[], io: CommandIo, runtime: RuntimeContext, options: SpecOptions): Promise<number> {
  try {
    const args = parseArgs(argv, rowFlags("regenerate"));
    // Only the file deltas are printed, and they do not rest on the wire engine: the native differ is enough here.
    const set = await buildChangeSet(specPair(args, options, true), runtime, { engine: "native" });
    await io.out(`REGENERATE\n${set.base.label} -> ${set.head.label}\n${formatFiles(set)}`);
    // The file list does not rest on the wire engine, so a reduced wire ledger does not change the exit.
    return EXIT.ok;
  } catch (error) {
    return engineErrorExit(error, io, "regenerate");
  }
}

export async function run(ctx: CommandContext): Promise<number> {
  return runRegenerate(ctx.argv, ioOf(ctx), ctx.runtime, await cliOptions(ctx.argv));
}
