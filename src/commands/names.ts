import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LOCKFILE_NAME, parseLockfile } from "../lockfile.js";
import { buildNamesReport, formatNamesReport } from "../client/names/report.js";
import { arg } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { loadProjectApi, projectOf, userOut } from "./shared.js";
import { exitAfterOutput } from "./exit.js";

export async function run({ argv }: CommandContext): Promise<void> {
  const project = projectOf(argv);
  const ir = loadProjectApi(argv);
  // With --out (or generate.out), the report reads the kit's lockfile and so
  // shows the names that kit keeps, pins included.
  const out = arg("--out", argv) ?? (argv.includes("--fresh") ? undefined : project?.generateOut);
  const lockPath = out ? join(userOut(out), LOCKFILE_NAME) : undefined;
  const lockfile = lockPath && existsSync(lockPath) ? parseLockfile(JSON.parse(readFileSync(lockPath, "utf8"))) : undefined;
  const report = buildNamesReport(ir, { naming: project?.naming, lockfile });
  const format = argv.includes("--json") ? "json" : argv.includes("--md") ? "markdown" : "text";
  process.stdout.write(formatNamesReport(report, { format, why: argv.includes("--why") }));
  if (argv.includes("--strict") && report.summary.fallbacks.length) return exitAfterOutput(1);
}
