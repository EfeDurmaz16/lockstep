// architecture AR-04, AR-05, AR-06 (owner PR 1): one kernel, nothing of bench or the lab in what
// ships, and a small table-driven CLI entry that loads little to print its version.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion } from "../../core/criterion.js";
import { kernelLint, LAB_FILES } from "../../core/lint.js";
import { runProcess } from "../../core/proc.js";
import type { EvidenceRef } from "../../core/types.js";
import { registryRows } from "../registry-rows.js";
import { fakeTree, filler, sourceFiles } from "./support.js";

const TOOL = ["tool", "fixture"] as const;

export const ar04 = defineCriterion({
  id: "architecture/AR-04",
  area: "architecture",
  version: 1,
  owner: 1,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const lint = kernelLint(ctx.subject.root);
    const oneKernel = lint.problems.filter((problem) => problem.rule === "one-kernel" || problem.rule === "debt-stale");
    const debtPath = join(ctx.subject.root, "bench", "data", "kernel-debt.json");
    const debt = existsSync(debtPath) ? (JSON.parse(readFileSync(debtPath, "utf8")) as { pr1Count: number; entries: unknown[] }) : { pr1Count: 0, entries: [] };
    const evidence: EvidenceRef[] = [{ kind: "finding", summary: `one-kernel and debt-stale problems: ${oneKernel.length}; kernel-debt entries: ${debt.entries.length} (PR 1 left ${debt.pr1Count})`, data: oneKernel.slice(0, 10) }];
    if (oneKernel.length) return ctx.fail(`a second kernel definition or a stale debt entry: ${oneKernel[0]!.message}`, evidence);
    if (debt.entries.length > debt.pr1Count) return ctx.fail(`the kernel-debt list grew to ${debt.entries.length} (PR 1 left ${debt.pr1Count})`, evidence);
    if (debt.entries.length > 0) return ctx.partial(`one of each kernel module; ${debt.entries.length} listed duplicates remain with owner PRs`, evidence);
    return ctx.pass("one of each kernel module and an empty kernel-debt list", evidence);
  },
  redFixtures: [
    {
      id: "second-finding-type",
      describe: "a second Finding type outside src/findings",
      build: (fx) =>
        fakeTree(fx, "tree", {
          "src/findings/types.ts": "export interface Finding { code: string }\n",
          "src/report.ts": "export interface Finding { title: string }\n",
          "src/cli.ts": "export {};\n",
        }),
    },
  ],
});

