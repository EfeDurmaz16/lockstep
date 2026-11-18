import { it } from "vitest";
import { compareSpec, pathText } from "../support/graph-diff.js";
import { classify } from "../support/parse-v1/deltas.js";
const PD = "/tmp/lockstep-c2/scratch-pr3/corpus-cache/cbae7d77f588e8fb5b14118003c9b8a71f274c57719ddc39eb8e77a71994f6d8.json";
const show = (v: unknown) => (JSON.stringify(v) ?? "undefined").slice(0, 250);
it("look", () => {
  const r = compareSpec(PD);
  let n = 0;
  for (const e of r.entries) if (classify(e, r.context) === "cycle-cut-moved" && n++ < 6) console.log("CC", pathText(e.path), "\n   a", show(e.a), "\n   b", show(e.b), "\n   comp", show(r.context.v1.schemas[(e.b as { name: string }).name]));
});
