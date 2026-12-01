/**
 * generate's checker processes (src/emit/ts-check.ts), started by the CLI entry (src/cli.ts) before it loads the
 * runtime, the flag table, the command and the generation modules. Started in generate's run(), they began about
 * 35 ms after main() on petstore, and their compiler load and library parse ended that much later; on a small kit
 * the strict typecheck is what ends generate. This module loads only the checker module, the gate flags and the
 * Spawner.
 *
 * The children get the environment the runtime would give them: the Spawner's child environment is PATH, HOME,
 * TMPDIR, LANG and LC_* from the allowlisted view, and with no env file that view holds the process's values.
 * With --env-file (which can supply those names) or a runtime flag before the command, generate starts them
 * itself, through the runtime's Spawner, as before.
 */
import { buildEnvView } from "../runtime/env.js";
import { createSpawner } from "../runtime/spawn.js";
import { gateTargets } from "./gate-flags.js";
import { startTsChecks, type TsChecks } from "./ts-check.js";

/**
 * `argv` is everything after `generate`; `proc` is the CLI's process, passed in by src/cli.ts the way
 * src/runtime/bootstrap.ts takes it, so this module holds no ambient read. Undefined when generate starts the
 * checkers itself or runs no TypeScript gate.
 */
export function startTsChecksAtEntry(argv: readonly string[], proc: { readonly env: Readonly<Record<string, string | undefined>> }): TsChecks | string | undefined {
  if (argv.some((value) => value === "--help" || value === "-h")) return undefined;
  if (argv.some((value) => value === "--env-file" || value.startsWith("--env-file="))) return undefined;
  const targets = gateTargets(argv);
  if ("error" in targets || !targets.targets.includes("ts")) return undefined;
  return startTsChecks(createSpawner(buildEnvView({ processEnv: proc.env })));
}
