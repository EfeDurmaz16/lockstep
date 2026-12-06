// PR 9's docs judges to candidates (docs-sample-wrong), and the docs reference read once per family (design PR 10
// section 1, stage J2). t0 contract stub: the signatures are frozen; stage J2 replaces the bodies. The adapter never
// throws: until then the probe reports 0 candidates and one upstream-absent row.
import type { DocsModel } from "../../../docs/types.js";
import type { ReferenceModel } from "../../../read/reference.js";
import type { RuntimeContext } from "../../../runtime/index.js";
import type { ApiFamily } from "../../types.js";
import { upstreamAbsent, type SourceAdapter } from "../probes.js";
import type { JudgedOptions } from "../types.js";

/** The docs of one family, read once and shared by the reference choice and the docs probe. */
export interface DocsReference {
  /** Where the docs were read from: a URL or a folder, as typed or found. */
  source: string;
  /** PR 9's docs model. */
  model: DocsModel;
  /** PR 4's docs-derived reference (referenceFromDocsModel). */
  reference: ReferenceModel;
  /** Operations the docs say are deprecated, by key, with the line that says so (PR 9 does not read this; J2 does). */
  deprecated: ReadonlyMap<string, { file: string; line: number; text: string }>;
  /** Pages read. */
  pages: number;
}

/** Reads the docs given by --docs or found in the inventory. undefined when there are none. Never throws for a page that cannot be read. */
export async function loadDocsReference(family: ApiFamily, inputs: { options: JudgedOptions; runtime: RuntimeContext }): Promise<DocsReference | undefined> {
  void family;
  void inputs;
  throw new Error("PR 10 stage J2 not built: loadDocsReference");
}

export const adapter: SourceAdapter = async (ctx, probe) => upstreamAbsent(ctx, probe, "the docs adapter is not built yet (PR 10 stage J2)");
