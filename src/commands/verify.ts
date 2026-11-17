import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { invocationCwd } from "../project.js";
import { formatVerify, formatVerifyMarkdown, verifyExitCode, verifyKit } from "../verify.js";
import { arg } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { generateOutOf, graphqlProjectName, mcpModeOf, projectOf, specFrom, userOut } from "./shared.js";

/** The drift gate: regenerate in memory and compare with the committed kit. */
export async function run({ argv }: CommandContext): Promise<void> {
  const project = projectOf(argv);
  const file = specFrom(argv, project);
  if (!existsSync(file)) {
    throw new Error(`${file} not found. Set api.spec in lockstep.yaml or pass the OpenAPI or GraphQL path.`);
  }
  const repeat: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i] ?? "";
    if (value === "--json") continue;
    if (value === "--report") { i += 1; continue; }
    repeat.push(/^[A-Za-z0-9._/@:+=-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`);
  }
  const report = verifyKit({
    spec: file,
    out: generateOutOf(argv, project),
    project,
    graphqlName: graphqlProjectName(argv, project),
    mcpMode: mcpModeOf(argv, project),
    sanitizeIds: !argv.includes("--no-sanitize"),
    cwd: invocationCwd(),
    generateCommand: ["lockstep generate", ...repeat].join(" "),
  });
  const reportDir = arg("--report", argv);
  if (reportDir) {
    const dir = userOut(reportDir);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "verify.json"), `${JSON.stringify(report, null, 2)}\n`);
    writeFileSync(join(dir, "verify.md"), formatVerifyMarkdown(report));
  }
  process.stdout.write(argv.includes("--json") ? `${JSON.stringify(report, null, 2)}\n` : formatVerify(report));
  process.exitCode = verifyExitCode(report);
}
