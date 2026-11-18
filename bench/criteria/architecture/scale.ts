// architecture AR-01, AR-03, AR-12 (nightly): the build under test on the big and many real specs.
// Each runs real commands of the Lockstep build through the ToolRunner; red fixtures replay canned
// output of a crashing build.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion, type FixtureContext, type RunContext } from "../../core/criterion.js";
import { ensureSpec, SpecNotPinned } from "../../core/kits.js";
import type { EvidenceRef } from "../../core/types.js";
import { fakeTree } from "./support.js";

const TOOL = ["tool", "fixture"] as const;
const crashed = (exit: number | null, timedOut: boolean): boolean => timedOut || exit === null || ![0, 1, 2].includes(exit);

async function specFor(ctx: RunContext, id: string): Promise<string | undefined> {
  if (ctx.subject.kind === "fixture") return join(ctx.subject.root, `${id}.json`);
  try {
    return await ensureSpec(id, ctx.cacheDir);
  } catch (error) {
    if (error instanceof SpecNotPinned) return undefined;
    throw error;
  }
}

const cannedCrash = (fx: FixtureContext, commands: string[]) =>
  fakeTree(fx, "tree", Object.fromEntries(commands.map((command, index) => [`tool/${command}.json`, JSON.stringify(index === commands.length - 1 ? { exit: 134, stderr: "FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\n" } : { exit: 0 })])));

export const ar01 = defineCriterion({
  id: "architecture/AR-01",
  area: "architecture",
  version: 1,
  owner: 3,
  mode: "machine",
  buyerFirst: true,
  tier: "nightly",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const spec = await specFor(ctx, "stripe");
    if (!spec) return ctx.unknown("the Stripe spec is not pinned or could not be fetched");
    const evidence: EvidenceRef[] = [];
    let worstRss = 0;
    let measured = true;
    for (const args of [["inspect", spec], ["generate", spec, "--out", join(ctx.scratch, "kit")], ["check", spec]]) {
      const result = await ctx.tool.run(args[0]!, args.slice(1), { cwd: ctx.scratch, timeoutMs: 1_800_000, measureRss: true });
      evidence.push({ kind: "exit", summary: `${args[0]}: exit ${result.exit}${result.timedOut ? " (timed out)" : ""}, ${(result.ms / 1000).toFixed(1)} s, ${result.rssMb ?? "?"} MB` });
      if (crashed(result.exit, result.timedOut)) return ctx.fail(`${args[0]} on the Stripe spec crashed (exit ${result.exit}${result.timedOut ? ", timed out" : ""}): ${result.stderr.trim().split("\n").at(-1)?.slice(0, 160) ?? ""}`, evidence);
      if (result.rssMb === undefined) measured = false;
      else worstRss = Math.max(worstRss, result.rssMb);
    }
    if (worstRss > 3072) return ctx.fail(`peak resident memory ${worstRss} MB is above 3 GB`, evidence);
    if (!measured) return ctx.unknown("no crash, but resident memory could not be measured", evidence);
    return ctx.pass(`inspect, generate and check on Stripe end without a crash, peak ${worstRss} MB`, evidence);
  },
  redFixtures: [{ id: "check-runs-out-of-heap", describe: "check on Stripe dies with an out-of-memory abort", build: (fx) => cannedCrash(fx, ["inspect", "generate", "check"]) }],
});

interface SpecsLock {
  specs: Array<{ id: string }>;
}

