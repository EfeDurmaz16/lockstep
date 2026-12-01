// Voices, disagreements and who is stale (design PR 9 sections 3.2 and 4.6). Types and blameKind are
// written by stage T0; stage B1 (b1-triangulate) writes triangulate().
import type { Blame, Confidence, EvidenceClass } from "../findings/types.js";
import type { OperationKey } from "../match/key.js";
import type { ArtifactClaim, ArtifactId, ClaimKey, ClaimValue } from "./claims.js";

export type BlameRule =
  | "agree" // one value; not a disagreement
  | "minority-of-three" // at least 3 voices, exactly one voice differs from at least 2 that agree
  | "api-corroborated" // the live API and at least one other voice agree; every voice that differs is blamed
  | "documents-against-api" // at least 2 independent voices agree and the live API differs; the API is blamed
  | "version-precedence" // 2 voices; both declare an API version or a release date and one is older
  | "self-contradiction" // one artifact says two things (two tabs of one docs example)
  | "two-voices" // 2 voices, nothing decides
  | "tie" // more than 2 voices, no single minority
  | "low-evidence"; // a blame would rest on evidence weaker than static-resolved

export interface Voice {
  lineage: string;
  artifacts: ArtifactId[];
  value: ClaimValue;
  strongest: EvidenceClass;
  claims: ArtifactClaim[];
}

export interface BlameVerdict {
  rule: BlameRule;
  /** Artifacts named as stale. Empty for two-voices, tie and low-evidence. */
  blamed: ArtifactId[];
  /** Kernel blame for the finding: the kind of the blamed artifact, or "ambiguous". */
  blame: Blame;
  /** The value the artifacts that are not blamed hold. Absent when nothing is blamed. */
  consensus?: ClaimValue;
  confidence: Confidence;
  /** One sentence, built from wording.ts. */
  why: string;
}

export interface Disagreement {
  key: ClaimKey;
  voices: Voice[];
  verdict: BlameVerdict;
}

export interface TriangulateOptions {
  /** Reference operations marked deprecated: an absent operation claim on these is dropped, not counted. */
  deprecated?: ReadonlySet<OperationKey>;
  /** Evidence a blamed side and its opposing side must both reach. Default "static-resolved". */
  minEvidence?: EvidenceClass;
}

export function triangulate(claims: readonly ArtifactClaim[], options?: TriangulateOptions): { disagreements: Disagreement[]; agreed: number; singleVoice: number } {
  void claims;
  void options;
  throw new Error("not built: stage b1-triangulate (triangulate)");
}

/** The kernel blame of an artifact: "spec" -> spec, "docs" -> docs, "api" -> api, "sdk:*" -> sdk, "cli:*" -> cli, "mcp:*" -> mcp. */
export function blameKind(artifact: ArtifactId): Blame {
  if (artifact === "spec" || artifact === "docs" || artifact === "api") return artifact;
  const kind = artifact.slice(0, artifact.indexOf(":"));
  if (kind === "sdk" || kind === "cli" || kind === "mcp") return kind;
  // ArtifactId admits nothing else; a value cast past the type names no stale side.
  return "ambiguous";
}
