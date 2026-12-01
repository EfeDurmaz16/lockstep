import { resolve } from "node:path";
import { clientLines, explainAudit, formatAuditHeadline, loadAuditConfig, notComparedLines, runAudit } from "../audit.js";
import { CannotJudgeError, EXIT, judgeEngine } from "../exit-policy.js";
import { runHarborDemo } from "../harbor-demo.js";
import { isSpecUrl } from "../spec-source.js";
import { arg, parseHeaders, positionals, rejectUnknownFlags, usage } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { projectOf, refuseStubSpec, reportJudgment } from "./shared.js";

export async function run(context: CommandContext): Promise<number | void> {
  const { argv, runtime } = context;
  // `audit --surface cli=<...>` is `audit-surface cli=<...>` (design PR 9 decision D9). The row is "own" so --surface
  // reaches here; every other audit keeps the registry's legacy flag check and spec prefetch, done here instead.
  if (argv.includes("--surface")) return (await import("./surface-audit.js")).run({ ...context, argv: argv.filter((word) => word !== "--surface") });
  rejectUnknownFlags("audit", argv);
  const { fetchRemoteDocsFor, prefetchSpecs } = await import("./spec-load.js");
  await prefetchSpecs("audit", argv);
  if (argv.includes("--fetch-refs")) await fetchRemoteDocsFor(argv);
  try {
    if (argv.includes("--demo")) {
      const out = resolve(arg("--out", argv) ?? "lockstep-audit");
      const demo = await runHarborDemo(out, undefined, runtime);
      process.stdout.write(`Harbor demo: before ${demo.before.findings.length} findings, after ${demo.after.findings.length} findings\n`);
      process.stdout.write(`Wrote ${resolve(out, "harbor-demo.html")}\n`);
      return demo.before.findings.length > 0 && demo.after.findings.length === 0 ? 0 : 1;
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
    const out = resolve(arg("--out", argv) ?? "lockstep-audit");
    const audit = await runAudit(config, { baseUrl: arg("--base-url", argv), headers: parseHeaders(argv), out }, runtime);
    const verdict = audit.verdict;
    const gating = new Set(verdict.gating);
    process.stdout.write(formatAuditHeadline(audit));
    for (const finding of verdict.findings) {
      const confidence = finding.confidence === "high" || finding.confidence === "certain" ? "" : ` (confidence ${finding.confidence})`;
      process.stdout.write(`  ${gating.has(finding.fingerprint) ? finding.severity : "advisory"} ${finding.code} ${finding.subject}: ${finding.claim}${confidence}\n`);
    }
    for (const line of [...clientLines(audit), ...notComparedLines(audit)]) process.stdout.write(`${line}\n`);
    process.stdout.write(`Wrote ${out}\n`);
    if (argv.includes("--explain")) process.stdout.write(`\n${explainAudit(audit)}`);
    // --require-live (#86) asks for an audit that compared nothing with a live API to fail outright,
    // exit 1 with its reason, where the exit table would say cannot judge (exit 2).
    if (argv.includes("--require-live") && (verdict.result === "cannot-judge" || !audit.target.startsWith("live"))) {
      const why = verdict.result === "cannot-judge" ? (verdict.cannotJudge ?? "nothing was compared") : "no live base URL was given, so the clients ran against the stand-in";
      process.stderr.write(`audit checked nothing live: ${why}. Pass --base-url <sandbox url> with a token, or drop --require-live.\n`);
      return EXIT.finding;
    }
    // An audit compares the clients a company ships with its API. One that passes with no client
    // configured compared none: exit 2, never a green audit (the API against the spec alone is `trust`).
    const noClient = verdict.result === "pass" && (config.clients ?? []).length === 0 && !config.includeGenerated;
    if (noClient) return reportJudgment(judgeEngine("audit", { result: "cannot-judge", cannotJudge: "no client is configured, so no client was compared" }));
    return reportJudgment(judgeEngine("audit", verdict));
  } finally {
    await runtime.workspace.dispose().catch(() => undefined);
  }
}
