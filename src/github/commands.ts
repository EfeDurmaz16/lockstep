import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseDocument } from "../source/yaml.js";
import { loadScenarios } from "../audit.js";
import { diffIr, observeDiff, type ImpactReport } from "../impact.js";
import type { ApiIR } from "../ir.js";
import type { ProjectConfig } from "../project.js";
import type { Scenario } from "../scenario.js";
import { bumpLabel, carriedChangelogText, changelogEntry, latestBumpOrigin, mergeChangelog } from "./bump.js";
import { GitHubClient, parseRepo, repoName, type RepoRef } from "./client.js";
import { readActionsContext, type ActionsContext } from "./context.js";
import { loadFleet, type FleetConfig, type GeneratedTarget, type HandwrittenTarget } from "./fleet.js";
import { fileAtCommit, isMissing, repoRelative, specAtBase } from "./git.js";
import { formatHandwritten, issueMarker, issueTitle, renderIssueBody, scanHandwritten, type HandwrittenReport } from "./handwritten.js";
import { parseSpec, sha256Hex, SURFACE_LABEL } from "./kit.js";
import { annotationCommands, appendJobSummary, toSarif } from "./output.js";
import {
  BREAKING_OK_LABEL,
  changeAnnotations,
  changeLines,
  commentMarker,
  decideVerdict,
  fitComment,
  noBaseVerdict,
  formatPrCheck,
  type FailPolicy,
  type PrCheckResult,
} from "./pr-check.js";
import { readSources, SOURCE_EXTENSIONS, type ScannedFile } from "./scan.js";
import { computeSdkImpact, releaseVersion, type SdkImpact } from "./sdk-impact.js";
import { specLocator, type SpecLocator } from "./spec-lines.js";
import { applySync, formatSyncPlan, planSync, type SyncContext, type SyncPlan } from "./sync.js";
import { findIssue, fitBody, upsertCheckRun, upsertComment, upsertIssue, type UpsertResult } from "./upsert.js";
import { readState, tickedKeys } from "./handwritten-state.js";
import { labelOf } from "./explain.js";
import { CommandFence, oneLine, oneLineReport } from "./sanitize.js";

