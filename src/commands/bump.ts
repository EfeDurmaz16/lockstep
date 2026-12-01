// bump: its own row and module (design-pr8 2.13). Until stage W1 builds it on the ChangeSet, it forwards to
// today's implementation in ./github.js, with the flags W1 adds (--engine, --offline) dropped first.
import type { CommandContext } from "./registry.js";
import { run as runGithub } from "./github.js";
import { withoutFlags } from "./pr-check.js";

export async function run(ctx: CommandContext): Promise<void> {
  return runGithub({ ...ctx, argv: withoutFlags(ctx.argv, ["--engine"], ["--offline"]) });
}
