// doctor: the row exists so stage D1 fills one file (design-pr8 2.12 and 2.13). Until then it refuses.
import { EXIT } from "../exit-policy.js";
import type { CommandContext } from "./registry.js";

export async function run({ stderr }: CommandContext): Promise<number> {
  stderr.write("doctor: not built yet\n");
  return EXIT.cannotJudge;
}
