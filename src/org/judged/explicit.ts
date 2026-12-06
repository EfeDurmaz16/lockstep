// The fleet door (design PR 10 section 3.11): an OrgInventory with one family built from `label=source` arguments,
// so `lockstep fleet` and `lockstep org --depth judged` end in the same pipeline and the same report.
//
// Surface ids (settled in the t0 seam report): a source that names a repository (github:o/r[#sha], or a local folder
// that is a git checkout whose origin remote is a GitHub repository) takes "<owner>/<repo>" (plus "#<dir>" for a
// folder inside it), as in the org door; any other local folder is "local/<label>". The view prints
// "<kind>:<label>". Evidence files are paths relative to the source root.
import type { RuntimeContext } from "../../runtime/index.js";
import type { FactStore } from "../store.js";
import type { OrgInventory } from "../types.js";

export interface ExplicitSource {
  label?: string;
  /** path | github:o/r[#sha] | npm:pkg | pypi:pkg */
  source: string;
  kind?: "sdk" | "cli" | "mcp";
}

/** Builds an OrgInventory with one family from typed sources, with PR 2's classify and packages readers where a repository is
 *  known and plain defaults for a local folder. `registry: false` (--no-registry) leaves `registry` unset. */
export async function inventoryFromSources(sources: readonly ExplicitSource[], runtime: RuntimeContext, options: { title?: string; registry: boolean; store: FactStore }): Promise<OrgInventory> {
  void sources;
  void runtime;
  void options;
  throw new Error("PR 10 stage J1 not built: inventoryFromSources");
}
