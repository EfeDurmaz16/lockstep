import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { RIVAL_B_PAIRS, prepareRivalBPair, writeRivalBDeclare } from "../../../dist/src/rival-b.js";
import { packageRoot } from "../../../dist/src/project.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = packageRoot();
const only = process.argv[2];
writeRivalBDeclare(root);
const rows = [];
for (const pair of RIVAL_B_PAIRS) {
  if (only && pair.id !== only) continue;
  const prepared = prepareRivalBPair(root, pair, join(here, pair.id));
  rows.push({
    id: prepared.id,
    ours: prepared.assignment.ours,
    tasks: prepared.tasks.map((task) => task.kind),
    oursLines: prepared.oursLines,
    theirsLines: prepared.theirsLines,
  });
}
console.log(JSON.stringify(rows, null, 2));
