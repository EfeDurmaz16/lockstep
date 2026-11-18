import { docsCheckCommand } from "../docs-check/command.js";
import type { CommandContext } from "./registry.js";

/** docs-check owns its flags (repeatable --sdk, --host) and its exit policy. */
export async function run({ argv }: CommandContext): Promise<void> {
  return docsCheckCommand(argv);
}
