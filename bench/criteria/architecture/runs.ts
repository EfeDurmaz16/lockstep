// architecture AR-02 and AR-13: rows read from results other bench commands record (the perf A/B of
// B4, the temp-dir census of the last stage run). Unknown until that result exists.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import type { EvidenceRef } from "../../core/types.js";
import { fakeTree } from "./support.js";

const TOOL = ["tool", "fixture"] as const;

/** A recorded result: under the fixture root for a fixture, else under the bench cache. */
function recorded<T>(ctx: RunContext, file: string): T | undefined {
  const path = ctx.subject.kind === "fixture" ? join(ctx.subject.root, file) : join(ctx.cacheDir, file);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : undefined;
}

interface PerfRow {
  budget: string;
  headVsAnchor?: { ratio: number; within: boolean };
}
const PERF_SPECS = ["petstore", "polar", "github"];

export const ar02 = defineCriterion({
  id: "architecture/AR-02",
  area: "architecture",
  version: 1,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "merge",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const perf = recorded<PerfRow[]>(ctx, "last-perf.json");
    if (!perf) return ctx.unknown("no perf result recorded yet (bench perf writes last-perf.json)");
    const rows = PERF_SPECS.map((spec) => perf.find((row) => row.budget === `generate-${spec}`));
    const evidence: EvidenceRef[] = rows.map((row, index) => ({ kind: "timing", summary: `generate ${PERF_SPECS[index]}: ${row?.headVsAnchor ? `${row.headVsAnchor.ratio.toFixed(2)}x anchor fa44b9b` : "not measured"}` }));
    if (rows.some((row) => !row?.headVsAnchor)) return ctx.unknown("not every generate budget has an anchor comparison", evidence);
    const slow = rows.filter((row) => row!.headVsAnchor!.ratio > 1.15);
    if (slow.length) return ctx.fail(`generate is above 1.15x anchor on ${slow.map((row) => row!.budget).join(", ")}`, evidence);
    return ctx.pass("generate is within 1.15x anchor fa44b9b on petstore, Polar and GitHub", evidence);
  },
  redFixtures: [
    {
      id: "generate-1.5x",
      describe: "generate on GitHub runs at 1.5x the anchor",
      build: (fx) =>
        fakeTree(fx, "tree", {
          "last-perf.json": JSON.stringify(PERF_SPECS.map((spec) => ({ budget: `generate-${spec}`, headVsAnchor: { ratio: spec === "github" ? 1.5 : 1.0, within: spec !== "github" } }))),
        }),
    },
  ],
});

/** Temp entries a Lockstep or bench run leaves behind; other processes' files are not counted. */
const OURS = /lockstep|wirekit|bench|surface-manifest/i;

export const ar13 = defineCriterion({
  id: "architecture/AR-13",
  area: "architecture",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const last = recorded<{ tmpLeftovers?: string[]; wallMs?: number }>(ctx, "last-run-stage.json");
    if (!last?.tmpLeftovers) return ctx.unknown("no stage-tier run recorded yet (the census is taken by the stage run itself; run it twice)");
    const ours = last.tmpLeftovers.filter((name) => OURS.test(name));
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `the last stage run left ${last.tmpLeftovers.length} new temp entries, ${ours.length} from Lockstep or bench${ours.length ? ` (${ours.slice(0, 5).join(", ")})` : ""}` }];
    if (ours.length) return ctx.fail(`the stage run left ${ours.length} Lockstep or bench entries in the temp dir`, evidence);
    return ctx.pass("the last stage run left no Lockstep or bench entry in the temp dir", evidence);
  },
  redFixtures: [
    {
      id: "wirekit-leftover",
      describe: "a stage run left a wirekit scratch dir in the temp dir",
      build: (fx) => fakeTree(fx, "tree", { "last-run-stage.json": JSON.stringify({ tmpLeftovers: ["wirekit-a1b2c3", "unrelated.sock"] }) }),
    },
  ],
});
