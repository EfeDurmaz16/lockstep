import { usage } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { runSpec } from "./shared.js";

export async function run({ argv }: CommandContext): Promise<void> {
  if (!argv[0]) usage();
  return runSpec(argv[0]);
}
