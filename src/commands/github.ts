// pr-check, bump and sync: the GitHub commands, one module over runGithubCommand.
import { runGithubCommand } from "../github/commands.js";
import { invocationCwd } from "../project.js";
import type { CommandContext } from "./registry.js";
import { projectOf } from "./shared.js";

export async function run({ command, argv }: CommandContext): Promise<void> {
  process.exitCode = await runGithubCommand(command, argv, { project: projectOf(argv), cwd: invocationCwd() });
}
