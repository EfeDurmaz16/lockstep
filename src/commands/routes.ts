// lockstep routes: every HTTP call site in one SDK's source. (lockstep fleet has its own module, ./fleet.js.)
import { arg, positionals, usage } from "./flags.js";
import type { CommandContext } from "./registry.js";

export async function run({ command, argv, runtime }: CommandContext): Promise<void> {
  const { runRoutes } = await import("../routes/command.js");
  const sources = positionals(argv);
  if (sources.length === 0) usage(command);
  const result = await runRoutes({ source: sources[0]!, json: argv.includes("--json"), out: arg("--out", argv), language: arg("--language", argv), runtime });
  process.stderr.write(result.stderr);
  process.stdout.write(result.stdout);
  process.exitCode = result.exitCode;
}