/**
 * The three commands behind the GitHub integration: pr-check, bump, sync.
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

export const GITHUB_COMMANDS = ["pr-check", "bump", "sync"] as const;

export const GITHUB_VALUE_FLAGS = ["--base", "--base-spec", "--fleet", "--docs", "--repo", "--pr", "--sarif", "--fail-on", "--kit", "--spec-url"] as const;
export const GITHUB_BOOLEAN_FLAGS = ["--write", "--allow-breaking", "--force-branch", "--verbose"] as const;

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

function readDocs(folders: string[]): ScannedFile[] {
  const pages: ScannedFile[] = [];
  for (const folder of folders) {
    if (!existsSync(folder)) continue;
    for (const page of readSources(folder, SOURCE_EXTENSIONS.docs ?? []).files) {
      pages.push({ file: repoRelative(join(folder, page.file), folder), text: page.text });
    }
  }
  return pages;
}

function scenariosOf(argv: string[], deps: CommandDeps): Scenario[] {
  const path = flag(argv, "--scenarios") ?? deps.project?.evolve?.scenarios ?? deps.project?.scenarios;
  return path && existsSync(resolve(deps.cwd, path)) ? loadScenarios(resolve(deps.cwd, path)).scenarios : [];
}

function emptyReport(after: ApiIR): ImpactReport {
  const side = { name: after.name, version: after.version, operations: after.source.operationCount };
  return { mode: "predicted", from: side, to: side, breaking: 0, warning: 0, safe: 0, observedFailures: 0, observedGone: 0, specAhead: 0, changes: [] };
}

function describe(result: UpsertResult, what: string, where: string): string {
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

function writeOut(dir: string, name: string, text: string): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, text);
  return path;
}

function dryRunFooter(client: GitHubClient): string[] {
  const sent = Object.entries(client.sent).filter(([method]) => method !== "GET").reduce((total, [, count]) => total + count, 0);
  if (client.write) return [`Sent ${sent} write ${sent === 1 ? "request" : "requests"} to GitHub.`];
  const lines = [`Dry run: ${client.planned.length} write ${client.planned.length === 1 ? "request" : "requests"} planned, 0 sent. Pass --write to send.`];
  for (const planned of client.planned) lines.push(`  ${planned.method} ${planned.path}  # ${planned.summary}`);
  return lines;
}

// ---------------------------------------------------------------- pr-check

async function prCheck(argv: string[], deps: CommandDeps): Promise<number> {
  const out = deps.stdout ?? ((text: string) => process.stdout.write(text));
  const loaded = loadSpecs(argv, deps, false);
  const { context, after, specPath } = loaded;
  const policyRaw = flag(argv, "--fail-on") ?? "breaking";
  if (policyRaw !== "breaking" && policyRaw !== "observed" && policyRaw !== "never") throw new UsageError("--fail-on must be breaking, observed or never");
  const policy: FailPolicy = policyRaw;
  if (policy === "observed" && !argv.includes("--observe")) throw new UsageError("--fail-on observed needs --observe");
  const fleet = loadFleet(deps.cwd, flag(argv, "--fleet"));
  const scenarios = scenariosOf(argv, deps);
  const waiveOmissions = deps.project?.overlay?.waiveOmissions;

  let report: ImpactReport;
  let impact: SdkImpact;
  const handwritten: HandwrittenReport[] = [];
  let locator: SpecLocator | undefined;
  try {
    locator = specLocator(loaded.specText);
  } catch {
    locator = undefined;
  }
  if (loaded.base) {
    // Every name in the report is spec text, shown in stdout and on GitHub: one line each.
    report = oneLineReport(argv.includes("--observe")
      ? await observeDiff(loaded.base.ir, after, scenarios, { waiveOmissions })
      : diffIr(loaded.base.ir, after, scenarios, { waiveOmissions }));
    const docsFolders = [...(flag(argv, "--docs") ? [resolve(deps.cwd, flag(argv, "--docs") ?? "")] : []), ...(fleet?.docs ?? [])];
    impact = computeSdkImpact({ before: loaded.base.ir, after, report, project: deps.project, docs: readDocs(docsFolders) });
    for (const target of fleet?.targets ?? []) {
      if (target.kind === "handwritten") handwritten.push(scanHandwritten({ target, after, before: loaded.base.ir, report, project: deps.project }));
    }
  } else {
    // The spec file is new on this branch: there is nothing to compare with.
    report = oneLineReport(emptyReport(after));
    impact = { surfaces: [], docs: [], kit: { level: "none", from: "0.1.0", to: "0.1.0", because: [] } };
  }

  const acknowledged = argv.includes("--allow-breaking") || context.labels.includes(BREAKING_OK_LABEL);
  // No earlier spec is not "no change": the check says it could not compare.
  const verdict = loaded.base ? decideVerdict({ report, policy, acknowledged }) : noBaseVerdict(acknowledged);
  const result: PrCheckResult = {
    specPath,
    ...(loaded.base ? { baseLabel: loaded.base.label } : { noBase: loaded.noBase ?? "There is no base spec to compare with." }),
    report,
    impact,
    verdict,
    handwritten,
    annotations: changeAnnotations(report, specPath, locator, verdict),
    lines: changeLines(report, locator),
    ...(context.sha ? { sha: context.sha } : {}),
  };
  const comment = fitComment(result);
  const sarif = `${JSON.stringify(toSarif(result.annotations), null, 2)}\n`;

  const outDir = flag(argv, "--out");
  const written: string[] = [];
  if (outDir) {
    const dir = resolve(deps.cwd, outDir);
    written.push(writeOut(dir, "comment.md", comment));
    written.push(writeOut(dir, "pr-check.json", `${JSON.stringify(result, null, 2)}\n`));
    written.push(writeOut(dir, "lockstep.sarif", sarif));
  }
  const sarifPath = flag(argv, "--sarif");
  if (sarifPath) {
    const path = resolve(deps.cwd, sarifPath);
    written.push(writeOut(dirname(path), basename(path), sarif));
  }

  const client = clientFor(argv, deps, context);
  const repo: RepoRef | undefined = flag(argv, "--repo") ? parseRepo(flag(argv, "--repo") ?? "") : context.repo;
  const prRaw = flag(argv, "--pr");
  const pullNumber = prRaw ? Number(prRaw) : context.pullNumber;
  if (prRaw && (!Number.isInteger(pullNumber) || (pullNumber ?? 0) <= 0)) throw new UsageError("--pr must be a pull request number");
  const github: string[] = [];
  if (repo && pullNumber) {
    github.push(describe(await upsertComment(client, repo, pullNumber, commentMarker(specPath), comment), "comment", `${repoName(repo)}#${pullNumber}`));
  } else {
    github.push("comment: not posted. No pull request is known here. Pass --repo owner/name and --pr N, or run on a pull_request event.");
  }
  if (repo && context.sha) {
    github.push(describe(await upsertCheckRun(client, repo, {
      name: "Lockstep API change",
      headSha: context.sha,
      conclusion: verdict.conclusion,
      title: verdict.title,
      summary: comment,
      annotations: result.annotations,
      ...(context.runUrl ? { detailsUrl: context.runUrl } : {}),
    }), "check run", `${repoName(repo)}@${context.sha.slice(0, 7)}`));
  }
  const summarized = appendJobSummary(context.summaryPath, comment);

  if (argv.includes("--json")) {
    out(`${JSON.stringify({ ...result, comment, github, planned: client.planned.map((planned) => ({ method: planned.method, path: planned.path, summary: planned.summary })) }, null, 2)}\n`);
  } else {
    out(formatPrCheck(result));
    out(`\n----- comment -----\n${comment}----- end comment -----\n\n`);
    for (const line of github) out(`${line}\n`);
    if (summarized) out("job summary: written\n");
    for (const path of written) out(`wrote ${path}\n`);
    for (const line of dryRunFooter(client)) out(`${line}\n`);
  }
  if (context.inActions) {
    // Lockstep's own annotations are the only workflow commands this run lets through.
    deps.fence?.resume();
    for (const line of annotationCommands(result.annotations)) out(`${line}\n`);
  }
  return verdict.conclusion === "failure" ? 1 : 0;
}

// -------------------------------------------------------------------- bump

function publishVersionOf(yamlText: string | undefined): string | undefined {
  if (!yamlText) return undefined;
  try {
    const value = parseDocument(yamlText).getIn(["publish", "version"]);
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The version this change is bumped from: the one on the base side, not the
 * one in the working tree. After `bump --write` and `generate`, the working
 * tree already holds the bumped version, and reading it there is how a rerun
 * used to bump a second time.
 *
 *   1. --base <git ref>: the kit's release manifest, else publish.version, as
 *      they were at the merge base.
 *   2. The newest changelog section, when an earlier bump of this same base
 *      spec wrote it: it records the version it was measured from.
 *   3. The working tree, for a first bump with nothing else to go on.
 */
