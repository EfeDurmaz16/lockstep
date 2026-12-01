import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describeUpsert, dryRunFooter, writeOut } from "../commands/pr-check.js";
import { diffIr } from "../impact.js";
import type { ApiIR } from "../ir.js";
import type { ProjectConfig } from "../project.js";
import { GitHubClient, repoName } from "./client.js";
import { GITHUB_VALUE_FLAGS } from "./flags.js";
import { readActionsContext, type ActionsContext } from "./context.js";
import { loadFleet, type FleetConfig, type GeneratedTarget, type HandwrittenTarget } from "./fleet.js";
import { isMissing, repoRelative, specAtBase } from "./git.js";
import { formatHandwritten, issueMarker, issueTitle, renderIssueBody, scanHandwritten } from "./handwritten.js";
import { parseSpec } from "./kit.js";
import { appendJobSummary } from "./output.js";
import { applySync, formatSyncPlan, planSync, type SyncContext, type SyncPlan } from "./sync.js";
import { findIssue, fitBody, upsertIssue, type UpsertResult } from "./upsert.js";
import { readState, tickedKeys } from "./handwritten-state.js";
import { labelOf } from "./explain.js";
import { CommandFence, oneLine, oneLineReport } from "./sanitize.js";

/**
 * sync, the last of the three GitHub commands still here (pr-check and bump moved to src/commands on the
 * ChangeSet; stage T1 moves sync onto the train and deletes this file).
 * src/cli.ts only parses the command name and hands argv here, so the shared
 * CLI file stays small.
 *
 * Every command is a dry run unless --write is passed. A dry run still reads
 * from GitHub when a token is set, so the plan can say "would update #12"
 * instead of "would write something".
 */

export interface CommandDeps {
  project?: ProjectConfig;
  /** Directory the user ran the command from. */
  cwd: string;
  env?: NodeJS.ProcessEnv;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  fetch?: typeof fetch;
  /** Set by runGithubCommand in GitHub Actions: stdout runs inside a stop-commands block. */
  fence?: CommandFence;
}

export const GITHUB_COMMANDS = ["sync"] as const;

export { GITHUB_BOOLEAN_FLAGS, GITHUB_VALUE_FLAGS } from "./flags.js";

const VALUE_FLAGS = new Set<string>([...GITHUB_VALUE_FLAGS, "--out", "--only", "--scenarios", "--config"]);

class UsageError extends Error {}

function flag(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) throw new UsageError(`${name} requires a value`);
  return value;
}

function positionals(argv: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i] ?? "";
    if (VALUE_FLAGS.has(value)) {
      i += 1;
      continue;
    }
    if (!value.startsWith("-")) out.push(value);
  }
  return out;
}

interface Loaded {
  specFile: string;
  /** Spec path as a reader of the repository sees it. */
  specPath: string;
  specText: string;
  after: ApiIR;
  base?: { text: string; ir: ApiIR; label: string; /** Git commit the base was read at, for --base. */ commit?: string };
  /** Why there is no base, when there is none. A missing base is never read as "no change". */
  noBase?: string;
  context: ActionsContext;
}

