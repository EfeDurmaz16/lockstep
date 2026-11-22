import { formatSdkQualityReport, runSdkQualityGate } from "../sdk-quality-gate.js";
import type { CommandContext } from "./registry.js";
import { exitAfterOutput } from "./exit.js";

export async function run({ argv }: CommandContext): Promise<void> {
  const report = runSdkQualityGate(process.cwd());
  process.stdout.write(argv.includes("--json") ? `${JSON.stringify(report, null, 2)}\n` : formatSdkQualityReport(report));
  return exitAfterOutput(report.ok ? 0 : 1);
}
