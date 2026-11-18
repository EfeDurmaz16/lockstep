// check-engine rows on the big real specs: CE-10 Stripe ends with a verdict inside 120 s and 2 GB,
// CE-11 the full Whop check ends inside 120 s. Specs come from the corpus gate by pinned URL and
// sha256; a spec that is not pinned or cannot be fetched is unknown.
import { join } from "node:path";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { ensureSpec, SpecNotPinned } from "../../core/kits.js";
import { repoRoot } from "../../core/paths.js";
import type { EvidenceRef } from "../../core/types.js";
import { canned, cannedTree, crashed, exitLine, lastLine, runOnce, SYSTEM } from "./support.js";

async function pinned(ctx: RunContext, id: string): Promise<string | { reason: string }> {
  if (ctx.subject.kind === "fixture") return join(ctx.subject.root, `${id}.json`);
  try {
    return await ensureSpec(id, ctx.cacheDir, repoRoot());
  } catch (error) {
    if (error instanceof SpecNotPinned) return { reason: error.message };
    return { reason: error instanceof Error ? error.message : String(error) };
  }
}

const LIMIT_MS = 120_000;

export const ce10 = defineCriterion({
  id: "check-engine/CE-10",
  area: "check-engine",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: true,
  tier: "merge",
  subjectKinds: SYSTEM,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const spec = await pinned(ctx, "stripe");
    if (typeof spec !== "string") return ctx.unknown(`the Stripe spec is not available: ${spec.reason}`);
    // A little over the limit, so a run that would finish just late is measured, not cut.
    const result = await runOnce(ctx, "check", [spec, "--json"], { timeoutMs: LIMIT_MS + 10_000, measureRss: true, fresh: true });
    const evidence: EvidenceRef[] = [exitLine("check stripe", result), { kind: "timing", summary: `${(result.ms / 1000).toFixed(1)} s wall, peak ${result.rssMb ?? "?"} MB resident` }];
    if (crashed(result)) return ctx.fail(`check on Stripe ${result.timedOut ? "did not finish inside 120 s" : `crashed (exit ${result.exit}): ${lastLine(result.stderr)}`}`, evidence);
    if (ctx.subject.kind !== "fixture" && result.ms > LIMIT_MS) return ctx.fail(`check on Stripe took ${(result.ms / 1000).toFixed(0)} s (at most 120)`, evidence);
    if (result.rssMb !== undefined && result.rssMb > 2048) return ctx.fail(`check on Stripe peaked at ${result.rssMb} MB (at most 2 GB)`, evidence);
    if (result.rssMb === undefined) return ctx.unknown(`check on Stripe ends with exit ${result.exit} in time; resident memory could not be measured`, evidence);
    return ctx.pass(`check on Stripe ends with exit ${result.exit} in ${(result.ms / 1000).toFixed(0)} s at ${result.rssMb} MB`, evidence);
  },
  redFixtures: [
    {
      id: "stripe-out-of-memory",
      describe: "check on Stripe dies in JSON.stringify with a V8 out-of-memory abort (exit 134)",
      build: (fx) => cannedTree(fx, "tree", { "stripe.json": "{}", "tool/check.json": canned(134, "", "FATAL ERROR: Zone Allocation failed - process out of memory\n") }),
    },
  ],
});

export const ce11 = defineCriterion({
  id: "check-engine/CE-11",
  area: "check-engine",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  subjectKinds: SYSTEM,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const spec = await pinned(ctx, "whop");
    if (typeof spec !== "string") return ctx.unknown(`the Whop spec is not available: ${spec.reason}`);
    // Full: every operation, no sample cap.
    const result = await runOnce(ctx, "check", [spec, "--limit", "100000", "--json"], { timeoutMs: LIMIT_MS + 10_000, fresh: true });
    const evidence: EvidenceRef[] = [exitLine("check whop --limit 100000", result)];
    if (result.timedOut || (ctx.subject.kind !== "fixture" && result.ms > LIMIT_MS)) return ctx.fail(`the full check on Whop does not end inside 120 s (${(result.ms / 1000).toFixed(0)} s${result.timedOut ? ", stopped" : ""})`, evidence);
    if (crashed(result)) return ctx.fail(`the full check on Whop crashed (exit ${result.exit}): ${lastLine(result.stderr)}`, evidence);
    return ctx.pass(`the full check on Whop ends in ${(result.ms / 1000).toFixed(0)} s with exit ${result.exit}`, evidence);
  },
  redFixtures: [
    {
      id: "whop-too-slow",
      describe: "the full check on Whop is stopped after running past the limit",
      build: (fx) => cannedTree(fx, "tree", { "whop.json": "{}", "tool/check.json": canned(null, "", "killed after 130000 ms\n") }),
    },
  ],
});
