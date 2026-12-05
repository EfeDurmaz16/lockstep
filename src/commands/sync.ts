// `lockstep sync <spec> [--base <ref> | --base-spec <file>] [--fleet <train.yml>] [--write]` (design-pr8 2.10,
// 2.13): the release train. One ChangeSet for the spec change, then per target of .lockstep/train.yml (or a
// legacy .lockstep/fleet.yml, read with a notice): one rolling pull request on lockstep/<id> for a generated
// target, one issue for a hand-written one, each updated in place. A rerun with the same spec sends no write.
// Every run is a dry run unless --write is passed; a dry run still reads GitHub when a token is set.
//
// Exit codes: 0 every target planned (and sent with --write); 1 a target is blocked or failed; 2 cannot judge (a
// bad argument, no train file, the engine refused or crashed).
import { resolve } from "node:path";
import { buildChangeSet, loadedSpec, type EngineOptions } from "../change/changeset.js";
import { policyOf } from "../change/policy.js";
import { EXIT } from "../exit-policy.js";
import { appendJobSummary } from "../github/output.js";
import { oneLine } from "../github/sanitize.js";
import type { RuntimeContext } from "../runtime/context.js";
import { loadTrain, type TrainManifest } from "../train/manifest.js";
import { runTrain, type TargetPlan, type TrainContext } from "../train/plan.js";
import { cliOptions, engineErrorExit, engineOptions, ioOf, parseArgs, rowFlags, UsageError, valueOf, type CommandIo } from "./diff.js";
import { changeInputOf, cliDeps, dryRunFooter, fenced, githubClient, locateSpecs, oneLineSet, writeOut, type GithubDeps } from "./pr-check.js";
import type { CommandContext } from "./registry.js";

function verb(plan: TargetPlan, write: boolean): string {
  const action = plan.action;
  switch (action.kind) {
    case "open-pr": return write ? "opened pull request" : "would open a pull request";
    case "update-pr": return write ? "updated pull request" : "would update pull request";
    case "open-issue": return write ? "opened issue" : "would open an issue";
    case "update-issue": return write ? "updated issue" : "would update the issue";
    case "none": return action.why === "up-to-date" ? "up to date" : "nothing to do for this target";
    case "blocked": return `BLOCKED (${action.why})`;
  }
}

/** Terminal lines for one target's plan. */
export function formatPlan(plan: TargetPlan, write: boolean): string[] {
  const { target } = plan;
  const where = plan.pull ? ` #${plan.pull.number}${plan.pull.url ? ` ${plan.pull.url}` : ""}` : plan.issue?.number !== undefined ? ` #${plan.issue.number}` : "";
  const lines = [`${target.id} (${target.repo}, ${target.ownership}): ${verb(plan, write)}${where}`];
  if (plan.action.kind === "blocked") lines.push(`  ${plan.action.detail}`);
  if (plan.version) lines.push(`  version:  ${plan.version.from} -> ${plan.version.to} (${plan.level ?? "none"}, ${target.versionPolicy})`);
  if (plan.branch && plan.base && plan.action.kind !== "blocked") lines.push(`  branch:   ${plan.branch} -> ${plan.base}`);
  if (plan.title && plan.action.kind !== "blocked") lines.push(`  title:    ${plan.title}`);
  if (plan.changes.length) {
    lines.push(`  files:    ${plan.changes.length} (${plan.changes.filter((change) => change.remove).length} removed)`);
    for (const change of plan.changes.slice(0, 40)) lines.push(`    ${change.remove ? "-" : "~"} ${change.path}`);
    if (plan.changes.length > 40) lines.push(`    and ${plan.changes.length - 40} more`);
  }
  const kept = plan.merges.filter((row) => row.result === "kept-custom" || row.result === "merged");
  if (kept.length) lines.push(`  kept:     ${kept.map((row) => row.path).join(", ")}`);
  for (const row of plan.merges) if (row.result === "conflict" || row.result === "path-taken") lines.push(`  conflict: ${row.path}${row.note ? ` (${row.note})` : ""}`);
  if (plan.overwritten.length) lines.push(`  overwrites hand edits: ${plan.overwritten.join(", ")}`);
  for (const note of plan.notes) lines.push(`  ${note}`);
  if (plan.writes) lines.push(`  ${plan.writes} write request${plan.writes === 1 ? "" : "s"} ${write ? "sent" : "planned"}`);
  return lines;
}

function onlyTargets(manifest: TrainManifest, only: string | undefined): TrainManifest {
  if (!only) return manifest;
  const ids = only.split(",").map((id) => id.trim()).filter(Boolean);
  const known = manifest.targets.map((target) => target.id);
  const unknown = ids.filter((id) => !known.includes(id));
  if (unknown.length) throw new UsageError(`--only names a target that is not in the train file: ${unknown.join(", ")}. Known: ${known.join(", ")}.`);
  return { ...manifest, targets: manifest.targets.filter((target) => ids.includes(target.id)) };
}

