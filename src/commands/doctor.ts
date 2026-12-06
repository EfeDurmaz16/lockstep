// lockstep doctor [--online] [--json]: is this machine ready, and can it reproduce the kit here (design-pr8 2.12, 2.13).
// Exit 0 when no check fails (warnings allowed), 1 when one does.
import { formatDoctor, runDoctor } from "../doctor/checks.js";
import { invocationCwd } from "../project.js";
import type { CommandContext } from "./registry.js";

function write(stream: NodeJS.WritableStream, text: string): Promise<void> {
  return new Promise((resolve, reject) => stream.write(text, (error) => (error ? reject(error) : resolve())));
}

export async function run({ argv, stdout, runtime }: CommandContext): Promise<number> {
  const cwd = invocationCwd();
  const report = await runDoctor(runtime, { cwd, kitDir: cwd, online: argv.includes("--online") });
  await write(stdout, argv.includes("--json") ? `${JSON.stringify(report, null, 2)}\n` : formatDoctor(report));
  return report.ok ? 0 : 1;
}