function loadSpecs(argv: string[], deps: CommandDeps, needBase: boolean): Loaded {
  const context = readActionsContext(deps.env ?? process.env);
  const given = positionals(argv)[0];
  const specFile = given ? resolve(deps.cwd, given) : deps.project?.spec;
  if (!specFile) throw new UsageError("Need the spec file: pass its path, or set api.spec in lockstep.yaml.");
  if (!existsSync(specFile)) throw new UsageError(`${specFile} not found.`);
  const specText = readFileSync(specFile, "utf8");
  const after = parseSpec(specFile, specText, deps.project);
  const baseFile = flag(argv, "--base-spec");
  const explicitRef = flag(argv, "--base");
  // A push event names the commit before the push. It is a base only when nothing more explicit is given.
  const fromPush = !explicitRef && !baseFile && !context.baseSha ? context.beforeSha : undefined;
  const baseRef = explicitRef ?? (baseFile ? undefined : context.baseSha ?? fromPush);
  let base: Loaded["base"];
  let noBase: string | undefined;
  if (baseFile) {
    const path = resolve(deps.cwd, baseFile);
    if (!existsSync(path)) throw new UsageError(`${path} not found.`);
    const text = readFileSync(path, "utf8");
    base = { text, ir: parseSpec(path, text, deps.project), label: baseFile };
  } else if (baseRef) {
    let found: ReturnType<typeof specAtBase>;
    try {
      found = specAtBase(specFile, baseRef);
    } catch (error) {
      // A shallow checkout does not hold the commit before the push. Say so; do not fail the run.
      if (!fromPush) throw error;
      found = { commit: fromPush, reason: `the commit before this push (${fromPush.slice(0, 7)}) is not in this checkout (check out with fetch-depth: 0)` };
    }
    if (isMissing(found)) {
      noBase = `${found.reason}, so there is nothing to compare. Pass --base-spec <file> to compare against a spec elsewhere.`;
    } else {
      const label = `${baseRef} (${found.commit.slice(0, 7)})${found.movedFrom ? `, moved from ${found.movedFrom}` : ""}`;
      base = { text: found.text, ir: parseSpec(found.movedFrom ?? specFile, found.text, deps.project), label, commit: found.commit };
    }
  } else if (needBase) {
    throw new UsageError("Need the spec to compare against: pass --base <git ref> or --base-spec <file>.");
  } else {
    noBase = "No base was given and this run is neither a pull request nor a push, so there is nothing to compare. Pass --base <git ref> or --base-spec <file>.";
  }
  return { specFile, specPath: repoRelative(specFile, deps.cwd), specText, after, ...(base ? { base } : {}), ...(noBase ? { noBase } : {}), context };
}

function clientFor(argv: string[], deps: CommandDeps, context: ActionsContext): GitHubClient {
  const err = deps.stderr ?? ((text: string) => process.stderr.write(text));
  return new GitHubClient({
    token: context.token,
    apiUrl: context.apiUrl,
    write: argv.includes("--write"),
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
    ...(argv.includes("--verbose") ? { log: (line: string) => err(`github: ${line}\n`) } : {}),
  });
}







// -------------------------------------------------------------------- sync

function specLink(argv: string[], context: ActionsContext): { specUrl?: string; specLabel?: string } {
  const explicit = flag(argv, "--spec-url");
  if (explicit) return { specUrl: explicit };
  if (context.repo && context.sha) {
    return {
      specUrl: `${context.serverUrl}/${repoName(context.repo)}/commit/${context.sha}`,
      specLabel: `${repoName(context.repo)}@${context.sha.slice(0, 7)}`,
    };
  }
  return {};
}

interface SyncOutcome {
  id: string;
  repo: string;
  kind: "generated" | "handwritten";
  action: string;
  ok: boolean;
  lines: string[];
  plan?: SyncPlan;
  issue?: UpsertResult;
}

async function syncGenerated(target: GeneratedTarget, context: SyncContext, dir: string): Promise<SyncOutcome> {
  let plan = await planSync(target, context);
  const files: string[] = [];
  if (plan.changes.length) {
    files.push(writeOut(dir, `${target.id}.patch`, plan.patch));
    files.push(writeOut(dir, `${target.id}.pr.md`, `# ${plan.title}\n\n${plan.body}`));
  }
  plan = await applySync(plan, context);
  const lines = formatSyncPlan(plan, context.client.write);
  for (const file of files) lines.push(`  wrote ${file}`);
  return { id: target.id, repo: repoName(target.repo), kind: "generated", action: plan.action, ok: plan.action !== "blocked", lines, plan };
}

