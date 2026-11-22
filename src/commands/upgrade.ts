import { graphOfView } from "../graph/legacy.js";
import { generateKit, writeKit } from "../kit/generate.js";
import { LOCKFILE_NAME } from "../lock/v2.js";
import { applyUpgrade, formatUpgrade } from "../upgrade.js";
import { argsAll } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { commandGeneration, generateOutOf, projectOf, sources, specFrom } from "./shared.js";

export async function run({ argv }: CommandContext): Promise<void> {
  const project = projectOf(argv);
  const file = specFrom(argv, project);
  const out = generateOutOf(argv, project);
  const specText = sources.read(file);
  const { inputs, view, loaded } = commandGeneration(argv, project, out, file, specText);
  if (!inputs.lock) {
    process.stderr.write("Need lockstep.lock. Run lockstep generate first.\n");
    process.exit(2);
  }
  const accept = argv.includes("--accept-all") ? "all" : argsAll("--accept", argv);
  const result = applyUpgrade(view, inputs.lock, inputs.client, accept);
  process.stdout.write(formatUpgrade(result));
  if (!result.accepted.length) {
    // Nothing is written, so a format 1 lock stays as it is: say what generate will do, not what happened.
    if (inputs.lockNotes.length) process.stderr.write(`${LOCKFILE_NAME} is lock format 1; the next lockstep generate migrates it to format 2 and keeps every shipped name.\n`);
    return;
  }
  for (const note of inputs.lockNotes) process.stderr.write(`${note}\n`);
  const kit = generateKit(graphOfView(view), { ...inputs, lock: result.lock }, loaded);
  const { written, skipped } = writeKit(kit, out);
  process.stdout.write(`wrote ${written.length + skipped.length} files to ${out}${skipped.length ? ` (${skipped.length} unchanged)` : ""}\n`);
}
