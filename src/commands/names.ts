import { surfaceContractOf } from "../client/manifest.js";
import { planClient } from "../client/plan.js";
import { buildNamesReport, formatNamesReport } from "../client/names/report.js";
import { graphOfView } from "../graph/legacy.js";
import { arg } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { commandGeneration, projectOf, sources, specFrom, userOut } from "./shared.js";
import { exitAfterOutput } from "./exit.js";

/**
 * `lockstep names`: every operation's canonical name and its spelling on all six targets, planned with the
 * inputs `lockstep generate` resolves. With --out (or generate.out) the kit's lock pins them, so pinned names show
 * as pinned; --fresh plans as a new kit would. --json prints the report's api, version, style and summary
 * (rule counts and the fallback names --strict refuses) with `operations`, the `operations[].names` part of the
 * kit's surface-contract.json; --why adds each operation's rule and decision trace. --strict exits 1 on a
 * fallback name with either output.
 */
export async function run({ argv }: CommandContext): Promise<void> {
  const project = projectOf(argv);
  const file = specFrom(argv, project);
  const specText = sources.read(file);
  const outFlag = arg("--out", argv);
  const out = outFlag ? userOut(outFlag) : argv.includes("--fresh") ? undefined : project?.generateOut;
  const { inputs, view } = commandGeneration(argv, project, out, file, specText);
  const lock = argv.includes("--fresh") ? undefined : inputs.lock;
  const report = buildNamesReport(view, { config: inputs.client, ...(lock ? { lockfile: lock } : {}) });
  const why = argv.includes("--why");
  if (argv.includes("--json")) {
    const model = planClient(graphOfView(view), inputs.client, lock);
    const rows = new Map(report.rows.map((row) => [`${row.httpMethod} ${row.path}`, row]));
    const operations = surfaceContractOf(model).operations.map(({ key, operationId, canonical, names }) => {
      const row = why ? rows.get(key) : undefined;
      return { key, ...(operationId !== undefined ? { operationId } : {}), canonical, names, ...(row ? { rule: row.rule, why: row.why } : {}) };
    });
    const { api, version, style, summary } = report;
    process.stdout.write(`${JSON.stringify({ api, version, style, summary, operations }, null, 2)}\n`);
  } else {
    const format = argv.includes("--md") ? "markdown" : "text";
    process.stdout.write(formatNamesReport(report, { format, why }));
  }
  if (argv.includes("--strict") && report.summary.fallbacks.length) return exitAfterOutput(1);
}
