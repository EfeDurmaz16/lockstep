import { resolve } from "node:path";
import { loadScenarios } from "../audit.js";
import { generateSurfaces } from "../generate.js";
import { formatImpact, impactExitCode, observeDiff } from "../impact.js";
import { packageRoot } from "../project.js";
import { diffGenerated, formatRegen } from "../regen.js";
import { loadOpenApi } from "./shared.js";
import { exitAfterOutput } from "./exit.js";

export async function run(): Promise<void> {
  const fixtures = packageRoot();
  const before = loadOpenApi(resolve(fixtures, "examples/harbor/openapi.yaml"));
  const after = loadOpenApi(resolve(fixtures, "examples/harbor/openapi-v2.yaml"));
  const generated = generateSurfaces(before, { sanitizeIds: true });
  const scenarios = loadScenarios(resolve(fixtures, "examples/harbor/scenarios/harbor.yaml")).scenarios;
  const report = await observeDiff(before, after, scenarios);
  process.stdout.write("UNDERSTAND\n");
  process.stdout.write(`${before.name} ${before.version}: ${before.source.operationCount} operations\n`);
  process.stdout.write("GENERATE\n");
  process.stdout.write(`  ${Object.keys(generated.files).filter((name) => !name.startsWith("skills/")).join("\n  ")}\n`);
  process.stdout.write(formatRegen(diffGenerated(before, after)));
  process.stdout.write("VERIFY\n");
  process.stdout.write("  Harbor published Python 0.1.0: 4 findings (see demo-harbor)\n");
  process.stdout.write("EVOLVE\n");
  process.stdout.write(formatImpact(report));
  return exitAfterOutput(impactExitCode(report));
}
