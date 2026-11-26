// routes and fleet: one module, both table rows load it.
import { arg, positionals, usage } from "./flags.js";
import type { CommandContext } from "./registry.js";

export async function run({ command, argv, runtime }: CommandContext): Promise<void> {
  const { runRoutes, runFleet } = await import("../routes/command.js");
  const sources = positionals(argv);
  if (sources.length === 0) usage(command);
  const result =
    command === "routes"
      ? await runRoutes({ source: sources[0]!, json: argv.includes("--json"), out: arg("--out", argv), language: arg("--language", argv), runtime })
      : await runFleet({
          sources,
          json: argv.includes("--json"),
          out: arg("--out", argv),
          docs: arg("--docs", argv),
          spec: arg("--spec", argv),
          title: arg("--title", argv),
          staleDays: arg("--stale-days", argv),
          registry: !argv.includes("--no-registry"),
          // The CLI judges each source by the reader and reports an absence only with a proof.
          reader: true,
          runtime,
        });
  process.stderr.write(result.stderr);
  process.stdout.write(result.stdout);
  process.exitCode = result.exitCode;
}
