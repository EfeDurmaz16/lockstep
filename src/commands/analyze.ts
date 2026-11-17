import { resolve } from "node:path";
import { arg } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { graphqlProjectName, loadOpenApi, projectOf, specFrom, stats, writeJson } from "./shared.js";

export async function run({ argv }: CommandContext): Promise<void> {
  const project = projectOf(argv);
  const file = specFrom(argv, project);
  const ir = loadOpenApi(file, {
    overlay: project?.overlay,
    graphqlName: graphqlProjectName(argv, project),
  });
  const out = arg("--out", argv);
  if (out) writeJson(resolve(out), ir);
  stats(file, project?.overlay);
}
