// PR 5's engine run against a sandbox or staging URL to candidates (design PR 10 section 1, stage J2).
// t0 contract stub: the signature is frozen; stage J2 replaces the body. It never throws: until then the probe
// reports 0 candidates and one upstream-absent row.
import { upstreamAbsent, type SourceAdapter } from "../probes.js";

export const adapter: SourceAdapter = async (ctx, probe) => upstreamAbsent(ctx, probe, "the evidence adapter is not built yet (PR 10 stage J2)");
