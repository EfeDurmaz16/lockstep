// PR 8's surface snapshots of sibling SDKs to candidates (types-differ) (design PR 10 section 1, stage J2). PR 8 builds a
// SurfaceSnapshot only from a Lockstep ClientModel (cliSnapshot, mcpSnapshot), and diffSurface compares two versions of
// one target. A published or hand-written SDK has no ClientModel, and two sibling SDKs are two targets, so no pair of
// sibling SDKs has an upstream to compare: this adapter gives 0 candidates and says why, and never reads a type itself
// (X11, no new SDK type reader). It becomes real when PR 8 snapshots a foreign SDK (see the J2 notes, DM-05).
import type { ApiFamily, OrgSurface } from "../../types.js";
import { upstreamAbsent, type ProbeContext, type ProbeDef, type SourceAdapter } from "../probes.js";
import type { Candidate, NotJudged } from "../types.js";

/** Why the response types of a family's SDKs cannot be compared, in words for the not-judged row. */
export function whyTypesNotCompared(family: ApiFamily, reads: ReadonlyMap<string, unknown>): string {
  const sdks = family.surfaces.filter((surface: OrgSurface) => surface.kind === "sdk");
  if (sdks.length < 2) return `the API has ${sdks.length} SDK${sdks.length === 1 ? "" : "s"}; comparing response types needs two`;
  const read = sdks.filter((surface) => reads.has(surface.id)).map((surface) => surface.id);
  const which = read.length ? `${read.join(", ")} were read for requests` : "none of its SDKs was read";
  return `${which}; no reader gives the response types of a published or hand-written SDK (surface snapshots exist only for Lockstep's own CLI and MCP kits), so field names are not compared`;
}

export async function compareTypes(ctx: ProbeContext, probe: Pick<ProbeDef, "id">): Promise<{ candidates: Candidate[]; notJudged: NotJudged[] }> {
  return upstreamAbsent(ctx, probe, whyTypesNotCompared(ctx.family, ctx.reads));
}

export const adapter: SourceAdapter = (ctx, probe) => compareTypes(ctx, probe);
