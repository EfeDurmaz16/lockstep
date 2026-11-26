import { dirname, resolve } from "node:path";
import { EXIT, judgeTrust } from "../exit-policy.js";
import { invocationCwd } from "../project.js";
import { authRefusalFailure, formatTrust, runTrust, writeTrustFolder } from "../trust.js";
import { arg } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { graphqlProjectName, loadOpenApi, projectOf, refuseStub, reportJudgment, specFrom } from "./shared.js";
import { exitAfterOutput } from "./exit.js";

export async function run({ argv, runtime }: CommandContext): Promise<void> {
  const project = projectOf(argv);
  refuseStub("trust", argv, project);
  const ir = loadOpenApi(specFrom(argv, project), {
    overlay: project?.overlay,
    webhookSignature: project?.webhookSignature,
    graphqlName: graphqlProjectName(argv, project),
  });
  const baseUrl = arg("--base-url", argv) ?? ir.baseUrl;
  const out = resolve(arg("--out", argv) ?? "lockstep-trust");
  const limitRaw = arg("--limit", argv);
  const limit = limitRaw === undefined ? undefined : Number(limitRaw);
  // LOCKSTEP_TOKEN, else the variable the project names (api.tokenEnv): a kit's nightly job sets only its own.
  // The runtime's environment view keeps the project's token names (projectNames), so no ambient read is added.
  const named = project?.tokenEnv && project.tokenEnv !== "LOCKSTEP_TOKEN" ? runtime.env.get(project.tokenEnv) : undefined;
  const token = process.env.LOCKSTEP_TOKEN || named;
  const report = await runTrust(ir, {
    baseUrl,
    token,
    limit,
    registry: arg("--registry", argv),
    waiveOmissions: project?.overlay?.waiveOmissions,
    projectRoot: project ? dirname(project.path) : invocationCwd(),
  });
  writeTrustFolder(out, report, token);
  process.stdout.write(formatTrust(report));
  process.stdout.write(`Wrote ${out}\n`);
  // --fail-on-auth (#86): a GET the API refused with 401 or 403 fails the run, exit 1,
  // where the #89 exit table would call an all-refused run cannot judge (exit 2).
  const refused = argv.includes("--fail-on-auth") ? authRefusalFailure(report) : undefined;
  if (refused) {
    process.stderr.write(`${refused}\n`);
    return exitAfterOutput(EXIT.finding);
  }
  return exitAfterOutput(reportJudgment(judgeTrust(report, { baseUrl, tokenSet: Boolean(token) })));
}