function bumpFrom(loaded: Loaded, deps: CommandDeps, kitDir: string | undefined, baseDigest: string, changelog: string | undefined): { version?: string; source: string } {
  const commit = loaded.base?.commit;
  if (commit) {
    const manifest = kitDir ? releaseVersion({ "release-manifest.json": fileAtCommit(join(kitDir, "release-manifest.json"), commit) ?? "" }) : undefined;
    if (manifest) return { version: manifest, source: `the kit's release manifest at ${commit.slice(0, 7)}` };
    const published = deps.project?.path ? publishVersionOf(fileAtCommit(deps.project.path, commit)) : undefined;
    if (published) return { version: published, source: `publish.version at ${commit.slice(0, 7)}` };
  }
  const origin = latestBumpOrigin(changelog);
  if (origin && origin.base === baseDigest) return { version: origin.from, source: `the changelog: [${origin.version}] was bumped from ${origin.from} against this base` };
  const manifestPath = kitDir ? join(kitDir, "release-manifest.json") : undefined;
  const onDisk = manifestPath && existsSync(manifestPath) ? releaseVersion({ "release-manifest.json": readFileSync(manifestPath, "utf8") }) : undefined;
  if (onDisk) return { version: onDisk, source: "the kit's release manifest" };
  const published = deps.project?.publish?.version;
  return published ? { version: published, source: "publish.version" } : { source: "the default" };
}

