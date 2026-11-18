// py-sdk/C6 (buyer-first): import stays fast at real API size. The package is imported in a fresh
// interpreter of the host's own environment, three times, and the CPU seconds of the import itself are
// read; the largest module is counted in lines. The verdict names the API size it was measured at, so
// the merge and nightly tiers (OpenAI, Stripe) are where the "real size" half bites.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion } from "../../core/criterion.js";
import { writeFile } from "../../core/mutation.js";
import { listFiles } from "../../core/paths.js";
import type { EvidenceRef } from "../../core/types.js";
import { NO_EGRESS } from "./auth.js";
import { ref } from "./refs.js";
import { NO_ARGS, pyPackage, pyWorker, readText, runProbe } from "./support.js";

const IMPORT_BUDGET_S = 2;
const MODULE_BUDGET_LINES = 5_000;

export const c6 = defineCriterion({
  id: "py-sdk/C6",
  area: "py-sdk",
  version: 1,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("src/openai/_models.py", 150, "defer_build defaults to true"),
    ref.openai("src/openai/_client.py", 345, "resources are cached_property with local imports"),
    ref.azureGuide("docs/python/implementation.md", 526, "internal modules"),
  ],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    return pyPackage(ctx.subject) ? true : { na: "the manifest names no Python package" };
  },
  async run(ctx) {
    const pkg = pyPackage(ctx.subject)!;
    const worker = await pyWorker(ctx, { probes: { "probe:import": { kind: "importtime", module: pkg.module, importRoot: pkg.importRoot, runs: 3 } } }, { env: NO_EGRESS, manifestBindings: false });
    const { report, failure } = await runProbe(worker, "probe:import", NO_ARGS);
    if (!report?.ok) return ctx.unknown(`the import could not be timed: ${failure ?? String(report?.error ?? "").slice(0, 200)}`);
    const runs = report.runs as Array<[number, number]>;
    const cpu = Math.min(...runs.map(([seconds]) => seconds));
    const wall = Math.min(...runs.map(([, seconds]) => seconds));
    const modules = listFiles(pkg.dir).filter((file) => file.endsWith(".py"));
    const sizes = modules.map((file) => ({ file, lines: readFileSync(join(pkg.dir, file), "utf8").split("\n").length })).sort((a, b) => b.lines - a.lines);
    const largest = sizes[0];
    const ops = ctx.subject.manifest?.operations.length ?? 0;
    const evidence: EvidenceRef[] = [
      { kind: "timing", summary: `import ${pkg.module} (${ops} operations): ${cpu.toFixed(2)} s CPU, ${wall.toFixed(2)} s wall, best of ${runs.length}` },
      { kind: "file", summary: `${modules.length} modules; largest ${largest?.file ?? "none"} with ${largest?.lines ?? 0} lines` },
    ];
    if (cpu > IMPORT_BUDGET_S) return ctx.fail(`import ${pkg.module} takes ${cpu.toFixed(2)} s of CPU at ${ops} operations (budget ${IMPORT_BUDGET_S} s)`, evidence);
    if (largest && largest.lines > MODULE_BUDGET_LINES) return ctx.partial(`import takes ${cpu.toFixed(2)} s at ${ops} operations, but ${largest.file} has ${largest.lines} lines (about ${MODULE_BUDGET_LINES} is the budget)`, evidence);
    return ctx.pass(`import takes ${cpu.toFixed(2)} s CPU at ${ops} operations; the largest module has ${largest?.lines ?? 0} lines`, evidence);
  },
  redFixtures: [
    {
      id: "slow-import",
      describe: "the package burns 2.5 s of CPU on import",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const init = readText(join(base.root, "src/harbor/__init__.py")) ?? "";
        const burn = "\n\n# bench red fixture: a slow import\nimport time as _bench_time\n_bench_started = _bench_time.process_time()\nwhile _bench_time.process_time() - _bench_started < 2.5:\n    pass\n";
        return fx.mutate(base, writeFile("src/harbor/__init__.py", init + burn, "burn CPU on import"));
      },
    },
  ],
});
