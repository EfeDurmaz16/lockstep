// `lockstep pr-check <spec> [--base <ref> | --base-spec <file>]` (design-pr8 2.13): the ChangeSet of a spec pull
// request, then the outputs GitHub reads: annotations, one sticky comment (found again by its marker), one
// check run, SARIF and the job summary. Labels are read from the API when a token is there, so a
// `lockstep:breaking-ok` label added after the pull request opened is honored. `--approve <fingerprint>
// --reason <text>` stores one approval in the baseline; the label and --allow-breaking approve this run only.
//
// Exit codes: 0 passing (or neutral: no base to compare); 1 failing; 2 cannot judge (a bad argument, the
// engine refused or crashed, GitHub did not answer); 3 passing on the reduced native fallback.
//
// The spec location, kit sources and GitHub plumbing here are shared with bump (and, until stage T1, sync).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { approve, BREAKING_OK_LABEL } from "../change/approvals.js";
import { buildChangeSet, changeSetJson, loadedSpec, type ChangeInput, type RemoteDocs } from "../change/changeset.js";
import type { ChangeSet, ReleasePolicy } from "../change/model.js";
import type { ObserveResult } from "../change/observe.js";

/** The observe module loads the check engine; it is imported only when a probe runs. */
let observeModule: typeof import("../change/observe.js") | undefined;
import { policyOf } from "../change/policy.js";
import { renderAnnotations } from "../change/render/annotations.js";
import { commentMarker, renderComment } from "../change/render/pr-comment.js";
import { renderSarif } from "../change/render/sarif.js";
import { renderTerminal } from "../change/render/terminal.js";
import { EXIT } from "../exit-policy.js";
import { GitHubApiError, GitHubClient, parseRepo, repoName, type RepoRef } from "../github/client.js";
import { actionsEnvOf, pullLabels, readActionsContext, type ActionsContext } from "../github/context.js";
import { fileAtCommit, isMissing, repoRelative, specAtBase } from "../github/git.js";
import { annotationCommands, appendJobSummary, toSarif, type Annotation } from "../github/output.js";
import { CommandFence, oneLine } from "../github/sanitize.js";
import { upsertCheckRun, upsertComment, type CheckConclusion, type UpsertResult } from "../github/upsert.js";
import type { GenerationInputs, KitSources } from "../kit/inputs.js";
import { readKitSources, PROJECT_FILE } from "../kit/inputs.js";
import { CHANGELOG_FILE, RELEASE_FILE } from "../kit/release.js";
import { supersededEntry } from "../kit/release-write.js";
import { LOCKFILE_NAME } from "../lock/v2.js";
import type { ProjectConfig } from "../project.js";
import { GITHUB_TOKEN_NAMES, isLoopbackHost } from "../runtime/credentials.js";
import type { RuntimeContext } from "../runtime/context.js";
import { loadBaseline } from "../suppress/baseline.js";
import {
  engineErrorExit,
  engineOptions,
  failOnOf,
  hasFlag,
  ioOf,
  parseArgs,
  reducedOr,
  refusePrivateSpecUrl,
  refuseWhen,
  rowFlags,
  sideInputs,
  targetsOf,
  UsageError,
  valueOf,
  type CommandIo,
  type ParsedArgs,
} from "./diff.js";
import type { CommandContext } from "./registry.js";

/* ------------------------------------------------------------------------
 * Shared with bump (and sync, until stage T1).
 * --------------------------------------------------------------------- */

export interface GithubDeps {
  /** The directory the user ran the command from. */
  cwd: string;
  project?: ProjectConfig;
  /** The Actions variables (actionsEnvOf(runtime.env) from the CLI; a test passes its own). */
  env: Readonly<Record<string, string | undefined>>;
  /** Set in GitHub Actions: stdout runs inside a stop-commands block. */
  fence?: CommandFence;
  /** The remote $ref documents --fetch-refs read before the command ran. */
  remote?: RemoteDocs;
}