/** `engine`: a test seam over the wire engine options (the sync row has no --engine flag). */
export async function runSync(argv: readonly string[], io: CommandIo, runtime: RuntimeContext, deps: GithubDeps, seams: { engine?: EngineOptions } = {}): Promise<number> {
  try {
    const args = parseArgs(argv, rowFlags("sync"));
    let manifest: TrainManifest | undefined;
    try {
      manifest = loadTrain(deps.cwd, valueOf(args, "--fleet"));
    } catch (error) {
      throw new UsageError(error instanceof Error ? error.message : String(error));
    }
    if (!manifest) throw new UsageError("sync needs a train file listing the target repositories: .lockstep/train.yml (or a legacy .lockstep/fleet.yml), or --fleet <file>. See docs/train.md.");
    if (manifest.legacy) io.err(`${manifest.legacy.notice}\n`);
    manifest = onlyTargets(manifest, valueOf(args, "--only"));
    const located = locateSpecs(args, deps, false);
    // No base: the head is compared with itself, so the ChangeSet holds no change and targets still regenerate.
    const base = located.base ?? { input: located.specFile, text: located.specText, label: "no base" };
    if (!located.base) io.err(`${located.noBase ?? "No base."} sync compares the spec with itself: every level is none, and files still regenerate.\n`);
    const input = changeInputOf({ ...located, base }, deps, { files: false, proposed: false });
    const set = oneLineSet(await buildChangeSet(input, runtime, seams.engine ?? engineOptions(args)));
    const write = args.booleans.has("--write");
    const client = githubClient(runtime, located.context, deps, { write, verbose: args.booleans.has("--verbose"), io });
    const repo = located.context.repo;
    const specUrl = valueOf(args, "--spec-url") ?? (repo && located.context.sha ? `${located.context.serverUrl}/${repo.owner}/${repo.repo}/commit/${located.context.sha}` : undefined);
    const context: TrainContext = {
      runtime,
      client,
      set,
      policy: policyOf(deps.project),
      spec: { input: located.specFile, text: located.specText },
      ...(deps.project ? { project: deps.project } : {}),
      cwd: deps.cwd,
      manifest,
      write,
      today: runtime.now().toISOString().slice(0, 10),
      ...(args.booleans.has("--force-branch") ? { forceBranch: true } : {}),
      ...(specUrl ? { specUrl } : {}),
      headGraph: loadedSpec(input.head).graph,
    };
    const plans = await runTrain(context);
    const dir = resolve(deps.cwd, valueOf(args, "--out") ?? ".lockstep/sync");
    const files: string[] = [];
    for (const plan of plans) {
      if (!plan.body) continue;
      files.push(writeOut(dir, `${plan.target.id}.${plan.target.ownership === "handwritten" ? "issue" : "pr"}.md`, `# ${plan.title}\n\n${plan.body}`));
    }
    const ok = (plan: TargetPlan): boolean => plan.action.kind !== "blocked";
    const json = {
      spec: located.specPath,
      write: client.write,
      train: manifest.path,
      ...(manifest.legacy ? { legacy: manifest.legacy.notice } : {}),
      kit: set.kit,
      targets: plans.map((plan) => ({
        id: plan.target.id,
        repo: plan.target.repo,
        ownership: plan.target.ownership,
        versionPolicy: plan.target.versionPolicy,
        action: plan.action,
        ok: ok(plan),
        ...(plan.level ? { level: plan.level } : {}),
        ...(plan.version ? { version: plan.version } : {}),
        ...(plan.decision ? { decision: { package: plan.decision.package.key, level: plan.decision.level, required: plan.decision.required, ...(plan.decision.unproven ? { unproven: plan.decision.unproven } : {}) } } : {}),
        ...(plan.branch ? { branch: plan.branch } : {}),
        ...(plan.base ? { base: plan.base } : {}),
        ...(plan.title ? { title: plan.title } : {}),
        ...(plan.digest ? { digest: plan.digest } : {}),
        ...(plan.pull ? { pull: plan.pull } : {}),
        ...(plan.issue ? { issue: plan.issue } : {}),
        files: plan.changes.map((change) => ({ path: change.path, status: change.remove ? "removed" : "written" })),
        conflicts: plan.merges.filter((row) => row.result === "conflict" || row.result === "path-taken").map((row) => row.path),
        overwritten: plan.overwritten,
        writes: plan.writes,
      })),
      planned: client.planned.map((planned) => ({ method: planned.method, path: planned.path, summary: planned.summary })),
    };
    const planPath = writeOut(dir, "plan.json", `${JSON.stringify(json, null, 2)}\n`);
    const lines = plans.flatMap((plan) => [...formatPlan(plan, client.write).map(oneLine), ""]);
    if (args.booleans.has("--json")) await io.out(`${JSON.stringify(json, null, 2)}\n`);
    else {
      await io.out([
        `SYNC ${client.write ? "" : "(dry run) "}${located.specPath}: kit ${set.kit.from} -> ${set.kit.to} (${set.kit.level}), ${plans.length} target${plans.length === 1 ? "" : "s"}`,
        ...(client.canRead ? [] : ["No token set (LOCKSTEP_GITHUB_TOKEN or GITHUB_TOKEN): GitHub was not read, so no generated target can be planned."]),
        "",
        ...lines,
        ...files.map((file) => `wrote ${file}`),
        `wrote ${planPath}`,
        ...dryRunFooter(client),
        "",
      ].join("\n"));
    }
    appendJobSummary(located.context.summaryPath, ["## Lockstep sync", "", "```", ...lines, "```"].join("\n"));
    return plans.every(ok) ? EXIT.ok : EXIT.finding;
  } catch (error) {
    return engineErrorExit(error, io, "sync");
  }
}

export async function run(ctx: CommandContext): Promise<number> {
  const options = await cliOptions(ctx.argv);
  return fenced(cliDeps(ctx.runtime, options.cwd, options.project), ioOf(ctx), (deps, io) => runSync(ctx.argv, io, ctx.runtime, deps));
}
