// Claims: one statement by one artifact about one operation (design PR 9 sections 3.1 and 4.6). Types and
// claimKeyOf are written by stage T0; stage B1 (b1-triangulate) writes the collectors.
import type { DocsModel } from "../docs/types.js";
import type { Evidence, EvidenceClass } from "../findings/types.js";
import type { ApiGraph } from "../graph/types.js";
import type { OperationKey } from "../match/key.js";
import type { ClaimSet } from "../read/claims/claim.js";
import type { ReadResult } from "../read/index.js";
import type { SpecView } from "../read/spec-view.js";
import type { Exchange } from "../wirekit/exchange.js";

/** "spec", "docs", "api", or a surface: "sdk:<label>", "cli:<label>", "mcp:<label>". The label is SdkModel.label or OrgSurface.id. */
export type ArtifactId = "spec" | "docs" | "api" | `sdk:${string}` | `cli:${string}` | `mcp:${string}`;

/** PLAN section 11 fixes the five fields artifact, operation, aspect, value, evidenceClass. name, evidence and lineage are added here. */
export type ClaimAspect =
  | "operation" // the operation exists.                          value: true | false
  | "method" // the verb for this path.                           value: "PATCH"
  | "path" // the path shape for this operation.                  value: "/v1/customers/{}"
  | "query-param" // name is the wire name.                       value: true | false (accepted or not)
  | "body-field" // name is the top-level field or a dotted path. value: true | false
  | "response-field" // name is a dotted path in the success body. value: true | false
  | "required" // name is the field.                              value: true | false
  | "enum-value" // name is "<field>=<literal>".                  value: true | false (accepted or not)
  | "type" // name is the field.                                  value: "string" | "integer" | ...
  | "auth" //                                                     value: "none" | "required"
  | "status" // the success status.                               value: 200
  | "deprecated"; //                                              value: true | false
export type ClaimValue = string | number | boolean | null;

export interface ArtifactClaim {
  artifact: ArtifactId;
  /** The reference operation key when the route matched one (matchTemplate exact or hole-literal), else the artifact's own key. */
  operation: OperationKey;
  aspect: ClaimAspect;
  name?: string;
  value: ClaimValue;
  evidenceClass: EvidenceClass;
  evidence: Evidence;
  /** Artifacts with the same lineage are one voice. Filled by lineageOf(). */
  lineage: string;
}
/** A `false` claim is made only with a proof: PR 4 AbsenceProof.proven for a surface; a fully loaded spec; a generated
 *  reference page set, or docs coverage at or above ClaimOptions.referenceCoverageMin, for docs. Otherwise the artifact is silent. */

export interface ClaimKey {
  operation: OperationKey;
  aspect: ClaimAspect;
  name?: string;
}

/**
 * The text two claims about the same thing share, for grouping. A JSON array, so no character inside an
 * operation key or a name (a "|" in a path, a space) can make two different keys collide. A missing name
 * and an empty name are one key: neither names anything.
 */
export function claimKeyOf(claim: Pick<ArtifactClaim, "operation" | "aspect" | "name">): string {
  return JSON.stringify([claim.operation, claim.aspect, claim.name ?? ""]);
}

export interface LineageFacts {
  /** Per artifact, what it was built from. Filled from PR 2 manifests (Manifest.specHash, specUrl, apiVersion), PR 2
   *  GeneratorFingerprint, registry dates, and from the docs reader for reference pages generated from a spec. */
  built: Partial<Record<ArtifactId, { fromSpec?: string; generator?: string; apiVersion?: string; releasedAt?: string }>>;
  /** Digest or URL of the spec file that is the "spec" artifact. */
  spec?: { digest?: string; url?: string; apiVersion?: string; changedAt?: string };
}

/* Collectors. Each returns claims only for the keys asked for, so a 2,800-operation spec is never expanded in full.
 * Placeholders until stage B1 lands. */

export function claimsFromSpec(view: SpecView, graphs: readonly ApiGraph[], keys: readonly ClaimKey[], facts: LineageFacts): ArtifactClaim[] {
  void view;
  void graphs;
  void keys;
  void facts;
  throw new Error("not built: stage b1-triangulate (claimsFromSpec)");
}

export function claimsFromSurface(artifact: ArtifactId, read: ReadResult, claims: ClaimSet, facts: LineageFacts): ArtifactClaim[] {
  void artifact;
  void read;
  void claims;
  void facts;
  throw new Error("not built: stage b1-triangulate (claimsFromSurface)");
}

export function claimsFromDocs(model: DocsModel, facts: LineageFacts): ArtifactClaim[] {
  void model;
  void facts;
  throw new Error("not built: stage b1-triangulate (claimsFromDocs)");
}

export function claimsFromWire(exchanges: readonly Exchange[], context: { operation(exchange: Exchange): OperationKey | undefined }): ArtifactClaim[] {
  void exchanges;
  void context;
  throw new Error("not built: stage b1-triangulate (claimsFromWire)");
}
