import { resolve } from "node:path";
import { normalizationSummary, renderExplain } from "../audit-explain.js";
import { auditCheckedNothing, formatAuditHeadline, harnessCouldNotDrive, loadAuditConfig, runAudit } from "../audit.js";
import { CannotJudgeError, EXIT, judgeAudit } from "../exit-policy.js";
import { runHarborDemo } from "../harbor-demo.js";
import { isSpecUrl } from "../spec-source.js";
import { arg, parseHeaders, positionals, usage } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { projectOf, refuseStubSpec, reportJudgment } from "./shared.js";
import { exitAfterOutput } from "./exit.js";

export async function run({ argv }: CommandContext): Promise<void> {
  if (argv.includes("--demo")) {
    const out = resolve(arg("--out", argv) ?? "lockstep-audit");
    const demo = await runHarborDemo(out);
    process.stdout.write(
      `Harbor demo: before ${demo.before.findings.length} findings, after ${demo.after.findings.length} findings\n`,
    );
    process.stdout.write(`Wrote ${resolve(out, "harbor-demo.html")}\n`);
    return exitAfterOutput(demo.before.findings.length > 0 && demo.after.findings.length === 0 ? 0 : 1);
  }
  const project = projectOf(argv);
  const configPath = arg("--config", argv) ?? positionals(argv)[0] ?? project?.path;
  if (!configPath) {
    process.stderr.write("Need --config lockstep.yaml, or a lockstep.yaml in this directory.\n\n");
    usage();
  }
  const config = loadAuditConfig(resolve(configPath));
  if (isSpecUrl(config.spec)) {
    throw new CannotJudgeError({
      command: "audit",
      reason: "audit reads api.spec from a file, and api.spec is a URL",
      next: ["download the spec next to lockstep.yaml and set api.spec to that path, then: lockstep audit"],
    });
  }
  refuseStubSpec("audit", argv, config.spec, resolve(configPath));
  const auditToken = process.env[config.tokenEnv ?? "LOCKSTEP_TOKEN"] || arg("--token", argv);
  const result = await runAudit(config, {
    baseUrl: arg("--base-url", argv),
    token: auditToken,
    headers: parseHeaders(argv),
    out: resolve(arg("--out", argv) ?? "lockstep-audit"),
  });
  process.stdout.write(formatAuditHeadline(result));
  for (const finding of result.findings) {
    const confidence = finding.confidence === "high" ? "" : ` (confidence ${finding.confidence})`;
    process.stdout.write(`  ${finding.severity} ${finding.id} ${finding.cause}${confidence}\n`);
  }
  const waived = normalizationSummary(result);
  if (waived) process.stdout.write(`${waived}\n`);
  if (argv.includes("--explain")) process.stdout.write(`\n${renderExplain(result)}`);
  // --require-live (#86) asks for an audit that compared nothing to fail outright, exit 1
  // with its reason, where the #89 exit table would say cannot judge (exit 2).
  const nothing = argv.includes("--require-live") ? auditCheckedNothing(result, config) : undefined;
  if (nothing) {
    process.stderr.write(`${nothing}\n`);
    return exitAfterOutput(EXIT.finding);
  }
  return exitAfterOutput(reportJudgment(judgeAudit({
    result,
    clients: (config.clients?.length ?? 0) + (result.generated ? 2 : 0),
    harnessCouldNotDrive: harnessCouldNotDrive(result),
    scenariosPath: config.scenarios,
    tokenSet: Boolean(auditToken),
  })));
}
