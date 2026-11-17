import { formatInspect } from "../adapter.js";
import type { CommandContext } from "./registry.js";
import { loadProjectApi, warnIfStub } from "./shared.js";

export async function run({ argv }: CommandContext): Promise<void> {
  process.stdout.write(formatInspect(loadProjectApi(argv)));
  warnIfStub(argv);
}
