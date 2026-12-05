import { findTools, missingToolLines, publishNeeds } from "../doctor/toolchain.js";
import { comparePublished, formatPublish, formatPublishedCompare, PublishedUnavailable, runPublish } from "../publish.js";
import { arg, positionals } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { generateOutOf, projectOf, userFile, userOut } from "./shared.js";

/**
 * lockstep publish [kit] [--npm] [--pypi] [--live] [--verify-published]. Exit 0 proved (and uploaded with --live),
 * 1 a refusal, a failed proof or upload, or a registry that serves other bytes; 2 a tool is missing.
 */
export async function run({ argv, stdout, stderr, runtime }: CommandContext): Promise<number> {
  const project = projectOf(argv);
  const dir = positionals(argv)[0] ? userOut(positionals(argv)[0] ?? "") : generateOutOf(argv, project);
  const wantNpm = argv.includes("--npm");
  const wantPypi = argv.includes("--pypi");
  const npm = wantNpm || !wantPypi;
  const pypi = wantPypi || !wantNpm;
  // Every missing tool is named before anything is built, one line each, so a person installs all of them in one pass.
  const needs = publishNeeds({ npm, pypi });
  const missing = missingToolLines(await findTools(runtime, needs), needs);
  if (missing.length) {
    stderr.write(`publish refused: ${missing.length === 1 ? "a tool is" : `${missing.length} tools are`} missing\n${missing.map((line) => `  ${line}\n`).join("")}`);
    return 2;
  }
  const live = argv.includes("--live");
  const report = runPublish(dir, {
    npm,
    pypi,
    live,
    identity: project?.publish,
    previousManifestPath: arg("--previous-manifest", argv) ? userFile(arg("--previous-manifest", argv) ?? "") : undefined,
    initialRelease: argv.includes("--initial-release"),
  });
  stdout.write(formatPublish(report));
  if (!report.ok) return 1;
  if (!argv.includes("--verify-published")) return 0;
  if (!live) {
    stdout.write("--verify-published: nothing was uploaded in a dry run; run lockstep verify --published npm (or pypi) after the upload.\n");
    return 0;
  }
  // After an upload: read back what each registry serves and compare it with the kit, file by file.
  let drift = false;
  for (const registry of [...(npm ? ["npm" as const] : []), ...(pypi ? ["pypi" as const] : [])]) {
    try {
      const compare = await comparePublished(dir, registry, runtime);
      stdout.write(formatPublishedCompare(compare));
      if (compare.differs.length) drift = true;
    } catch (error) {
      if (!(error instanceof PublishedUnavailable)) throw error;
      stdout.write(`FAILED  ${registry}: ${error.message}\n`);
      drift = true;
    }
  }
  return drift ? 1 : 0;
}
