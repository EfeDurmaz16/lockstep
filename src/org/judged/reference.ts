// What each API family is judged against (design PR 10 sections 3.4 and 4.2): a spec typed by the user or found in
// the org, a spec an SDK embeds, the docs, or the agreement of the family's judged SDKs. PR 4 builds every reference
// shape and PR 9's chooseReference (src/triangulate/consensus.ts) picks among spec, docs and consensus; this file
// adds where the reference came from, its coverage, its deprecations, the omission markers and the operation lines.
import type { ReadResult } from "../../read/index.js";
import type { ReferenceModel } from "../../read/reference.js";
import type { RuntimeContext } from "../../runtime/index.js";
import type { ApiFamily } from "../types.js";
import type { SpecMarkers } from "./omission.js";
import type { DocsReference } from "./sources/docs.js";
import type { JudgedOptions } from "./types.js";

export interface FamilyReference {
  family: string;
  /** PR 4: spec | docs-derived | sdk-consensus. */
  model: ReferenceModel;
  /** Where it came from, for the header and the method page. */
  from: { kind: "user-spec" | "org-spec" | "embedded-spec" | "user-docs" | "org-docs" | "consensus"; link: string; sha?: string };
  operations: number;
  /** For docs and consensus: the share of the family's widest judged SDK the reference covers. 1 for a spec. */
  coverage: number;
  /** Operations the reference marks deprecated, by key. */
  deprecated: ReadonlySet<string>;
  /** Raw markers per operation for the omission prior. Only for a spec reference. */
  markers?: ReadonlyMap<string, SpecMarkers>;
  /**
   * Where each reference operation is written, by key, for the evidence check (4.5): a spec operation's line through
   * OperationNode.pointer and specLines; a docs operation's page and line. PR 4's spec rows carry line 0, so the
   * reference side of a finding takes its line from here. Absent for a consensus reference (its rows name SDK lines).
   */
  lines?: ReadonlyMap<string, { file: string; line: number }>;
}

export interface ReferenceChoice {
  reference?: FamilyReference;
  tried: Array<{ kind: FamilyReference["from"]["kind"]; why: string }>;
}

export async function chooseReference(
  family: ApiFamily,
  inputs: { reads: ReadonlyMap<string, ReadResult>; options: JudgedOptions; runtime: RuntimeContext; docs?: DocsReference },
): Promise<ReferenceChoice> {
  void family;
  void inputs;
  throw new Error("PR 10 stage J1 not built: chooseReference");
}
