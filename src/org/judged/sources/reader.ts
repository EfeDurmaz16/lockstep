// PR 4's ClaimSet to candidates, reader abstains to not-judged rows, deprecated-still-shipped (design PR 10 section 1, stage J1).
// t0 contract stub: the signature is frozen; stage J1 replaces the body. It never throws: until then the probe
// reports 0 candidates and one upstream-absent row.
import { upstreamAbsent, type SourceAdapter } from "../probes.js";

export const adapter: SourceAdapter = async (ctx, probe) => upstreamAbsent(ctx, probe, "the reader adapter is not built yet (PR 10 stage J1)");