export const ar03 = defineCriterion({
  id: "architecture/AR-03",
  area: "architecture",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: true,
  tier: "nightly",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const own = join(ctx.subject.root, "bench", "data", "corpus", "specs53.lock.json");
    const path = existsSync(own) ? own : ctx.dataPath("corpus/specs53.lock.json");
    if (!existsSync(path)) return ctx.unknown("bench/data/corpus/specs53.lock.json is not committed yet (B3)");
    const lock = JSON.parse(readFileSync(path, "utf8")) as SpecsLock;
    const evidence: EvidenceRef[] = [];
    let passed = 0;
    let judged = 0;
    for (const entry of lock.specs) {
      const spec = await specFor(ctx, entry.id);
      if (!spec) {
        evidence.push({ kind: "exit", summary: `${entry.id}: not fetched` });
        continue;
      }
      judged += 1;
      let ok = true;
      for (const args of [["inspect", spec], ["generate", spec, "--out", join(ctx.scratch, entry.id)], ["check", spec]]) {
        const result = await ctx.tool.run(args[0]!, args.slice(1), { cwd: ctx.scratch, timeoutMs: 600_000 });
        if (result.exit !== 0) {
          ok = false;
          evidence.push({ kind: "exit", summary: `${entry.id}: ${args[0]} exit ${result.exit}` });
          break;
        }
      }
      if (ok) passed += 1;
    }
    evidence.unshift({ kind: "result", summary: `${passed} of ${lock.specs.length} pinned specs pass inspect, generate and check (${judged} fetched)` });
    if (judged < lock.specs.length) return ctx.unknown(`${lock.specs.length - judged} pinned specs could not be fetched`, evidence);
    if (passed >= 45) return ctx.pass(`${passed} of ${lock.specs.length} pinned specs pass inspect, generate and check`, evidence);
    return ctx.fail(`${passed} of ${lock.specs.length} pinned specs pass inspect, generate and check (at least 45)`, evidence);
  },
  redFixtures: [
    {
      id: "generate-fails-everywhere",
      describe: "generate exits 1 on every pinned spec",
      build: (fx) =>
        fakeTree(fx, "tree", {
          "bench/data/corpus/specs53.lock.json": JSON.stringify({ specs: [{ id: "a" }, { id: "b" }] }),
          "a.json": "{}",
          "b.json": "{}",
          "tool/inspect.json": JSON.stringify({ exit: 0 }),
          "tool/generate.json": JSON.stringify({ exit: 1 }),
        }),
    },
  ],
});

export const ar12 = defineCriterion({
  id: "architecture/AR-12",
  area: "architecture",
  version: 1,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "nightly",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const github = await specFor(ctx, "github");
    if (!github) return ctx.unknown("the GitHub spec is not pinned or could not be fetched");
    const result = await ctx.tool.run("generate", [github, "--out", join(ctx.scratch, "github")], { cwd: ctx.scratch, timeoutMs: 600_000, measureRss: true });
    const evidence: EvidenceRef[] = [{ kind: "exit", summary: `generate GitHub: exit ${result.exit}, ${(result.ms / 1000).toFixed(1)} s, ${result.rssMb ?? "?"} MB` }];
    if (crashed(result.exit, result.timedOut) || result.exit !== 0) return ctx.fail(`generate on GitHub exits ${result.exit}${result.timedOut ? " (timed out)" : ""}`, evidence);
    if (ctx.subject.kind !== "fixture" && result.ms > 60_000) return ctx.fail(`generate on GitHub took ${(result.ms / 1000).toFixed(0)} s (at most 60)`, evidence);
    if ((result.rssMb ?? 0) > 2048) return ctx.fail(`generate on GitHub peaked at ${result.rssMb} MB (at most 2 GB)`, evidence);
    const cloudflare = await specFor(ctx, "cloudflare");
    if (!cloudflare) return ctx.unknown("GitHub generate is within budget; the Cloudflare spec is not pinned, so its TypeScript check was not run", evidence);
    const kit = await ctx.tool.run("generate", [cloudflare, "--out", join(ctx.scratch, "cloudflare")], { cwd: ctx.scratch, timeoutMs: 900_000 });
    evidence.push({ kind: "exit", summary: `generate Cloudflare (strict typecheck at generation): exit ${kit.exit}` });
    if (kit.exit !== 0) return ctx.fail(`the Cloudflare kit does not generate clean (exit ${kit.exit}): ${kit.stderr.trim().split("\n").at(-1)?.slice(0, 160) ?? ""}`, evidence);
    return ctx.pass("generate on GitHub is within 60 s and 2 GB, and the Cloudflare kit typechecks", evidence);
  },
  redFixtures: [{ id: "github-generate-crashes", describe: "generate on GitHub dies with an abort", build: (fx) => cannedCrash(fx, ["generate"]) }],
});
