// lockstep dashboard: a judged report in, one GitHub issue out (design PR 10 section 4.13). Finds or creates the
// dashboard issue in --repo, acts on the boxes a person ticked (approve-fix opens the fix through applyFix, the same
// call `lockstep fix --repo --write` makes), and rewrites the body. Nothing is written without --write. Exit 0, or 2
// when the file is not a lockstep.org-report/v2 report or a write was refused.
import type { RuntimeContext } from "../runtime/index.js";
import { parseArgs, UsageError, generatedTargets, type CommandIo, type ParsedArgs } from "./fleet.js";
import { githubFor, parseRepoFlag, readJudgedReport } from "./fix.js";
import { DASHBOARD_FLAGS } from "./index.js";
import type { CommandContext } from "./registry.js";

const USAGE = "usage: lockstep dashboard <report.json> --repo owner/name [--write]";

/** The library entry. Returns the exit code. */
export async function runDashboardCommand(argv: readonly string[], runtime: RuntimeContext, io: CommandIo): Promise<number> {
  let parsed: ParsedArgs;
  const last = (name: string): string | undefined => parsed.values.get(name)?.at(-1);
  let report: import("../org/report/model.js").JudgedReport;
  let repo: import("../github/client.js").RepoRef;
  let github: import("../github/client.js").GitHubClient;
  const write = argv.includes("--write");
  try {
    parsed = parseArgs(argv, DASHBOARD_FLAGS, "dashboard");
    if (parsed.positionals.length !== 1) throw new UsageError("lockstep dashboard takes one report.json");
    report = readJudgedReport(parsed.positionals[0]!, runtime.cwd);
    const named = last("--repo");
    if (named === undefined) throw new UsageError("lockstep dashboard needs --repo owner/name: the repository that holds the issue");
    repo = parseRepoFlag(named);
    github = await githubFor(runtime, { write, ...(last("--token-env") !== undefined ? { tokenEnv: last("--token-env")! } : {}) });
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    io.err(`${error.message}\n${USAGE}\n`);
    return 2;
  }
  const [{ runDashboard }, { applyFix }] = await Promise.all([import("../org/dashboard.js"), import("../org/fix/apply.js")]);
  const fixContext = { inventory: report.facts.inventory, reads: new Map(), generatedTarget: await generatedTargets(runtime, io) };
  let result: Awaited<ReturnType<typeof runDashboard>>;
  try {
    result = await runDashboard(report, github, repo, { write, fixContext, apply: applyFix });
  } catch (error) {
    io.err(`lockstep dashboard: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
  const where = `${repo.owner}/${repo.repo}`;
  const lines = [`dashboard issue on ${where}: ${result.issue.action}${result.issue.id !== undefined ? ` #${result.issue.id}` : ""}${write ? "" : " (dry run: nothing was written; pass --write)"}`];
  for (const acted of result.acted) lines.push(`- ${acted.command} ${acted.key}: ${typeof acted.result === "string" ? acted.result : acted.result.action === "skipped" ? `skipped, ${acted.result.why}` : acted.result.action}`);
  io.out(`${lines.join("\n")}\n`);
  const refused = result.issue.action === "forbidden" || result.acted.some((row) => typeof row.result !== "string" && row.result.action === "skipped" && /^the token may not /.test(row.result.why));
  return refused ? 2 : 0;
}

export async function run({ argv, runtime, stdout, stderr }: CommandContext): Promise<number> {
  return runDashboardCommand(argv, runtime, { out: (text) => void stdout.write(text), err: (text) => void stderr.write(text) });
}
