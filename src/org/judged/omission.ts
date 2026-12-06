// The intentional-omission prior (design PR 10 sections 3.5 and 4.3): deterministic, applied to every
// endpoint-missing-in-sdk candidate before the ledger. A candidate it catches becomes a fact row with the reason; it
// is never counted as drift and never reaches the score.
import type { Evidence } from "../../findings/index.js";
import type { ReadResult } from "../../read/index.js";
import type { OrgFact } from "../facts.js";
import type { AnnotationFile } from "./annotations.js";
import type { FamilyReference } from "./reference.js";
import type { Candidate } from "./types.js";

export type OmissionReason =
  | "absent-in-all-siblings" // no judged sibling SDK of the family sends it (needs at least 2 judged siblings)
  | "marked-internal" // x-internal: true, x-hidden, x-private, x-visibility other than "public"
  | "marked-beta-or-preview" // x-beta, x-preview, x-stability beta|preview|alpha|experimental, a tag or path segment named so
  | "deprecated-in-reference" // deprecated: true, or the docs say deprecated
  | "absent-from-answer-key" // the SDK's own generator input or endpoint list omits it and no input lag is known
  | "owner-annotation"; // an annotation with reason intentional | internal-endpoint | deprecated-endpoint

export interface SpecMarkers {
  internal: boolean;
  stability?: "beta" | "preview" | "alpha" | "experimental";
  deprecated: boolean;
  /** The extension keys or tag names that set the flags, for evidence. */
  because: string[];
}

export interface OmissionRuling {
  reason: OmissionReason;
  detail: string;
  evidence: Evidence[];
}

/** Reads the markers from the raw operation object and its path item. Pure. */
export function specMarkers(operation: unknown, pathItem: unknown, path: string, tags: readonly string[]): SpecMarkers {
  void operation;
  void pathItem;
  void path;
  void tags;
  throw new Error("PR 10 stage J1 not built: specMarkers");
}

/** Applies only to candidates of kind endpoint-missing-in-sdk. Returns a ruling, or undefined when none of the conditions holds. */
export function omissionRulingFor(
  candidate: Candidate,
  ctx: { reference: FamilyReference; siblings: ReadonlyMap<string, ReadResult>; facts: readonly OrgFact[]; annotations?: AnnotationFile },
): OmissionRuling | undefined {
  void candidate;
  void ctx;
  throw new Error("PR 10 stage J1 not built: omissionRulingFor");
}
