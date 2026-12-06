// PR 2's live probe to judged candidates (design PR 10 section 1, stage J2). The probe ran once for the org with
// --probe; this file reads its ProbeResult and sends nothing. A route the API answered as deprecated that an SDK, CLI or
// MCP server of the family calls becomes one candidate: PR 2's own endpoint-deprecated-live fact, made by PR 2's
// FACT_RULES row, so its fingerprint is the one the facts layer gives (judged kind deprecated-still-shipped). A route
// the API answered as not found is never a finding of its own: withProbeEvidence adds it as executed-wire evidence to
// the sdk-calls-undocumented candidate of the surface that sends it.
import type { Evidence } from "../../../findings/index.js";
import type { OperationKey } from "../../../match/key.js";
import { asVerb, cleanPath, routeShape } from "../../../match/route.js";
import { FACT_RULES } from "../../facts.js";
import type { ProbeObservation, ProbeResult } from "../../types.js";
import { judgedKindOf } from "../kinds.js";
import { upstreamAbsent, type ProbeContext, type ProbeDef, type SourceAdapter } from "../probes.js";
import type { Candidate, NotJudged } from "../types.js";

/** "GET /v1/orders/{}" for any spelling of the path's holes, or undefined for a key that is not a verb and an absolute path. */
function shapeOf(key: string | undefined): string | undefined {
  if (!key) return undefined;
  const space = key.indexOf(" ");
  const verb = asVerb(key.slice(0, space));
  const cleaned = cleanPath(key.slice(space + 1));
  return verb && cleaned && cleaned.kind === "absolute" ? routeShape(verb, cleaned.path) : undefined;
}

/** The family's endpoint-deprecated-live facts, from PR 2's own rule, one candidate each on the first caller in the family. */
export function liveDeprecations(ctx: Pick<ProbeContext, "family" | "inventory">, result: ProbeResult): Candidate[] {
  const rule = FACT_RULES.find((row) => row.kind === "endpoint-deprecated-live");
  if (!rule) throw new Error("PR 2 has no endpoint-deprecated-live rule");
  const order = ctx.family.surfaces.map((surface) => surface.id);
  const candidates: Candidate[] = [];
  for (const fact of rule.derive(ctx.inventory, { probe: result }).facts) {
    if (fact.detail.kind !== "endpoint-deprecated-live") continue;
    const callers = fact.detail.calledBy;
    // Only a route a surface of this family calls is "still shipped" here; a route only the docs list is PR 2's fact alone.
    const surface = order.find((id) => callers.includes(id));
    if (!surface) continue;
    candidates.push({ finding: fact.finding, family: ctx.family.id, surface, ...(fact.finding.operationKey ? { operationKey: fact.finding.operationKey as OperationKey } : {}), detail: { kind: "fact", fact } });
  }
  return candidates;
}

/**
 * Not-found answers as evidence on the sdk-calls-undocumented candidates that send the same route (same verb and path
 * shape, and the observation lists the candidate's surface among its callers, or lists none). The finding keeps its
 * fingerprint and its weakest evidence class: only an evidence row is added. Pure; every other candidate is returned as is.
 * For run.ts to call after runProbes, since one adapter cannot see another adapter's candidates.
 */
export function withProbeEvidence(candidates: readonly Candidate[], result: ProbeResult | undefined): Candidate[] {
  const byShape = new Map<string, ProbeObservation[]>();
  for (const observation of result?.observations ?? []) {
    if (observation.outcome !== "not-found") continue;
    const shape = shapeOf(observation.operationKey);
    if (shape) byShape.set(shape, [...(byShape.get(shape) ?? []), observation]);
  }
  if (!byShape.size) return [...candidates];
  return candidates.map((candidate) => {
    if (judgedKindOf(candidate.finding) !== "sdk-calls-undocumented") return candidate;
    const shape = shapeOf(candidate.operationKey ?? candidate.finding.operationKey);
    const hits = (shape ? (byShape.get(shape) ?? []) : []).filter((observation) => !observation.calledBy?.length || observation.calledBy.includes(candidate.surface));
    const rows: Evidence[] = hits
      .map((observation): Evidence => ({ class: "executed-wire", source: "api", file: observation.url, excerpt: `HTTP ${observation.status} for ${observation.operationKey}` }))
      .filter((row) => !candidate.finding.evidence.some((have) => have.class === row.class && have.file === row.file));
    return rows.length ? { ...candidate, finding: { ...candidate.finding, evidence: [...candidate.finding.evidence, ...rows] } } : candidate;
  });
}

export async function judgeProbe(ctx: ProbeContext, probe: Pick<ProbeDef, "id">): Promise<{ candidates: Candidate[]; notJudged: NotJudged[] }> {
  const result = ctx.options.probe;
  if (!result) return upstreamAbsent(ctx, probe, "the live probe did not run; it runs only with --probe");
  return { candidates: liveDeprecations(ctx, result), notJudged: [] };
}

export const adapter: SourceAdapter = async (ctx, probe) => judgeProbe(ctx, probe);
