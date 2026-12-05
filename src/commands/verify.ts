import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { formatVerify, formatVerifyMarkdown, verifyExitCode, verifyKit } from "../kit/verify.js";
import { comparePublished, formatPublishedCompare, PublishedUnavailable } from "../publish.js";
import { findProject, invocationCwd } from "../project.js";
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
/** argv without the named value flags, and their values. A flag given without a value is an error. */
function takeValueFlags(argv: readonly string[], names: readonly string[]): { argv: string[]; values: Map<string, string> } {
  const out: string[] = [];
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index] ?? "";
    const name = names.find((flag) => item === flag || item.startsWith(`${flag}=`));
    if (!name) {
      out.push(item);
      continue;
    }
    const value = item.includes("=") ? item.slice(name.length + 1) : argv[(index += 1)];
    if (value === undefined || value === "" || value.startsWith("--")) throw new Error(`${name} needs a value`);
    values.set(name, value);
  }
  return { argv: out, values };
}

/**
 * verify --published npm|pypi [--registry <url>]: what the registry serves for the kit's version against what the kit
 * builds, file by file (design-pr8 2.13, DM-10). Exit 0 the same, 1 a file differs, 2 nothing to compare.
 */
async function runPublished(context: CommandContext, kitDir: string, registry: string, registryUrl: string | undefined, json: boolean): Promise<number> {
  if (registry !== "npm" && registry !== "pypi") throw new Error(`--published ${registry}: expected npm or pypi`);
  try {
    const compare = await comparePublished(kitDir, registry, context.runtime, registryUrl ? { registryUrl } : {});
    const state = compare.differs.length ? "drift" : "clean";
    context.stdout.write(json ? `${JSON.stringify({ format: 2, mode: "published", ok: state === "clean", state, ...compare }, null, 2)}\n` : formatPublishedCompare(compare));
    return compare.differs.length ? 1 : 0;
  } catch (error) {
    if (!(error instanceof PublishedUnavailable)) throw error;
    context.stderr.write(`verify --published ${registry}: cannot compare: ${error.message}\n`);
    return 2;
  }
}

/** The spec copy a kit stores (kit/generate.ts writes one of these). */
const STORED_SPECS = ["openapi.yaml", "schema.graphql"] as const;

export async function run(context: CommandContext): Promise<number | void> {
  // --kit names the kit folder, as --out does. It is not in the global value-flag table, so it is taken out
  // before the spec is read from the positionals.
  const kitAt = context.argv.indexOf("--kit");
  const kitFlag = kitAt >= 0 ? context.argv[kitAt + 1] : undefined;
  if (kitAt >= 0 && (kitFlag === undefined || kitFlag.startsWith("--"))) throw new Error("--kit needs the kit folder");
  const withoutKit = kitAt >= 0 ? [...context.argv.slice(0, kitAt), ...context.argv.slice(kitAt + 2)] : context.argv;
  // --published and --registry take values that the global positional parser does not know, so they are taken out first.
  const { argv, values } = takeValueFlags(withoutKit, ["--published", "--registry"]);
  if (values.has("--published")) {
    const project = projectOf(argv);
    return runPublished(context, kitFlag ? userOut(kitFlag) : generateOutOf(argv, project), values.get("--published") ?? "", values.get("--registry"), argv.includes("--json"));
  }
  if (values.has("--registry")) throw new Error("--registry is read only with --published npm|pypi");
  // --kit checks that kit against its own lockstep.yaml and stored spec, never against the project of the folder
  // verify runs in (that would call the whole kit drifted against another API). --config still wins.
  const kitDir = kitFlag ? userOut(kitFlag) : undefined;
  const ownConfig = kitDir && !arg("--config", argv) ? findProject(kitDir) : undefined;
  const ownSpec = kitDir && !arg("--config", argv) && !ownConfig?.spec ? STORED_SPECS.map((name) => join(kitDir, name)).find((path) => existsSync(path)) : undefined;
  const project = kitDir && !arg("--config", argv) ? ownConfig : projectOf(argv);
  const named = positionals(argv)[0];
  const file = named || !ownSpec ? specFrom(argv, project) : ownSpec;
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
  // generate names the kit folder with --out, and the kit's own project or stored spec, as verify read them.
  if (kitFlag) {
    if (ownConfig?.path) repeat.push("--config", quote(join(kitFlag, basename(ownConfig.path))));
    else if (ownSpec && !named) repeat.push(quote(join(kitFlag, basename(ownSpec))));
    repeat.push("--out", quote(kitFlag));
  }
  const report = verifyKit({
    kitDir: kitDir ?? generateOutOf(argv, project),
    cwd: kitDir && !arg("--config", argv) ? kitDir : invocationCwd(),
    strict,
    project: project ?? null,
    // A spec named on the command line names itself; without one the project's spec is the input (as generate reads it).
    ...(named || ownSpec ? { specOverride: file } : {}),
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
