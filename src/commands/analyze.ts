import { resolve } from "node:path";
import { graphOfView } from "../graph/legacy.js";
import { GRAPH_FILE } from "../graph/serialize.js";
import { arg } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { graphqlProjectName, loadOpenApi, printStats, projectOf, specFrom, writeGraphFile, writeJson } from "./shared.js";

/**
 * `analyze <spec> [--out <file>]`: the spec's summary, and with `--out` the model on disk. A path that
 * ends in `.json` gets the legacy ir.json (the resolved legacy view, which bench and older readers
 * read) and a one-line notice; any other path gets graph.ndjson.
 */
export async function run({ argv }: CommandContext): Promise<void> {
  const project = projectOf(argv);
  const file = specFrom(argv, project);
  const out = arg("--out", argv);
  // A legacy ir.json is the resolved view bench and older readers read; graph.ndjson and the stats line read
  // the same from the by-reference view, which builds no copy of a component per use.
  const ir = loadOpenApi(file, {
    overlay: project?.overlay,
    graphqlName: graphqlProjectName(argv, project),
    ...(out?.endsWith(".json") ? {} : { mode: "by-reference" as const }),
  });
  if (out && out.endsWith(".json")) {
    writeJson(resolve(out), ir);
    process.stderr.write(`analyze: ${out} is a legacy ir.json; give --out a path that does not end in .json for ${GRAPH_FILE}\n`);
  } else if (out) {
    writeGraphFile(resolve(out), graphOfView(ir));
  }
  printStats(ir);
}
