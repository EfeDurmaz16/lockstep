// Which reference a surface is judged against (design PR 9 section 3.2). Placeholder written by stage T0
// so the parallel stages compile against these names; stage B1 (b1-triangulate) writes the bodies.
import type { DocsModel } from "../docs/types.js";
import type { SdkModel } from "../read/model.js";
import type { ReferenceModel } from "../read/reference.js";
import type { SpecView } from "../read/spec-view.js";

export interface ReferenceChoice {
  reference?: ReferenceModel;
  why: string;
}

/** A spec when one is given. Else docs-derived when the docs name at least 20 operations and cover at least
 *  ClaimOptions.referenceCoverageMin of what the judged surfaces send. Else sdk-consensus (PR 4 referenceFromConsensus,
 *  quorum 2). Else no reference: surfaces are inventoried and nothing is judged. */
export function chooseReference(inputs: { spec?: SpecView; docs?: DocsModel; models: readonly SdkModel[] }): ReferenceChoice {
  void inputs;
  throw new Error("not built: stage b1-triangulate (chooseReference)");
}

/** PR 4's referenceFromDocs over the legacy view; no second docs-derived shape. */
export function referenceFromDocsModel(model: DocsModel): ReferenceModel {
  void model;
  throw new Error("not built: stage b1-triangulate (referenceFromDocsModel)");
}
