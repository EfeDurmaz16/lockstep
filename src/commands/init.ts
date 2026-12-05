import { resolve } from "node:path";
import { formatInit, initProject } from "../init.js";
import { invocationCwd, isCompilerTree } from "../project.js";
import { arg } from "./flags.js";
import type { CommandContext } from "./registry.js";

export async function run({ argv }: CommandContext): Promise<void> {
  const cwd = process.cwd();
  const invoked = invocationCwd();
  const destRoot = isCompilerTree(cwd) && resolve(invoked) !== resolve(cwd) ? invoked : cwd;
  const result = initProject(resolve(destRoot, arg("--out", argv) ?? "lockstep.yaml"), { force: argv.includes("--force"), ci: argv.includes("--ci") });
  process.stdout.write(formatInit(result));
}
