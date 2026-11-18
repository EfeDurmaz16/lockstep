import { formatPublish, runPublish } from "../publish.js";
import { arg, positionals } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { generateOutOf, projectOf, userFile, userOut } from "./shared.js";

export async function run({ argv }: CommandContext): Promise<void> {
  const project = projectOf(argv);
  const dir = positionals(argv)[0] ? userOut(positionals(argv)[0] ?? "") : generateOutOf(argv, project);
  const wantNpm = argv.includes("--npm");
  const wantPypi = argv.includes("--pypi");
  const report = runPublish(dir, {
    npm: wantNpm || !wantPypi,
    pypi: wantPypi || !wantNpm,
    live: argv.includes("--live"),
    identity: project?.publish,
    previousManifestPath: arg("--previous-manifest", argv) ? userFile(arg("--previous-manifest", argv) ?? "") : undefined,
    initialRelease: argv.includes("--initial-release"),
  });
  process.stdout.write(formatPublish(report));
  if (!report.ok) process.exitCode = 1;
}
