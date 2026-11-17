import { usage } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { stats } from "./shared.js";

export async function run({ argv }: CommandContext): Promise<void> {
  if (!argv[0]) usage();
  return stats(argv[0]);
}