async function bump(argv: string[], deps: CommandDeps): Promise<number> {
  const out = deps.stdout ?? ((text: string) => process.stdout.write(text));
  const loaded = loadSpecs(argv, deps, true);
  if (!loaded.base) throw new UsageError(`${loaded.noBase ?? `${loaded.specPath} has no base`} There is no earlier version to bump from.`);
  const kitDir = flag(argv, "--kit") ? resolve(deps.cwd, flag(argv, "--kit") ?? "") : deps.project?.generateOut;
  const changelogPath = kitDir ? join(kitDir, "CHANGELOG.md") : undefined;
  const existingChangelog = changelogPath && existsSync(changelogPath) ? readFileSync(changelogPath, "utf8") : undefined;
  const baseDigest = sha256Hex(loaded.base.text).slice(0, 16);
  const from = bumpFrom(loaded, deps, kitDir, baseDigest, carriedChangelogText(existingChangelog));
  const report = oneLineReport(diffIr(loaded.base.ir, loaded.after, [], { waiveOmissions: deps.project?.overlay?.waiveOmissions }));
  const impact = computeSdkImpact({ before: loaded.base.ir, after: loaded.after, report, project: deps.project, ...(from.version ? { currentVersion: from.version } : {}) });
  const kit = impact.kit;
  const entry = changelogEntry(kit.to, report.changes, kit.note, { from: kit.from, base: baseDigest });

  if (argv.includes("--json")) {
    out(`${JSON.stringify({ kit, from: from.source, sdks: impact.surfaces.filter((surface) => surface.bump).map((surface) => ({ surface: surface.surface, ...surface.bump })), changelog: entry }, null, 2)}\n`);
  } else {
    out(`BUMP ${kit.from} -> ${kit.to} (${bumpLabel(kit)})\n`);
    out(`${loaded.specPath} against ${loaded.base.label}: ${report.breaking} breaking, ${report.warning} warning, ${report.safe} safe\n`);
    out(`From version ${kit.from}, read from ${from.source}.\n\n`);
    for (const surface of impact.surfaces) {
      if (!surface.bump) continue;
      const b = surface.bump;
      out(`  ${SURFACE_LABEL[surface.surface].padEnd(15)} ${b.level.padEnd(5)} ${b.from} -> ${b.to}${b.because.length ? `  because ${b.because.join(", ")}` : ""}${b.note ? `  (${b.note})` : ""}\n`);
    }
    out(`\nThe kit releases all SDKs under one version, so it takes the highest: ${bumpLabel(kit)}.\n`);
    if (kit.level !== "none") out(`\n----- changelog entry -----\n${entry}----- end changelog entry -----\n`);
  }
  if (!argv.includes("--write")) {
    if (!argv.includes("--json")) out("\nDry run: nothing written. Pass --write to set publish.version and update CHANGELOG.md.\n");
    return 0;
  }
  if (kit.level === "none") {
    out("\nNothing to write: no release is needed.\n");
    return 0;
  }
  const projectPath = deps.project?.path;
  if (!projectPath || !/\.ya?ml$/.test(projectPath)) throw new UsageError("bump --write needs a lockstep.yaml to hold publish.version. Run lockstep init first.");
  const projectText = readFileSync(projectPath, "utf8");
  const doc = parseDocument(projectText);
  doc.setIn(["publish", "version"], kit.to);
  const nextProject = doc.toString();
  const nextChangelog = kitDir && existsSync(kitDir) ? mergeChangelog(existingChangelog, kit.to, entry, kit.from) : undefined;
  const projectSame = publishVersionOf(projectText) === kit.to;
  const changelogSame = nextChangelog === undefined || nextChangelog === existingChangelog;
  if (projectSame && changelogSame) {
    out(`\nAlready bumped: publish.version is ${kit.to} and CHANGELOG.md has this entry. Nothing written.\n`);
    return 0;
  }
  if (!projectSame) {
    writeFileSync(projectPath, nextProject);
    out(`\nwrote publish.version: ${kit.to} to ${projectPath}\n`);
  }
  if (nextChangelog !== undefined && changelogPath && !changelogSame) {
    writeFileSync(changelogPath, nextChangelog);
    out(`wrote ${changelogPath}\n`);
  }
  out("Next: run lockstep generate. It rebuilds the kit at the new version and keeps this changelog.\n");
  return 0;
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
    `  ${describe(result, "issue", repoName(target.repo))}`,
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
    if (command === "pr-check") return await prCheck(argv, run);
    if (command === "bump") return await bump(argv, run);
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