export interface LocatedSpecs {
  specFile: string;
  /** The spec path as a reader of the repository sees it. */
  specPath: string;
  specText: string;
  base?: { input: string; text: string; label: string; /** The git commit the base was read at, for --base. */ commit?: string };
  /** Why there is no base, when there is none. A missing base is never read as "no change". */
  noBase?: string;
  context: ActionsContext;
}

/** The spec of this change and the one it is compared with: --base-spec, --base <ref>, or the pull request's or push's base. */
export function locateSpecs(args: ParsedArgs, deps: GithubDeps, needBase: boolean): LocatedSpecs {
  const context = readActionsContext(deps.env);
  const given = args.positionals[0];
  const specFile = given ? resolve(deps.cwd, given) : deps.project?.spec;
  if (!specFile) throw new UsageError("Need the spec file: pass its path, or set api.spec in lockstep.yaml.");
  if (!existsSync(specFile)) throw new UsageError(`${specFile} not found.`);
  const specText = readFileText(specFile);
  const baseFile = valueOf(args, "--base-spec");
  const explicitRef = valueOf(args, "--base");
  // A push event names the commit before the push. It is a base only when nothing more explicit is given.
  const fromPush = !explicitRef && !baseFile && !context.baseSha ? context.beforeSha : undefined;
  const baseRef = explicitRef ?? (baseFile ? undefined : context.baseSha ?? fromPush);
  let base: LocatedSpecs["base"];
  let noBase: string | undefined;
  if (baseFile) {
    const path = resolve(deps.cwd, baseFile);
    if (!existsSync(path)) throw new UsageError(`${path} not found.`);
    base = { input: path, text: readFileText(path), label: baseFile };
  } else if (baseRef) {
    let found: ReturnType<typeof specAtBase>;
    try {
      found = specAtBase(specFile, baseRef);
    } catch (error) {
      // A shallow checkout does not hold the commit before the push. Say so; do not fail the run.
      if (!fromPush) throw new UsageError(error instanceof Error ? error.message : String(error));
      found = { commit: fromPush, reason: `the commit before this push (${fromPush.slice(0, 7)}) is not in this checkout (check out with fetch-depth: 0)` };
    }
    if (isMissing(found)) {
      noBase = `${found.reason}, so there is nothing to compare. Pass --base-spec <file> to compare against a spec elsewhere.`;
    } else {
      const label = `${baseRef} (${found.commit.slice(0, 7)})${found.movedFrom ? `, moved from ${found.movedFrom}` : ""}`;
      base = { input: specFile, text: found.text, label, commit: found.commit };
    }
  } else if (needBase) {
    throw new UsageError("Need the spec to compare against: pass --base <git ref> or --base-spec <file>.");
  } else {
    noBase = "No base was given and this run is neither a pull request nor a push, so there is nothing to compare. Pass --base <git ref> or --base-spec <file>.";
  }
  return { specFile, specPath: repoRelative(specFile, deps.cwd), specText, ...(base ? { base } : {}), ...(noBase ? { noBase } : {}), context };
}

