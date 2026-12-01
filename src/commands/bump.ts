// `lockstep bump <spec> --base <ref> | --base-spec <file> [--kit <dir>] [--write]` (design-pr8 2.13): the
// required level per package and the one kit version that satisfies the highest, from the ChangeSet.
// `--write` calls applyRelease and nothing else: it records the release in .lockstep/release.json, and
// `lockstep generate` renders CHANGELOG.md and MIGRATION.md from it. A breaking release carries migration
// text from the legacy spec comparison (src/kit/migration-guide.ts). A rerun on the same spec pair writes
// nothing ("Already bumped").
//
// Exit codes: 0 decided (or written); 2 cannot judge; 3 decided on the reduced native fallback.
import { resolve } from "node:path";
import { buildChangeSet, changeSetJson, loadedSpec } from "../change/changeset.js";
import { renderNotes } from "../change/render/changelog.js";
import { renderTerminal } from "../change/render/terminal.js";
import { EXIT } from "../exit-policy.js";
import { applyRelease } from "../kit/release-write.js";
import { RELEASE_FILE } from "../kit/release.js";
import type { RuntimeContext } from "../runtime/context.js";
import { cliOptions, engineErrorExit, engineOptions, ioOf, parseArgs, reducedOr, refuseWhen, rowFlags, targetsOf, UsageError, valueOf, type CommandIo } from "./diff.js";
import { changeInputOf, cliDeps, fenced, locateSpecs, oneLineSet, refuseSharedGithubFlags, type GithubDeps } from "./pr-check.js";
import type { CommandContext } from "./registry.js";

export async function runBump(argv: readonly string[], io: CommandIo, runtime: RuntimeContext, deps: GithubDeps): Promise<number> {
  try {
    const args = parseArgs(argv, rowFlags("bump"));
    refuseWhen(args.values.has("--scenarios"), "bump --scenarios is not supported: the version is decided from the two specs alone, and no scenario file is read. Remove --scenarios.");
    refuseWhen(args.booleans.has("--verbose"), "bump --verbose is not supported: bump sends no GitHub request, so there is nothing to log. Remove --verbose.");
    refuseSharedGithubFlags(args, "bump");
    const located = locateSpecs(args, deps, true);
    const base = located.base;
    if (!base) throw new UsageError(`${located.noBase ?? `${located.specPath} has no base`} There is no earlier version to bump from.`);
    const kitFlag = valueOf(args, "--kit");
    const kitDir = kitFlag ? resolve(deps.cwd, kitFlag) : deps.project?.generateOut;
    const write = args.booleans.has("--write");
    if (write && !kitDir) throw new UsageError("bump --write needs the kit folder: pass --kit <dir>, or set generate.out in lockstep.yaml.");
    const targets = targetsOf(args);
    const input = changeInputOf({ ...located, base }, deps, { ...(kitDir ? { kitDir } : {}), files: true, ...(targets ? { targets } : {}), proposed: false });
    const set = oneLineSet(await buildChangeSet(input, runtime, engineOptions(args)));
    const json = args.booleans.has("--json");
    const lines: string[] = [];
    if (write) {
      // A breaking release keeps main's spec-diff migration guide until witness programs replace it (design-pr8 3.11).
      const migration = set.kit.required === "major" ? (await import("../kit/migration-guide.js")).releaseMigration({ inputs: input.base, ...loadedSpec(input.base) }, { inputs: input.head, ...loadedSpec(input.head) }) : undefined;
      const release = applyRelease(kitDir!, set, { changelog: renderNotes(set), ...(migration ? { migration } : {}) }, runtime.now().toISOString().slice(0, 10));
      lines.push(release.note, release.changed || set.kit.level !== "none" ? "Next: run lockstep generate. It renders CHANGELOG.md and MIGRATION.md from the release." : "");
    } else if (!json) {
      lines.push(`Dry run: nothing written. Pass --write to record the release in ${RELEASE_FILE}, then run lockstep generate.`);
    }
    if (json) await io.out(changeSetJson({ ...set, ...(write ? { written: lines.filter(Boolean) } : {}) }));
    else await io.out(`${renderTerminal({ set, specPath: located.specPath, detail: true })}\n${lines.filter(Boolean).join("\n")}\n`);
    return reducedOr(set, EXIT.ok);
  } catch (error) {
    return engineErrorExit(error, io, "bump");
  }
}

export async function run(ctx: CommandContext): Promise<number> {
  const options = await cliOptions(ctx.argv);
  return fenced(cliDeps(ctx.runtime, options.cwd, options.project, options.remote), ioOf(ctx), (deps, io) => runBump(ctx.argv, io, ctx.runtime, deps));
}
