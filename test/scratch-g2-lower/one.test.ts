import { it } from "vitest";
import { loadApi } from "../../src/source/load.js";
import { lowerApi } from "../../src/graph/lower.js";
it("one", () => {
  const graph = lowerApi(loadApi("/tmp/lockstep-c2/scratch-pr3/corpus-cache/91ac5bd5b044d0ac3a806b90953276fb71622e79c3bcfc6114933a88b0615403.json"));
  const decl = graph.types.get("c:CollaborationAllowlistEntry" as never)!;
  console.log(JSON.stringify(decl.shape).slice(0, 1500));
  for (const [id, d] of graph.types) if (id.startsWith("i:c:CollaborationAllowlistEntry")) console.log(id, JSON.stringify(d.doc), d.shape.kind);
});
