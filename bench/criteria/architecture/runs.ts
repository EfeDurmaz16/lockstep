// architecture AR-02 and AR-13. AR-02 reads the perf A/B bench perf records (unknown until it
// exists). AR-13 runs the commands a stage run makes the build under test run (inspect, generate,
// verify, check on Harbor) in a private TMPDIR and counts what they leave there.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { repoRoot } from "../../core/paths.js";
import { runProcess } from "../../core/proc.js";
import type { EvidenceRef } from "../../core/types.js";
import { fakeBuild } from "../security/support.js";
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

/** The commands of the stage tier's journey J01: what a stage run makes the build under test do. */
const STAGE_COMMANDS: ReadonlyArray<{ args: (spec: string, kit: string) => string[]; cwd: "work" | "kit" }> = [
  { args: (spec) => ["inspect", spec], cwd: "work" },
  { args: (spec, kit) => ["generate", spec, "--out", kit], cwd: "work" },
  { args: () => ["verify"], cwd: "kit" },
  { args: (spec) => ["check", spec], cwd: "work" },
];

export const ar13 = defineCriterion({
  id: "architecture/AR-13",
  area: "architecture",
  // v2 (F1): v1 read the previous stage run's census of the shared system temp dir, so it judged the
  // run before, and other processes and other criteria (CS-07's check) moved it between runs.
  version: 2,
  owner: 5,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["tool"],
  exemplarRefs: [],
  applies: (ctx) => (ctx.subject.lockstepCli ? true : { na: "the subject has no Lockstep build to run" }),
  async run(ctx) {
    const cli = ctx.subject.lockstepCli!;
    const tmp = join(ctx.scratch, "tmp");
    const work = join(ctx.scratch, "work");
    const kit = join(ctx.scratch, "kit");
    for (const dir of [tmp, work]) mkdirSync(dir, { recursive: true });
    const spec = join(work, "openapi.yaml");
    copyFileSync(join(repoRoot(), "examples", "harbor", "openapi.yaml"), spec);
    const evidence: EvidenceRef[] = [];
    for (const command of STAGE_COMMANDS) {
      const args = command.args(spec, kit);
      const cwd = command.cwd === "kit" ? kit : work;
      if (!existsSync(cwd)) mkdirSync(cwd, { recursive: true });
      const run = await runProcess(process.execPath, [cli, ...args], { cwd, env: { TMPDIR: tmp, TMP: tmp, TEMP: tmp }, timeoutMs: 120_000 });
      evidence.push({ kind: "exit", summary: `lockstep ${args[0]} exited ${run.exit}` });
    }
    const left = readdirSync(tmp).sort();
    evidence.push({ kind: "file", summary: `${left.length} entries left in the private TMPDIR${left.length ? `: ${left.slice(0, 5).join(", ")}` : ""}` });
    if (left.length) return ctx.fail(`inspect, generate, verify and check on Harbor left ${left.length} entries in TMPDIR (${left.slice(0, 3).join(", ")})`, evidence);
    return ctx.pass("inspect, generate, verify and check on Harbor leave nothing in TMPDIR", evidence);
  },
  redFixtures: [
    {
      id: "check-leaves-scratch",
      describe: "a build whose check leaves its scratch dir in TMPDIR",
      build: (fx) =>
        fakeBuild(
          fx,
          "leaky",
          `import { mkdtempSync } from "node:fs"; import { join } from "node:path"; import { tmpdir } from "node:os";\nif (process.argv[2] === "check") mkdtempSync(join(tmpdir(), "lockstep-check-"));\nconsole.log("ok");\n`,
        ),
    },
  ],
});
