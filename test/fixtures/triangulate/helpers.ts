// Shared builders for the triangulation tests. Not a test file (no .test suffix).
import type { ArtifactClaim, ArtifactId, ClaimAspect, ClaimValue } from "../../../src/triangulate/index.js";
import type { EvidenceClass } from "../../../src/findings/index.js";
import type { OperationKey } from "../../../src/match/key.js";

export function claim(artifact: ArtifactId, value: ClaimValue, options: { operation?: OperationKey; aspect?: ClaimAspect; name?: string; evidenceClass?: EvidenceClass; lineage?: string; file?: string } = {}): ArtifactClaim {
  const evidenceClass = options.evidenceClass ?? (artifact === "api" ? "executed-wire" : "static-resolved");
  const aspect = options.aspect ?? "response-field";
  const name = options.name ?? (aspect === "operation" || aspect === "method" || aspect === "status" ? undefined : "scheduled_at");
  return {
    artifact,
    operation: options.operation ?? "GET /emails/{email_id}",
    aspect,
    ...(name !== undefined ? { name } : {}),
    value,
    evidenceClass,
    evidence: { class: evidenceClass, source: artifact, ...(options.file ? { file: options.file } : {}) },
    lineage: options.lineage ?? artifact,
  };
}

/** mulberry32: a seeded generator, so a failing property case can be replayed. */
export function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let index = out.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [out[index], out[other]] = [out[other] as T, out[index] as T];
  }
  return out;
}