function readFileText(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    throw new UsageError(`${path} could not be read: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** A kit's generation sources as they were at `commit` (the base side of a pull request). */
function kitSourcesAt(kitDir: string, commit: string): KitSources {
  const at = (rel: string): string | undefined => fileAtCommit(join(kitDir, rel), commit);
  const release = at(RELEASE_FILE);
  const changelog = release === undefined ? at(CHANGELOG_FILE) : undefined;
  const lock = at(LOCKFILE_NAME);
  const workflow = at(join("ci", "lockstep.yml"));
  const projectFile = at(PROJECT_FILE);
  return {
    ...(lock !== undefined ? { lock } : {}),
    ...(release !== undefined ? { release } : {}),
    ...(changelog !== undefined ? { changelog } : {}),
    ...(workflow !== undefined ? { workflow } : {}),
    ...(projectFile !== undefined ? { projectFile } : {}),
  };
}

/**
 * The ChangeInput of a located pair. The kit folder (--kit, else generate.out) gives both sides their lock and
 * release state: the head side from the work tree, the base side from git at the base commit when there is one.
 */
export function changeInputOf(located: LocatedSpecs & { base: NonNullable<LocatedSpecs["base"]> }, deps: GithubDeps, options: { kitDir?: string; approval?: ChangeInput["approval"]; files: boolean; targets?: ChangeInput["targets"]; failOn?: ReleasePolicy["failOn"]; proposed: boolean }): ChangeInput {
  const kitDir = options.kitDir;
  const onDisk = kitDir && existsSync(kitDir) ? readKitSources(kitDir) : undefined;
  const baseSources = kitDir && located.base.commit ? kitSourcesAt(kitDir, located.base.commit) : onDisk;
  const project = deps.project;
  const baseOf = (sources: KitSources | undefined, version?: string): GenerationInputs =>
    sideInputs({ input: located.base.input, text: located.base.text, project, cwd: deps.cwd, ...(sources ? { sources } : {}), ...(version ? { version } : {}) });
  const headOf = (version?: string): GenerationInputs =>
    sideInputs({ input: located.specFile, text: located.specText, project, cwd: deps.cwd, ...(onDisk ? { sources: onDisk } : {}), ...(version ? { version } : {}) });
  const looked = baseOf(baseSources);
  const declared = headOf();
  const proposed = options.proposed && declared.releaseFrom === "release.json" ? declared.release.version : undefined;
  const from = versionBefore(looked, declared, baseSources, (sources) => baseOf(sources)) ?? looked.release.version;
  // Both sides are planned at the version the change starts from, so a package's identity (a Go module's /vN)
  // does not move with the bump this change asks for, and a rerun decides the same set.
  const base = from === looked.release.version ? looked : baseOf(baseSources, from);
  const head = from === declared.release.version ? declared : headOf(from);
  return {
    base,
    head,
    from,
    policy: policyOf(project, options.failOn ? { failOn: options.failOn } : undefined),
    ...(options.approval ? { approval: options.approval } : {}),
    ...(options.targets ? { targets: options.targets } : {}),
    ...(proposed ? { proposed } : {}),
    labels: { base: oneLine(located.base.label), head: located.specPath },
    ...(located.base.commit || located.context.sha ? { commits: { ...(located.base.commit ? { base: located.base.commit } : {}), ...(located.context.sha ? { head: located.context.sha } : {}) } } : {}),
    files: options.files,
    ...(deps.remote ? { remote: deps.remote } : {}),
  };
}

/**
 * The version a change is decided from when the base side's release state already holds this change's entry
 * (a rerun of `bump --write` with --base-spec, where base and head read the same kit folder), or the entry an
 * earlier push of the same change wrote at another head (supersededEntry): the entry before it, or, for the
 * first entry, the version the kit's sources give without release.json. Undefined otherwise (the base side's
 * own version is used).
 */
function versionBefore(base: GenerationInputs, head: GenerationInputs, sources: KitSources | undefined, without: (sources: KitSources) => GenerationInputs): string | undefined {
  const entries = base.release.entries;
  let at = entries.findIndex((entry) => entry.base === base.spec.digest && entry.head === head.spec.digest);
  if (at < 0 && supersededEntry(entries, base.spec.digest, head.spec.digest)) at = 0;
  if (at < 0) return undefined;
  const older = entries[at + 1];
  if (older) return older.version;
  const { release: _release, ...rest } = sources ?? {};
  return without(rest).release.version;
}

/** The credential name the GitHub client sends with, from the runtime's store. */
const GITHUB_API_CREDENTIAL = "LOCKSTEP_GITHUB_API";

/**
 * The GitHub client of a run: the API root from GITHUB_API_URL (an Actions runner, GHES) else
 * runtime.endpoints.githubApi, the token from the runtime's credential store, every request through
 * runtime.http with a timeout. A token the store bound to another origin is sent only to a loopback API
 * (a local fake); it is never re-bound to another remote host.
 */
export function githubClient(runtime: RuntimeContext, context: ActionsContext, deps: GithubDeps, options: { write: boolean; verbose: boolean; io: CommandIo }): GitHubClient {
  const apiUrl = (deps.env.GITHUB_API_URL ? context.apiUrl : runtime.endpoints.githubApi).replace(/\/+$/, "");
  const origin = new URL(apiUrl).origin;
  const name = GITHUB_TOKEN_NAMES.find((candidate) => deps.env[candidate] ?? runtime.env.get(candidate));
  let credential: string | undefined;
  if (name) {
    const held = runtime.creds.get(name);
    if (held && (held.origins.length === 0 || held.origins.includes(origin))) {
      credential = name;
    } else if (!held || isLoopbackHost(new URL(apiUrl).hostname)) {
      const value = deps.env[name] ?? runtime.env.get(name);
      if (value) {
        runtime.creds.add(GITHUB_API_CREDENTIAL, value, { origins: [origin], from: "env" });
        credential = GITHUB_API_CREDENTIAL;
      }
    }
  }
  return new GitHubClient({
    apiUrl,
    write: options.write,
    http: runtime.http,
    ...(credential ? { credential } : {}),
    redact: (text) => runtime.creds.redact(text),
    ...(options.verbose ? { log: (line: string) => options.io.err(`github: ${line}\n`) } : {}),
  });
}

/** One line per upsert, for the terminal. */
export function describeUpsert(result: UpsertResult, what: string, where: string): string {
  const id = result.id !== undefined ? ` (${result.url ?? `#${result.id}`})` : "";
  switch (result.action) {
    case "created": return `${what}: created on ${where}${id}`;
    case "updated": return `${what}: updated on ${where}${id}${result.note ? `, ${result.note}` : ""}`;
    case "unchanged": return `${what}: already up to date on ${where}${id}${result.note ? ` (${result.note})` : ""}`;
    case "would-create": return `${what}: would be created on ${where} (dry run)`;
    case "would-update": return `${what}: would be updated on ${where}${id} (dry run)`;
    case "would-write": return `${what}: would be created or updated on ${where} (dry run; ${result.note})`;
    case "forbidden": return `${what}: not written on ${where}. ${result.note ?? "The token may not write here."}`;
    default: return `${what}: ${result.action}`;
  }
}

export function writeOut(dir: string, name: string, text: string): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, text);
  return path;
}

export function dryRunFooter(client: GitHubClient): string[] {
  const sent = Object.entries(client.sent).filter(([method]) => method !== "GET").reduce((total, [, count]) => total + count, 0);
  if (client.write) return [`Sent ${sent} write ${sent === 1 ? "request" : "requests"} to GitHub.`];
  const lines = [`Dry run: ${client.planned.length} write ${client.planned.length === 1 ? "request" : "requests"} planned, 0 sent. Pass --write to send.`];
  for (const planned of client.planned) lines.push(`  ${planned.method} ${planned.path}  # ${planned.summary}`);
  return lines;
}

/** The deps of a CLI run: the Actions variables from the runtime's environment view, never the process's own. */
export function cliDeps(runtime: RuntimeContext, cwd: string, project: ProjectConfig | undefined, remote?: RemoteDocs): GithubDeps {
  return { cwd, env: actionsEnvOf(runtime.env), ...(project ? { project } : {}), ...(remote ? { remote } : {}) };
}

/**
 * The flags pr-check and bump share and refuse (exit 2), each with what to use instead. bootstrap puts the token
 * of --token-env or --token-stdin on argv as --token; neither command sends it anywhere.
 */
export function refuseSharedGithubFlags(args: ParsedArgs, command: string): void {
  refusePrivateSpecUrl(args, command, "reads its spec from a file, never from a URL");
  refuseWhen(args.values.has("--token"), `${command} does not read --token-env or --token-stdin: ${command === "bump" ? "it sends no request" : `the GitHub token comes from ${GITHUB_TOKEN_NAMES.join(", ")} in the environment`}. Remove the token flag.`);
}

/** The ChangeSet with every spec-controlled string the outputs print on one line (a fork can put `::` lines in a name). */
export function oneLineSet(set: ChangeSet): ChangeSet {
  return {
    ...set,
    base: { ...set.base, label: oneLine(set.base.label) },
    head: { ...set.head, label: oneLine(set.head.label) },
    wire: set.wire.map((row) => ({ ...row, text: oneLine(row.text), args: row.args.map(oneLine) })),
    notes: set.notes.map(oneLine),
  };
}

/* ------------------------------------------------------------------------
 * pr-check.
 * --------------------------------------------------------------------- */

const CHECK_NAME = "Lockstep API change";

function toOutput(rows: ReturnType<typeof renderAnnotations>): Annotation[] {
  return rows.map((row) => ({ level: row.level, file: row.path, line: row.line, title: row.title, message: row.message, rule: row.rule, key: row.key }));
}

function noBaseComment(specPath: string, why: string): string {
  return [commentMarker(specPath), "## Lockstep: API change impact", "", "**Not checked: No base spec to compare.**", "", `\`${specPath}\`: ${why}`, "", "<sub>Lockstep pr-check. This comment is updated in place on every push.</sub>", ""].join("\n");
}

export async function runPrCheck(argv: readonly string[], io: CommandIo, runtime: RuntimeContext, deps: GithubDeps): Promise<number> {
  const fence = deps.fence;
  try {
    const args = parseArgs(argv, rowFlags("pr-check"));
    // Flags of the pr-check before the ChangeSet whose scans are gone (design-pr8 4.9): refused with what replaced them.
    refuseWhen(args.values.has("--scenarios"), "pr-check --scenarios is not supported: the report no longer names scenario flows, and --observe finds path ids by walking the spec's list reads. Remove --scenarios.");
    refuseWhen(args.values.has("--docs"), "pr-check --docs is not supported: the scan of docs examples left pr-check. Remove --docs and run lockstep docs-check <docs-dir> --spec <spec> to check the examples.");
    refuseWhen(args.values.has("--fleet"), "pr-check --fleet is not supported: the SDK fleet is read by sync. Remove --fleet and run lockstep sync --fleet <file> for the per-repository changes.");
    refuseSharedGithubFlags(args, "pr-check");
    const withoutApprove = ["--reason", "--ticket", "--expires"].filter((name) => hasFlag(args, name));
    refuseWhen(withoutApprove.length > 0 && !args.values.has("--approve"), `pr-check ${withoutApprove.join(", ")} ${withoutApprove.length === 1 ? "goes" : "go"} with --approve <fingerprint>: without it no approval is stored. Add --approve, or remove ${withoutApprove.length === 1 ? "it" : "them"}.`);
    const failOn = failOnOf(args);
    const observing = args.booleans.has("--observe");
    if (failOn === "observed" && !observing) throw new UsageError("--fail-on observed needs --observe");
    const approving = valueOf(args, "--approve");
    const reason = valueOf(args, "--reason");
    if (approving && !reason?.trim()) throw new UsageError("--approve needs --reason: say why this breaking change is accepted");
    const expires = valueOf(args, "--expires");
    if (expires !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(expires)) throw new UsageError("--expires takes a date, YYYY-MM-DD");
    const located = locateSpecs(args, deps, false);
    const { context, specPath } = located;
    const client = githubClient(runtime, context, deps, { write: args.booleans.has("--write"), verbose: args.booleans.has("--verbose"), io });
    const repoFlag = valueOf(args, "--repo");
    let repo: RepoRef | undefined;
    try {
      repo = repoFlag ? parseRepo(repoFlag) : context.repo;
    } catch (error) {
      throw new UsageError(error instanceof Error ? error.message : String(error));
    }
    const prRaw = valueOf(args, "--pr");
    const pullNumber = prRaw ? Number(prRaw) : context.pullNumber;
    if (prRaw && (!Number.isInteger(pullNumber) || (pullNumber ?? 0) <= 0)) throw new UsageError("--pr must be a pull request number");

    // Labels now, not at event time: a label added after the pull request opened is honored.
    const fromApi = repo && pullNumber ? await pullLabels(client, repo, pullNumber) : undefined;
    const labels = fromApi ?? context.labels;
    const outDir = valueOf(args, "--out");
    const sarifPath = valueOf(args, "--sarif");
    const written: string[] = [];
    const github: string[] = [];
    const summaryLines: string[] = [];

    let set: ChangeSet | undefined;
    let observe: ObserveResult[] | undefined;
    let comment: string;
    let conclusion: CheckConclusion;
    let title: string;
    let annotations: Annotation[] = [];
    let sarif: string | undefined;
    let terminal: string;
    if (located.base) {
      const baselinePath = resolve(deps.cwd, "lockstep-baseline.json");
      const build = async (): Promise<ChangeSet> => {
        const input: ChangeInput = {
          ...changeInputOf({ ...located, base: located.base! }, deps, {
            ...(deps.project?.generateOut ? { kitDir: deps.project.generateOut } : {}),
            approval: { label: labels.includes(BREAKING_OK_LABEL), flag: args.booleans.has("--allow-breaking") },
            files: true,
            ...(targetsOf(args) ? { targets: targetsOf(args)! } : {}),
            ...(failOn ? { failOn } : {}),
            proposed: true,
          }),
          baseline: loadBaseline(baselinePath),
        };
        const built = oneLineSet(await buildChangeSet(input, runtime, engineOptions(args)));
        if (observing) observe = await (observeModule ??= await import("../change/observe.js")).observeChangeSet(built, { base: loadedSpec(input.base), head: loadedSpec(input.head) }, {}, runtime);
        return built;
      };
      set = await build();
      if (approving) {
        approve(baselinePath, set, approving, { reason: reason!, ...(valueOf(args, "--ticket") ? { ticket: valueOf(args, "--ticket")! } : {}), ...(expires ? { expires } : {}) }, runtime.now().toISOString().slice(0, 10));
        github.push(`approved ${approving} in ${baselinePath}`);
        set = await build();
      }
      const failedProbes = observe?.filter((row) => row.outcome === "failed").length ?? 0;
      if (failOn === "observed" && failedProbes > 0 && set.verdict.conclusion !== "failure") {
        set = { ...set, verdict: { ...set.verdict, conclusion: "failure", title: `${set.verdict.title}; ${failedProbes} probe${failedProbes === 1 ? "" : "s"} failed` } };
      }
      const rendering = { set, specPath, ...(observe ? { observe } : {}), detail: true };
      comment = renderComment(rendering);
      annotations = toOutput(renderAnnotations(rendering));
      sarif = renderSarif(rendering);
      conclusion = set.verdict.conclusion;
      title = set.verdict.title;
      terminal = renderTerminal(rendering);
    } else {
      // The spec file is new on this branch, or no base was named: not "no change", not checked.
      const why = located.noBase ?? "There is no base spec to compare with.";
      comment = noBaseComment(specPath, why);
      conclusion = "neutral";
      title = "No base spec to compare";
      terminal = `PR CHECK NEUTRAL: No base spec to compare\n${specPath}: ${why}\n`;
      // A code scanning upload step reads the file whatever the verdict: an empty run, not a missing file.
      sarif = `${JSON.stringify(toSarif([]), null, 2)}\n`;
    }

    if (outDir) {
      const dir = resolve(deps.cwd, outDir);
      written.push(writeOut(dir, "comment.md", comment));
      if (set) written.push(writeOut(dir, "pr-check.json", changeSetJson(set)));
      if (sarif) written.push(writeOut(dir, "lockstep.sarif", sarif));
    }
    if (sarifPath && sarif) {
      const path = resolve(deps.cwd, sarifPath);
      written.push(writeOut(dirname(path), basename(path), sarif));
    }
    if (repo && pullNumber) {
      github.push(describeUpsert(await upsertComment(client, repo, pullNumber, commentMarker(specPath), comment), "comment", `${repoName(repo)}#${pullNumber}`));
    } else {
      github.push("comment: not posted. No pull request is known here. Pass --repo owner/name and --pr N, or run on a pull_request event.");
    }
    if (repo && context.sha) {
      github.push(describeUpsert(await upsertCheckRun(client, repo, {
        name: CHECK_NAME,
        headSha: context.sha,
        conclusion,
        title,
        summary: comment,
        annotations,
        ...(context.runUrl ? { detailsUrl: context.runUrl } : {}),
      }), "check run", `${repoName(repo)}@${context.sha.slice(0, 7)}`));
    }
    const summarized = appendJobSummary(context.summaryPath, comment);
    if (summarized) summaryLines.push("job summary: written");

    if (args.booleans.has("--json")) {
      const planned = client.planned.map((row) => ({ method: row.method, path: row.path, summary: row.summary }));
      const extra = { comment, github, planned, ...(observe && set ? { observe: observeModule!.observeSummary(set, observe, "stand-in"), observed: observe } : {}), ...(set ? {} : { noBase: located.noBase ?? "no base" }) };
      await io.out(set ? changeSetJson({ ...set, ...extra }) : `${JSON.stringify({ verdict: { conclusion, title, noChange: false, reducedCoverage: false }, specPath, findings: [], ...extra }, null, 2)}\n`);
    } else {
      await io.out([
        terminal,
        `----- comment -----\n${comment}----- end comment -----\n`,
        ...github.map((line) => `${line}\n`),
        ...summaryLines.map((line) => `${line}\n`),
        ...written.map((path) => `wrote ${path}\n`),
        ...dryRunFooter(client).map((line) => `${line}\n`),
      ].join(""));
    }
    if (context.inActions && annotations.length) {
      // Lockstep's own annotations are the only workflow commands this run lets through.
      fence?.resume();
      await io.out(`${annotationCommands(annotations).join("\n")}\n`);
    }
    const code = conclusion === "failure" ? EXIT.finding : EXIT.ok;
    return set ? reducedOr(set, code) : code;
  } catch (error) {
    if (error instanceof GitHubApiError) {
      io.err(`pr-check: GitHub did not complete a request: ${error.message}\n`);
      return EXIT.cannotJudge;
    }
    return engineErrorExit(error, io, "pr-check");
  }
}

/** Runs a GitHub command inside the stop-commands fence when in Actions, so no spec text runs as a workflow command. */
export async function fenced(deps: GithubDeps, io: CommandIo, body: (deps: GithubDeps, io: CommandIo) => Promise<number>): Promise<number> {
  if (deps.env.GITHUB_ACTIONS !== "true") return body(deps, io);
  // Writes to one stream keep their order, so the fence lines need not be awaited one by one.
  const fence = new CommandFence((text) => void io.out(text));
  fence.stop();
  try {
    return await body({ ...deps, fence }, io);
  } finally {
    fence.resume();
    await io.out("");
  }
}

export async function run(ctx: CommandContext): Promise<number> {
  const { cliOptions } = await import("./diff.js");
  const options = await cliOptions(ctx.argv);
  const io = ioOf(ctx);
  return fenced(cliDeps(ctx.runtime, options.cwd, options.project, options.remote), io, (deps, fencedIo) => runPrCheck(ctx.argv, fencedIo, ctx.runtime, deps));
}
