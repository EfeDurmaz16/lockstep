import { diffGenerated, formatRegen } from "../regen.js";
import { positionals, usage } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { loadOpenApi, projectOf, specRef } from "./shared.js";

export async function run({ argv }: CommandContext): Promise<void> {
  const project = projectOf(argv);
  const files = positionals(argv);
  const beforePath = files[0] ?? project?.evolve?.before;
  const afterPath = files[1] ?? project?.evolve?.after;
  if (!beforePath || !afterPath) {
    process.stderr.write("Need two OpenAPI files, or evolve.before and evolve.after in lockstep.yaml.\n\n");
    usage();
  }
  const overlay = project?.overlay;
  const parseOptions = { overlay, graphqlName: files.length ? undefined : project?.name };
  process.stdout.write(formatRegen(diffGenerated(
    loadOpenApi(specRef(beforePath), parseOptions),
    loadOpenApi(specRef(afterPath), parseOptions),
  )));
}
