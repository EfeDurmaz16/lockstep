import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mergeRivalFinalReplies } from "../../../dist/src/rival-panel.js";

const dest = "experiments/rival/final-panel/replies";
const report = mergeRivalFinalReplies(undefined, ["opus", "sol", "grok"].map((reviewer) => ({
  reviewer,
  raw: readFileSync(join(dest, `${reviewer}.json`), "utf8"),
})));
console.log(`MBF ${report.mb}`);
console.log(`wins ${report.wins.join(",") || "none"}`);
console.log(`losses ${report.losses.join(",")}`);
console.log(`skipped ${report.skipped.join(",")}`);
console.log(`handwritten ${report.handwritten.ours}/${report.handwritten.decided}`);
