import { resolve } from "node:path";
import { runHarborDemo } from "../harbor-demo.js";
import { arg } from "./flags.js";
import type { CommandContext } from "./registry.js";

export async function run({ argv, runtime }: CommandContext): Promise<number | void> {
  try {
    const demo = await runHarborDemo(resolve(arg("--out", argv) ?? "lockstep-audit"), undefined, runtime);
    process.stdout.write(`BEFORE ${demo.before.findings.length} findings\n`);
    for (const finding of demo.before.findings) process.stdout.write(`  ${finding.severity} ${finding.step}: ${finding.cause}\n`);
    process.stdout.write(`AFTER ${demo.after.findings.length} findings\n`);
    if (demo.before.findings.length > 0 && demo.after.findings.length === 0) {
      process.stdout.write("published Python FAIL → PASS. suite is green.\n");
      return 0;
    }
    return 1;
  } finally {
    await runtime.workspace.dispose().catch(() => undefined);
  }
}