export const ar05 = defineCriterion({
  id: "architecture/AR-05",
  area: "architecture",
  version: 1,
  owner: 1,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const root = ctx.subject.root;
    const evidence: EvidenceRef[] = [];
    const importers = sourceFiles(root).filter((file) => /(?:from|import)\s*\(?\s*"(?:\.\.\/)+bench\//.test(file.text));
    evidence.push({ kind: "file", summary: `src files importing bench/: ${importers.length}${importers.length ? ` (${importers.slice(0, 3).map((file) => file.path).join(", ")})` : ""}` });
    const dist = join(root, "dist", "src");
    const lab = existsSync(dist) ? LAB_FILES.filter((name) => existsSync(join(dist, `${name}.js`))) : undefined;
    evidence.push({ kind: "file", summary: lab === undefined ? "dist/src is not built" : `lab files in dist/src: ${lab.length}${lab.length ? ` (${lab.slice(0, 4).join(", ")})` : ""}` });
    let packed: string[] | undefined;
    let packNote = "";
    if (existsSync(join(root, "package.json"))) {
      const pack = await runProcess("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: root, timeoutMs: 120_000, env: { npm_config_cache: join(ctx.scratch, "npm-cache"), npm_config_update_notifier: "false" } });
      try {
        const parsed = JSON.parse(pack.stdout) as Array<{ files: Array<{ path: string }> }>;
        packed = parsed[0]!.files.map((file) => file.path);
      } catch {
        packNote = `npm pack --dry-run did not answer JSON (exit ${pack.exit}): ${pack.stderr.trim().split("\n").at(-1) ?? ""}`;
      }
    }
    const benchPacked = packed?.filter((path) => path.startsWith("bench/")) ?? [];
    evidence.push({ kind: "exit", summary: packed ? `npm pack --dry-run lists ${packed.length} files, ${benchPacked.length} under bench/` : packNote || "no package.json" });
    if (importers.length) return ctx.fail(`${importers.length} src files import bench/: ${importers[0]!.path}`, evidence);
    if (lab?.length) return ctx.fail(`dist/src holds lab files: ${lab.slice(0, 4).join(", ")}`, evidence);
    if (benchPacked.length) return ctx.fail(`the npm tarball ships bench files: ${benchPacked.slice(0, 3).join(", ")}`, evidence);
    if (lab === undefined || !packed) return ctx.unknown(`could not check everything: ${lab === undefined ? "dist/src is not built" : packNote || "no package.json"}`, evidence);
    return ctx.pass("no src file imports bench, dist/src holds no lab file, the tarball ships no bench path", evidence);
  },
  redFixtures: [
    {
      id: "src-imports-bench",
      describe: "a src file imports bench code",
      build: (fx) =>
        fakeTree(fx, "tree", {
          "package.json": JSON.stringify({ name: "fixture", version: "0.0.0", files: ["src"] }),
          "src/cli.ts": 'import { run } from "../bench/core/runner.js";\nvoid run;\n',
          "bench/core/runner.ts": "export const run = 1;\n",
        }),
    },
  ],
});

const HOOK = `import { registerHooks } from "node:module";
const seen = new Set();
registerHooks({ load(url, context, nextLoad) { if (url.includes("/dist/src/")) seen.add(url); return nextLoad(url, context); } });
process.on("exit", () => { process.stderr.write("\\nBENCH_MODULES " + seen.size + "\\n"); });
`;

export const ar06 = defineCriterion({
  id: "architecture/AR-06",
  area: "architecture",
  version: 1,
  owner: 1,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const root = ctx.subject.root;
    const evidence: EvidenceRef[] = [];
    const cliPath = join(root, "src", "cli.ts");
    if (!existsSync(cliPath)) return ctx.fail("src/cli.ts does not exist");
    const cliLines = readFileSync(cliPath, "utf8").split("\n").length - 1;
    evidence.push({ kind: "file", summary: `src/cli.ts: ${cliLines} lines` });
    const table = join(root, "src", "commands", "index.ts");
    const rows = (registryRows(root) ?? []).map((row) => row.line);
    const eager = rows.filter((line) => !/load:\s*lazy\(\(\)\s*=>\s*import\(/.test(line) && !/load:\s*\(\)\s*=>\s*import\(/.test(line));
    const staticImports = existsSync(table) ? [...readFileSync(table, "utf8").matchAll(/^import\s+(?!type\b)[^;]*from\s+"\.\/(?!registry)[^"]+"/gm)].length : 0;
    evidence.push({ kind: "file", summary: `registry: ${rows.length} rows, ${eager.length} without a lazy import, ${staticImports} value imports of command modules` });
    let modules: number | undefined;
    if (ctx.subject.lockstepCli) {
      const hook = join(ctx.scratch, "count-modules.mjs");
      writeFileSync(hook, HOOK);
      const run = await runProcess(process.execPath, ["--import", hook, ctx.subject.lockstepCli, "--version"], { cwd: ctx.scratch, timeoutMs: 30_000 });
      const match = /BENCH_MODULES (\d+)/.exec(run.stderr);
      modules = match ? Number(match[1]) : undefined;
      evidence.push({ kind: "exit", summary: `lockstep --version: exit ${run.exit}, ${modules ?? "?"} dist/src modules loaded` });
    }
    if (cliLines > 200) return ctx.fail(`src/cli.ts has ${cliLines} lines (at most 200)`, evidence);
    if (rows.length === 0) return ctx.fail("no command registry rows in src/commands/index.ts", evidence);
    if (eager.length || staticImports) return ctx.fail(`${eager.length + staticImports} commands are not lazy registry rows`, evidence);
    if (modules === undefined) return ctx.unknown("could not count the modules lockstep --version loads", evidence);
    if (modules > 12) return ctx.fail(`lockstep --version loads ${modules} dist/src modules (at most 12)`, evidence);
    return ctx.pass(`src/cli.ts has ${cliLines} lines, ${rows.length} lazy registry rows, --version loads ${modules} modules`, evidence);
  },
  redFixtures: [
    {
      id: "fat-cli",
      describe: "src/cli.ts is 250 lines",
      build: (fx) => fakeTree(fx, "tree", { "src/cli.ts": filler(250), "src/commands/index.ts": '  { name: "x", group: "provider", load: lazy(() => import("./x.js")) },\n' }),
    },
  ],
});
