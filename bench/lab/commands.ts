// The lab instruments that used to be lockstep commands, moved here from src/cli.ts unchanged in
// behavior. They stay out of the shipped package: `pnpm bench lab <command> [args]`. Each later PR
// ports or deletes the ones it owns (design-pr1.md section 5.3).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { arg, argsAll, positionals, rejectUnknownFlags } from "../../src/commands/flags.js";
import { fetchRemoteDocsFor, loadOpenApi, loadProjectApi, mcpServerOf, prefetchSpecs, projectOf, specFrom, userFile } from "../../src/commands/shared.js";
import { canonicalJson } from "../../src/corpus-registry.js";
import { parseOpenApi } from "./compat.js";
import { polarToken } from "./polar-token.js";
import { LAB_HELP } from "./help.js";

export interface LabCommand {
  name: string;
  /** One usage line for `bench lab help`. */
  usage: string;
  run(argv: string[]): Promise<void>;
}

function labUsage(name: string): never {
  process.stderr.write(LAB_HELP[name] ?? `pnpm bench lab ${name}\n`);
  process.exit(2);
}

export const LAB_COMMANDS: readonly LabCommand[] = [
  {
    name: "campaign",
    usage: "campaign [--sanitize] [--limit N]",
    async run(argv) {
      const { formatSummary, runCampaign } = await import("./campaign.js");
      const limitRaw = arg("--limit", argv);
      const summary = await runCampaign({ root: process.cwd(), sanitizeIds: argv.includes("--sanitize"), limit: limitRaw ? Number(limitRaw) : undefined });
      process.stdout.write(formatSummary(summary));
    },
  },
  {
    name: "generation-lab",
    usage: "generation-lab [--limit N] [--only id] [--skip-runtime] [--claims-max-ops N]",
    async run(argv) {
      const { formatLabSummary, runGenerationLab } = await import("./generation-lab.js");
      const limitRaw = arg("--limit", argv);
      const claimsMaxRaw = arg("--claims-max-ops", argv);
      const summary = await runGenerationLab({
        root: process.cwd(),
        limit: limitRaw ? Number(limitRaw) : undefined,
        only: argsAll("--only", argv),
        skipRuntime: argv.includes("--skip-runtime"),
        claimsMaxOps: claimsMaxRaw ? Number(claimsMaxRaw) : undefined,
      });
      process.stdout.write(formatLabSummary(summary));
    },
  },
  {
    name: "learning-score",
    usage: "learning-score <campaign.json> --evidence file --validator file --blind-bundle dir",
    async run(argv) {
      const { learningScoreExitCode, scoreLearningCampaign } = await import("./learning-ledger.js");
      const { strictFlagValue } = await import("../../src/commands/flags.js");
      const campaignPath = positionals(argv)[0];
      const evidencePath = strictFlagValue("--evidence", argv);
      const validatorPath = strictFlagValue("--validator", argv);
      const blindBundleRoot = strictFlagValue("--blind-bundle", argv);
      if (!campaignPath || !evidencePath || !validatorPath || !blindBundleRoot) labUsage("learning-score");
      const parseJson = (path: string): unknown => JSON.parse(readFileSync(resolve(path), "utf8"));
      const report = scoreLearningCampaign(parseJson(campaignPath), parseJson(evidencePath), parseJson(validatorPath), {
        sourceRoot: resolve(strictFlagValue("--source-root", argv) ?? process.cwd()),
        blindBundleRoot: resolve(blindBundleRoot),
      });
      process.stdout.write(`${canonicalJson(report)}\n`);
      process.exit(learningScoreExitCode(report));
    },
  },
  {
    name: "kit-benchmark",
    usage: "kit-benchmark",
    async run() {
      const { formatBenchmark, runKitBenchmark } = await import("./kit-benchmark.js");
      const result = await runKitBenchmark();
      process.stdout.write(formatBenchmark(result.pairs, result.panel));
      process.stdout.write(`${result.path}\n`);
    },
  },
  {
    name: "kit-panel",
    usage: "kit-panel [--dir experiments/benchmark/k14]",
    async run(argv) {
      const { formatK14Report, runK14Prepare } = await import("./kit-panel.js");
      const result = await runK14Prepare({ dir: arg("--dir", argv) });
      process.stdout.write(formatK14Report({ pairs: result.pairs, panel: [] }));
      process.stdout.write(`${result.panelPath}\n`);
    },
  },
  {
    name: "docs-run",
    usage: "docs-run",
    async run() {
      // src/docs-run.ts is product code (claim 4 of check); this is only the old lab entry point.
      const { formatDocsRun, runDocsSuite } = await import("../../src/docs-run.js");
      const result = await runDocsSuite();
      for (const report of result.reports) process.stdout.write(formatDocsRun(report));
      process.stdout.write(`${result.path}\n`);
      process.exit(result.ok ? 0 : 1);
    },
  },
  {
    name: "compare-raw",
    usage: "compare-raw --lang ts|py [--spec file] [--out dir]",
    async run(argv) {
      const { writeCompareRaw } = await import("./compare-raw.js");
      const lang = (arg("--lang", argv) ?? "ts") as "ts" | "py";
      if (lang !== "ts" && lang !== "py") labUsage("compare-raw");
      const spec = specFrom(argv, projectOf(argv));
      const ir = loadOpenApi(spec);
      const out = resolve(arg("--out", argv) ?? `experiments/compare/raw-${lang}/${ir.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`);
      writeCompareRaw(out, ir, lang);
      process.stdout.write(`${out}\n`);
    },
  },
  {
    name: "compare-b",
    usage: "compare-b [--out dir] [--no-generator] [--spec id] [--opponent id] [--k10]",
    async run(argv) {
      const { formatCompareB, runCompareB } = await import("./compare-b.js");
      const out = resolve(arg("--out", argv) ?? "experiments/compare/b");
      const specs = argsAll("--spec", argv);
      const opponents = argsAll("--opponent", argv) as import("./compare-spec.js").CompareOpponentId[];
      const report = await runCompareB({
        root: process.cwd(),
        out,
        docker: !argv.includes("--no-docker"),
        k10: argv.includes("--k10"),
        specs: specs.length ? specs : undefined,
        opponents: opponents.length ? opponents : undefined,
      });
      process.stdout.write(formatCompareB(report));
      process.stdout.write(`${out}\n`);
    },
  },
  {
    name: "compare-fresh",
    usage: "compare-fresh [--out dir]",
    async run(argv) {
      const { formatCompareFresh, runCompareFresh, writeCompareFresh } = await import("./compare-fresh.js");
      const out = resolve(arg("--out", argv) ?? "experiments/compare/fresh");
      const report = await runCompareFresh({ root: process.cwd() });
      writeCompareFresh(process.cwd(), report, out);
      process.stdout.write(formatCompareFresh(report));
      process.stdout.write(`${out}\n`);
    },
  },
  {
    name: "compare-mech",
    usage: "compare-mech [--out dir] [--opponent id] [--no-generator] [--no-install]",
    async run(argv) {
      const { formatCompareMech, runCompareMech } = await import("./compare-mech.js");
      const out = resolve(arg("--out", argv) ?? "experiments/compare/mech");
      const opponents = argsAll("--opponent", argv) as import("./compare-spec.js").CompareOpponentId[];
      const report = await runCompareMech({
        root: process.cwd(),
        out,
        generator: !argv.includes("--no-generator") && !argv.includes("--no-docker"),
        install: !argv.includes("--no-install"),
        opponents: opponents.length ? opponents : undefined,
      });
      process.stdout.write(formatCompareMech(report));
      process.stdout.write(`${out}\n`);
    },
  },
  {
    name: "mcp-eval",
    usage: "mcp-eval [spec] [--mode tools|search|both] [--limit N] [--tasks file] [--json]",
    async run(argv) {
      const { formatMcpEval, mcpEvalOperationIds, parseEvalTasks, runMcpEval } = await import("./mcp-eval.js");
      const ir = loadProjectApi(argv);
      const project = projectOf(argv);
      const wanted = arg("--mode", argv) ?? "both";
      if (wanted !== "tools" && wanted !== "search" && wanted !== "both") {
        process.stderr.write(`--mode must be tools, search or both, got ${wanted}\n`);
        process.exit(2);
      }
      const limitRaw = arg("--limit", argv);
      const tasksFile = arg("--tasks", argv);
      const tasks = tasksFile ? parseEvalTasks(JSON.parse(readFileSync(userFile(tasksFile), "utf8")), mcpEvalOperationIds(ir, mcpServerOf(project))) : undefined;
      const reports = [];
      for (const mode of wanted === "both" ? (["tools", "search"] as const) : ([wanted] as const)) {
        reports.push(await runMcpEval(ir, { mode, config: mcpServerOf(project), limit: limitRaw ? Number(limitRaw) : undefined, ...(tasks ? { tasks } : {}) }));
      }
      process.stdout.write(argv.includes("--json") ? `${JSON.stringify(reports, null, 2)}\n` : formatMcpEval(reports));
      // Set the status and return: process.exit() can drop the tail of a piped report.
      process.exitCode = reports.every((report) => report.passed === report.tasks.length) ? 0 : 1;
    },
  },
  {
    name: "mcp-bakeoff",
    usage: "mcp-bakeoff",
    async run(argv) {
      const { formatMcpSession, runMcpBakeoff, runPolarSliceBakeoff } = await import("./mcp-bakeoff.js");
      const harbor = await runMcpBakeoff({ out: arg("--out", argv) });
      const polar = await runPolarSliceBakeoff();
      process.stdout.write(formatMcpSession(harbor));
      process.stdout.write(formatMcpSession(polar, "Polar-slice code-mode MCP session"));
      process.exit(harbor.completed === harbor.tasks && polar.completed === polar.tasks ? 0 : 1);
    },
  },
  {
    name: "incident-rules",
    usage: "incident-rules [--out dir]",
    async run() {
      const { formatIncidentRules, measureMi, scoreIncidentKit, writeIncidentReport } = await import("./incident-rules.js");
      const spec = resolve("examples/harbor/openapi.yaml");
      const ir = parseOpenApi("harbor", readFileSync(spec, "utf8"));
      const { verdicts } = scoreIncidentKit(ir);
      const mi = measureMi(verdicts);
      const written = writeIncidentReport(process.cwd(), ir);
      process.stdout.write(formatIncidentRules(verdicts, mi));
      process.stdout.write(`${written.path}\n`);
    },
  },
  {
    name: "dx-score",
    usage: "dx-score <dir> [--json] | dx-score --baseline [--out dir]",
    async run(argv) {
      const { formatDxScore, scoreDirectory, writeDxBaseline } = await import("./dx-score.js");
      if (argv.includes("--baseline")) {
        const result = writeDxBaseline(process.cwd());
        process.stdout.write(`dx-score baseline md=${result.md} me=${result.me}\n${result.path}\n`);
        return;
      }
      const dir = positionals(argv)[0];
      if (!dir) labUsage("dx-score");
      const report = scoreDirectory(resolve(dir), { house: argv.includes("--house") ? true : argv.includes("--no-house") ? false : undefined });
      process.stdout.write(argv.includes("--json") ? `${JSON.stringify(report, null, 2)}\n` : formatDxScore(report));
    },
  },
  {
    name: "ci-proof",
    usage: "ci-proof [--out dir]",
    async run(argv) {
      const { runCiProof, failing } = await import("./ci-proof.js");
      const result = await runCiProof(resolve(arg("--out", argv) ?? "experiments/ci"));
      process.stdout.write(`ci-proof: lie ${failing(result.lie).length} findings, pass ${failing(result.pass).length}\n`);
      process.exit(failing(result.lie).length > 0 && failing(result.pass).length === 0 ? 0 : 1);
    },
  },
  {
    name: "patrol",
    usage: "patrol [--date YYYY-MM-DD] [--out dir] [--only id]",
    async run(argv) {
      const { formatPatrol, PATROL_TARGETS, runPatrol } = await import("./patrol.js");
      const only = argsAll("--only", argv);
      const targets = only.length ? PATROL_TARGETS.filter((target) => only.includes(target.id)) : PATROL_TARGETS;
      const result = await runPatrol({ out: arg("--out", argv), date: arg("--date", argv), targets, token: arg("--token", argv) ?? polarToken() });
      process.stdout.write(formatPatrol(result.run, result.diff));
    },
  },
  {
    name: "types",
    usage: "types <file.d.ts|.pyi> --type Name --url <http-url>",
    async run(argv) {
      const { compareTypeToWire, formatTypeWire, parsePublishedTypes } = await import("./types-only.js");
      const file = positionals(argv)[0];
      const typeName = arg("--type", argv);
      const url = arg("--url", argv);
      if (!file || !typeName || !url) labUsage("types");
      if (!/^https?:\/\//i.test(url)) throw new Error("types --url must be http(s). GET only.");
      const types = parsePublishedTypes(readFileSync(resolve(file), "utf8"), file);
      const type = types.find((item) => item.name === typeName);
      if (!type) throw new Error(`type ${typeName} not found in ${file}`);
      const response = await fetch(url, { headers: { "user-agent": "lockstep/0.1" } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const findings = compareTypeToWire(type, await response.json());
      process.stdout.write(formatTypeWire(type, findings));
      process.exit(findings.length ? 1 : 0);
    },
  },
  {
    name: "drift",
    usage: "drift",
    async run() {
      const { runDriftLab } = await import("./drift.js");
      const report = await runDriftLab();
      process.stdout.write(`drift: ${report.mutations_detected}/${report.mutations_introduced} detected, ${report.mutations_missed} missed\n`);
      process.stdout.write(`${report.conclusion}\n`);
    },
  },
  {
    name: "polar-read",
    usage: "polar-read [--matrix] [--limit N] [--json]",
    async run(argv) {
      const { firstSafePolarRead, formatPolarMatrix, formatPolarProbe, polarReadMatrix } = await import("./polar-live.js");
      const limitRaw = arg("--limit", argv);
      const matrix = argv.includes("--matrix") || Boolean(limitRaw);
      const asJson = argv.includes("--json");
      if (!matrix) {
        const { probe } = await firstSafePolarRead();
        process.stdout.write(asJson ? `${JSON.stringify(probe)}\n` : formatPolarProbe(probe));
        process.exit(probe.ok ? 0 : 1);
      }
      const limit = limitRaw ? Number(limitRaw) : 5;
      const result = await polarReadMatrix(Number.isFinite(limit) ? limit : 5);
      process.stdout.write(asJson ? `${JSON.stringify(result)}\n` : formatPolarMatrix(result));
      const failed = [...result.lists, ...result.retrieves].some((probe) => !probe.ok);
      process.exit(failed ? 1 : 0);
    },
  },
  {
    name: "polar-compare",
    usage: "polar-compare [--limit N] [--json] [--python]",
    async run(argv) {
      const limitRaw = arg("--limit", argv);
      const limit = limitRaw ? Number(limitRaw) : 5;
      const asJson = argv.includes("--json");
      if (argv.includes("--python")) {
        const { comparePolarPython, formatPolarPythonCompare } = await import("./polar-python.js");
        const result = await comparePolarPython(Number.isFinite(limit) ? limit : 5);
        process.stdout.write(
          asJson
            ? `${JSON.stringify({ package: result.package, python: result.python, matched: result.matched, compared: result.compared, specLagFields: result.specLagFields, rows: result.rows })}\n`
            : formatPolarPythonCompare(result),
        );
        process.exit(result.compared > 0 && result.matched === result.compared ? 0 : 1);
      }
      const { comparePolarOfficial, formatPolarOfficialCompare } = await import("./polar-official.js");
      const result = await comparePolarOfficial(Number.isFinite(limit) ? limit : 5);
      process.stdout.write(asJson ? `${JSON.stringify({ package: result.package, matched: result.matched, compared: result.compared, rows: result.rows })}\n` : formatPolarOfficialCompare(result));
      process.exit(result.matched === result.compared ? 0 : 1);
    },
  },
];

export function formatLabHelp(topic?: string): string {
  if (topic) return LAB_HELP[topic] ?? `unknown lab command ${topic}\n`;
  return [
    "pnpm bench lab <command> [args]",
    "",
    "Lab instruments moved out of the lockstep CLI. Not shipped, not product commands.",
    "",
    ...LAB_COMMANDS.map((command) => `  ${command.usage}`),
    "",
    "pnpm bench lab help <command> explains one.",
    "",
  ].join("\n");
}

/** Runs one lab command. Flags are checked against the same sets the lockstep CLI used for them. */
export async function runLab(argv: readonly string[]): Promise<void> {
  const [name, ...rest] = argv;
  if (!name || name === "help" || name === "--help" || name === "-h") {
    process.stdout.write(formatLabHelp(rest.find((value) => !value.startsWith("-"))));
    return;
  }
  const command = LAB_COMMANDS.find((row) => row.name === name);
  if (!command) {
    process.stderr.write(`unknown lab command ${name}\n\n${formatLabHelp()}`);
    process.exit(2);
  }
  const args = [...rest];
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(formatLabHelp(name));
    return;
  }
  rejectUnknownFlags(name, args, `pnpm bench lab help ${name}`);
  await prefetchSpecs(name, args);
  if (args.includes("--fetch-refs")) await fetchRemoteDocsFor(args);
  await command.run(args);
}