async function syncHandwritten(target: HandwrittenTarget, loaded: Loaded, deps: CommandDeps, client: GitHubClient, link: { specUrl?: string; specLabel?: string }, dir: string): Promise<SyncOutcome> {
  const report = loaded.base
    ? oneLineReport(diffIr(loaded.base.ir, loaded.after, [], { waiveOmissions: deps.project?.overlay?.waiveOmissions }))
    : undefined;
  // What is still open lives in the issue. Read it first, so this run adds to it instead of replacing it.
  const mark = issueMarker(target);
  const found = await findIssue(client, target.repo, mark, target.labels);
  const carried = readState(found?.existing?.body)?.items ?? [];
  const ticked = tickedKeys(found?.existing?.body);
  const scan = scanHandwritten({ target, after: loaded.after, ...(loaded.base ? { before: loaded.base.ir } : {}), ...(report ? { report } : {}), project: deps.project, carried, ticked });
  const body = fitBody(renderIssueBody(scan, loaded.after, { blobBase: `${loaded.context.serverUrl}/${repoName(target.repo)}/blob/HEAD`, ...link }));
  const title = issueTitle(scan, oneLine(loaded.after.name));
  const file = writeOut(dir, `${target.id}.issue.md`, `# ${title}\n\n${body}`);
  const result = await upsertIssue(client, target.repo, { mark, title, body, labels: target.labels, resolved: scan.findings.length === 0 }, found);
  const count = (kind: string): number => scan.findings.filter((finding) => finding.kind === kind).length;
  const lines = [
    `${target.id} (${repoName(target.repo)}, hand-written ${target.language}): ${count("removed")} removed, ${count("changed")} changed, ${scan.scanned ? count("missing") : "?"} missing${scan.scanned ? `, ${scan.operationsFound} of ${scan.operationsInSpec} operations found in ${scan.filesScanned} files` : " (no checkout to scan)"}`,
    ...(loaded.base ? [] : [`  no base spec: ${loaded.noBase ?? "nothing to compare"} Changes from this push could not be listed. Items already open on the issue are kept.`]),
    ...(carried.length ? [`  carried:  ${carried.length} open from earlier runs, ${scan.resolved.length} resolved now`] : []),
    ...scan.resolved.map((row) => `  resolved: ${row.item.method} ${row.item.path} ${labelOf({ ...row.item.change, surfaces: [] })} (${row.why})`),
    `  ${describeUpsert(result, "issue", repoName(target.repo))}`,
    `  title:    ${title}`,
    ...formatHandwritten(scan),
    `  wrote ${file}`,
  ];
  return { id: target.id, repo: repoName(target.repo), kind: "handwritten", action: result.action, ok: true, lines, issue: result };
}

