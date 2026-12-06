import { SpecFormatError } from "../spec-format.js";
import { usage } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { runSpec } from "./shared.js";

export async function run({ argv, stderr, runtime }: CommandContext): Promise<number | void> {
  if (!argv[0]) usage();
  try {
    return await runSpec(argv[0], runtime);
  } catch (error) {
    // A docs page is not a spec. Say so, then name the commands that start from what the API already ships.
    if (!(error instanceof SpecFormatError) || error.sniff.format !== "html") throw error;
    const { NO_SPEC_NEXT } = await import("../init.js");
    stderr.write(`${error.message}\n${NO_SPEC_NEXT.join("\n")}\n`);
    return 2;
  }
}
