import { resolve } from "node:path";
import { loadScenarios } from "../audit.js";
import { diffIr, formatImpact, impactExitCode, observeDiff } from "../impact.js";
import { arg, parseHeaders, positionals, usage } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { loadOpenApi, projectOf, specRef } from "./shared.js";
import { exitAfterOutput } from "./exit.js";

export async function run({ argv }: CommandContext): Promise<void> {
  const project = projectOf(argv);
  const files = positionals(argv);
  const beforePath = files[0] ?? project?.evolve?.before;
  const afterPath = files[1] ?? project?.evolve?.after;
  if (!beforePath || !afterPath) {
    process.stderr.write("Need two OpenAPI files, or evolve.before and evolve.after in lockstep.yaml.\n\n");
    usage();
  }
  const parseOptions = { overlay: project?.overlay, graphqlName: files.length ? undefined : project?.name };
  const before = loadOpenApi(specRef(beforePath), parseOptions);
  const after = loadOpenApi(specRef(afterPath), parseOptions);
  const scenarioPath = arg("--scenarios", argv) ?? project?.evolve?.scenarios ?? project?.scenarios;
  const scenarios = scenarioPath ? loadScenarios(resolve(scenarioPath)).scenarios : [];
  const liveUrl = arg("--base-url", argv);
  const waiveOmissions = project?.overlay?.waiveOmissions;
  const report = argv.includes("--observe")
    ? await observeDiff(before, after, scenarios, liveUrl
      ? { baseUrl: liveUrl, token: arg("--token", argv), headers: parseHeaders(argv), waiveOmissions }
      : { waiveOmissions })
    : diffIr(before, after, scenarios, { waiveOmissions });
  if (argv.includes("--json")) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else process.stdout.write(formatImpact(report));
  return exitAfterOutput(impactExitCode(report, { failOnPredicted: argv.includes("--fail-on-predicted") }));
}