async function sync(argv: string[], deps: CommandDeps): Promise<number> {
  const out = deps.stdout ?? ((text: string) => process.stdout.write(text));
  const loaded = loadSpecs(argv, deps, false);
  const fleet: FleetConfig | undefined = loadFleet(deps.cwd, flag(argv, "--fleet"));
  if (!fleet) throw new UsageError("sync needs a fleet file listing the SDK repositories: .lockstep/fleet.yml, or --fleet <file>. See docs/github.md.");
  const only = flag(argv, "--only")?.split(",").map((id) => id.trim()).filter(Boolean);
  const targets = fleet.targets.filter((target) => !only || only.includes(target.id));
  if (only && targets.length !== only.length) {
    const known = fleet.targets.map((target) => target.id);
    throw new UsageError(`--only names an SDK that is not in the fleet file: ${only.filter((id) => !known.includes(id)).join(", ")}. Known: ${known.join(", ")}.`);
  }
  const client = clientFor(argv, deps, loaded.context);
  const link = specLink(argv, loaded.context);
  const dir = resolve(deps.cwd, flag(argv, "--out") ?? ".lockstep/sync");
  const context: SyncContext = {
    client,
    project: deps.project,
    specPath: loaded.specFile,
    specText: loaded.specText,
    after: loaded.after,
    ...(loaded.base ? { baseSpec: { text: loaded.base.text, ir: loaded.base.ir } } : {}),
    ...link,
    forceBranch: argv.includes("--force-branch"),
  };
  const outcomes: SyncOutcome[] = [];
  for (const target of targets) {
    try {
      outcomes.push(target.kind === "generated"
        ? await syncGenerated(target, context, dir)
        : await syncHandwritten(target, loaded, deps, client, link, dir));
    } catch (error) {
      // One repository failing must not stop the others. The message is scrubbed of the token.
      const message = client.scrub(error instanceof Error ? error.message : String(error));
      outcomes.push({ id: target.id, repo: repoName(target.repo), kind: target.kind, action: "error", ok: false, lines: [`${target.id} (${repoName(target.repo)}): FAILED`, `  ${message}`] });
    }
  }
  const planJson = {
    spec: loaded.specPath,
    write: client.write,
    targets: outcomes.map((outcome) => ({
      id: outcome.id,
      repo: outcome.repo,
      kind: outcome.kind,
      action: outcome.action,
      ok: outcome.ok,
      ...(outcome.plan ? {
        reason: outcome.plan.reason,
        branch: outcome.plan.branch,
        base: outcome.plan.base,
        title: outcome.plan.title,
        version: outcome.plan.version,
        digest: outcome.plan.digest,
        pull: outcome.plan.pull,
        files: outcome.plan.changes.map((change) => ({ path: change.path, status: change.status })),
      } : {}),
      ...(outcome.issue ? { issue: outcome.issue } : {}),
    })),
    planned: client.planned.map((planned) => ({ method: planned.method, path: planned.path, summary: planned.summary })),
  };
  const planPath = writeOut(dir, "plan.json", `${JSON.stringify(planJson, null, 2)}\n`);
  if (argv.includes("--json")) {
    out(`${JSON.stringify(planJson, null, 2)}\n`);
  } else {
    out(`SYNC ${client.write ? "" : "(dry run) "}${loaded.specPath}: ${oneLine(loaded.after.name)} ${oneLine(loaded.after.version)}, ${targets.length} SDK ${targets.length === 1 ? "repository" : "repositories"}\n`);
    if (!client.canRead) out("No token set (LOCKSTEP_GITHUB_TOKEN or GITHUB_TOKEN): GitHub was not read. The plan below is built from the base spec.\n");
    out("\n");
    for (const outcome of outcomes) out(`${outcome.lines.join("\n")}\n\n`);
    out(`wrote ${planPath}\n`);
    for (const line of dryRunFooter(client)) out(`${line}\n`);
  }
  appendJobSummary(loaded.context.summaryPath, ["## Lockstep sync", "", "```", ...outcomes.flatMap((outcome) => outcome.lines), "```"].join("\n"));
  return outcomes.every((outcome) => outcome.ok) ? 0 : 1;
}

/** Entry point for src/cli.ts. Returns the process exit code. */
export async function runGithubCommand(command: string, argv: string[], deps: CommandDeps): Promise<number> {
  const err = deps.stderr ?? ((text: string) => process.stderr.write(text));
  const write = deps.stdout ?? ((text: string) => process.stdout.write(text));
  // In Actions, nothing a spec put in a name may run as a workflow command: fence all of stdout.
  const fence = (deps.env ?? process.env).GITHUB_ACTIONS === "true" ? new CommandFence(write) : undefined;
  const run = { ...deps, stdout: write, ...(fence ? { fence } : {}) };
  fence?.stop();
  try {
    if (command === "sync") return await sync(argv, run);
    throw new UsageError(`unknown command ${command}`);
  } catch (error) {
    if (error instanceof UsageError) {
      err(`${error.message}\nRun lockstep help ${command}.\n`);
      return 2;
    }
    throw error;
  } finally {
    fence?.resume();
  }
}
