import { formatArtifactProof, runArtifactProof } from "../artifact-proof.js";
import { arg, positionals } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { generateOutOf, projectOf, userFile, userOut } from "./shared.js";

export async function run({ argv }: CommandContext): Promise<void> {
  const project = projectOf(argv);
  const dir = positionals(argv)[0] ? userOut(positionals(argv)[0] ?? "") : generateOutOf(argv, project);
  const report = runArtifactProof(dir, {
    publish: project?.publish,
    previousManifestPath: arg("--previous-manifest", argv) ? userFile(arg("--previous-manifest", argv) ?? "") : undefined,
    initialRelease: argv.includes("--initial-release"),
  });
  process.stdout.write(argv.includes("--json") ? `${JSON.stringify(report, null, 2)}\n` : formatArtifactProof(report));
  if (!report.ok) process.exitCode = 1;
}
