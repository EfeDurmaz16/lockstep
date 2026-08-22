import { runParityPrepare } from "../../dist/src/parity-diff.js";

const { excerpts } = await runParityPrepare();
for (const row of excerpts) {
  console.log(`${row.id} ours=${row.ours.split("\n").length} theirs=${row.theirs.split("\n").length}`);
}
