import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { formatVerify, formatVerifyMarkdown, verifyExitCode, verifyKit } from "../kit/verify.js";
import { invocationCwd } from "../project.js";
import { arg, positionals } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { generateOutOf, mcpModeOf, projectOf, specFrom, userOut } from "./shared.js";

/** Flags of verify that the regenerate command does not take. */
const VERIFY_ONLY = new Set(["--json", "--strict"]);
const VERIFY_ONLY_VALUE = new Set(["--report"]);

/**
 * The drift gate (design-pr8 3.9): the committed kit against its record, and the record against a fresh
 * generation. Exit 0 clean, custom or a generator upgrade; 1 drift (or a generator upgrade with --strict);
 * 2 no usable record.
 */
export async function run(context: CommandContext): Promise<void> {
  // --kit names the kit folder, as --out does. It is not in the global value-flag table, so it is taken out
  // before the spec is read from the positionals.
  const kitAt = context.argv.indexOf("--kit");
  const kitFlag = kitAt >= 0 ? context.argv[kitAt + 1] : undefined;
  if (kitAt >= 0 && (kitFlag === undefined || kitFlag.startsWith("--"))) throw new Error("--kit needs the kit folder");
  const argv = kitAt >= 0 ? [...context.argv.slice(0, kitAt), ...context.argv.slice(kitAt + 2)] : context.argv;
  const project = projectOf(argv);
  const named = positionals(argv)[0];
  const file = specFrom(argv, project);
  if (!existsSync(file)) {
    throw new Error(`${file} not found. Set api.spec in lockstep.yaml or pass the OpenAPI or GraphQL path.`);
  }
  const strict = argv.includes("--strict");
  const repeat: string[] = [];
  const quote = (value: string): string => (/^[A-Za-z0-9._/@:+=-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`);
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i] ?? "";
    if (VERIFY_ONLY.has(value)) continue;
    if (VERIFY_ONLY_VALUE.has(value)) { i += 1; continue; }
    repeat.push(quote(value));
  }
  // generate names the kit folder with --out.
  if (kitFlag) repeat.push("--out", quote(kitFlag));
  const report = verifyKit({
    kitDir: kitFlag ? userOut(kitFlag) : generateOutOf(argv, project),
    cwd: invocationCwd(),
    strict,
    project: project ?? null,
    // A spec named on the command line names itself; without one the project's spec is the input (as generate reads it).
    ...(named ? { specOverride: file } : {}),
    mcpMode: mcpModeOf(argv, project),
    sanitizeIds: !argv.includes("--no-sanitize"),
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
  process.exitCode = verifyExitCode(report, strict);
}
