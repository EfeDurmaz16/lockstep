import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { loadAuditConfig, type AuditConfig } from "../audit.js";
import { EXIT, judgeEngine } from "../exit-policy.js";
import { projectLoadOptions } from "../kit/inputs.js";
import { invocationCwd } from "../project.js";
import { isSpecUrl } from "../spec-source.js";
import { authRefusalFailure, formatTrust, runTrust, writeTrustFolder } from "../trust.js";
import { arg } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { graphqlProjectName, loadOpenApi, projectOf, refuseStub, remoteRefOptions, reportJudgment, sources, specFrom } from "./shared.js";

export async function run({ argv, runtime }: CommandContext): Promise<number | void> {
  try {
    const project = projectOf(argv);
    refuseStub("trust", argv, project);
    const spec = specFrom(argv, project);
    // The legacy view is read here only for the base URL the spec's own servers block names.
    const ir = loadOpenApi(spec, { overlay: project?.overlay, webhookSignature: project?.webhookSignature, graphqlName: graphqlProjectName(argv, project) });
    const baseUrl = arg("--base-url", argv) ?? ir.baseUrl;
    const out = resolve(arg("--out", argv) ?? "lockstep-trust");
    const limitRaw = arg("--limit", argv);
    const credential = [project?.tokenEnv, "LOCKSTEP_TOKEN"].find((name) => name !== undefined && runtime.creds.get(name) !== undefined);
    // The clients lockstep adapt wrote into the project run beside the control. A project file that
    // is not an audit config (no spec of its own) has none.
    let config: AuditConfig | undefined;
    if (project && existsSync(project.path)) {
      try {
        config = loadAuditConfig(project.path);
      } catch {
        config = undefined;
      }
    }
    const text = isSpecUrl(spec) && sources.has(spec) ? sources.read(spec) : undefined;
    const report = await runTrust({
      spec,
      baseUrl,
      cwd: process.cwd(),
      ...(limitRaw !== undefined ? { limit: Number(limitRaw) } : {}),
      ...(arg("--registry", argv) !== undefined ? { registry: arg("--registry", argv)! } : {}),
      projectRoot: project ? dirname(project.path) : invocationCwd(),
      load: { ...projectLoadOptions(project), ...(remoteRefOptions() ?? {}), ...(text !== undefined ? { text } : {}) },
      ...(credential !== undefined ? { credential } : {}),
      ...(config?.clients?.length ? { clients: config.clients, headers: config.headers ?? {} } : {}),
    }, runtime);
    writeTrustFolder(out, report, runtime);
    process.stdout.write(formatTrust(report));
    process.stdout.write(`Wrote ${out}\n`);
    // --fail-on-auth (#86): a read the API refused with 401 or 403 fails the run, exit 1,
    // where the exit table would call an all-refused run cannot judge (exit 2).
    const refused = argv.includes("--fail-on-auth") ? authRefusalFailure(report) : undefined;
    if (refused) {
      process.stderr.write(`${refused}\n`);
      return EXIT.finding;
    }
    return reportJudgment(judgeEngine("trust", report.verdict));
  } finally {
    await runtime.workspace.dispose().catch(() => undefined);
  }
}
