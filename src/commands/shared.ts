// Spec, project, stub and judgment helpers shared by the commands, moved unchanged from src/cli.ts.
// Finding and reading a spec lives in ./spec-load.ts and is exported again from here.
import { closeSync, existsSync, mkdirSync, openSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { McpMode } from "../kit/options.js";
import type { LoadedViews } from "../kit/generate.js";
import { inputsOf, resolveInputs, type GenerationInputs, type Invocation } from "../kit/inputs.js";
import { graphOfView, legacyApi, type LegacyMode } from "../graph/legacy.js";
import { writeGraph } from "../graph/serialize.js";
import type { ApiGraph } from "../graph/types.js";
import type { Digest } from "../source/document.js";
import type { RuntimeContext } from "../runtime/context.js";
import type { ApiIR } from "../ir.js";
import type { McpServerConfig } from "../mcp-server.js";
import type { SpecOverlay } from "../overlay.js";
import { invocationCwd, parseMcpMode, projectLoadOptions, resolveInvocationOut, resolveUserPath, type ProjectConfig } from "../project.js";
import { isSpecUrl } from "../spec-source.js";
import { formatCannotJudge, type Judgment } from "../exit-policy.js";
import { strictTypeErrors } from "../typecheck.js";
import { arg, positionals } from "./flags.js";
import { graphqlProjectName, parseApiSource, sources } from "./spec-load.js";

export * from "./spec-load.js";

/** graph.ndjson at `path`, one line at a time: the largest string written is one record. */
export function writeGraphFile(path: string, graph: ApiGraph): Digest {
  mkdirSync(dirname(path), { recursive: true });
  const fd = openSync(path, "w");
  try {
    return writeGraph(graph, { write: (line) => void writeSync(fd, line) });
  } finally {
    closeSync(fd);
  }
}

/** Print why a run could not judge, and return its exit code. */
export function reportJudgment(judgment: Judgment): number {
  if (judgment.cannotJudge) process.stderr.write(formatCannotJudge(judgment.cannotJudge));
  return judgment.exit;
}

export function userFile(file: string): string {
  return resolveUserPath(file, process.cwd(), invocationCwd());
}

export function userOut(file: string): string {
  return resolveInvocationOut(file, process.cwd(), invocationCwd());
}

/** `--mcp` beats the project file, the way `--out` beats `generate.out`. */
export function mcpModeOf(argv: string[], project?: ProjectConfig): McpMode {
  const flag = arg("--mcp", argv);
  return flag ? parseMcpMode(flag) : (project?.mcpMode ?? "code");
}

/** The project's `mcp:` block, with `api.tokenEnv` as the credential name unless the block sets one. */
export function mcpServerOf(project?: ProjectConfig): McpServerConfig | undefined {
  if (!project) return undefined;
  return { ...project.mcp, tokenEnv: project.mcp?.tokenEnv ?? project.tokenEnv };
}

export function generateOutOf(argv: string[], project?: ProjectConfig): string {
  const outFlag = arg("--out", argv);
  return outFlag ? userOut(outFlag) : (project?.generateOut ?? userOut("generated"));
}

export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
}

/**
 * Strict-compile the kit we just wrote and say so out loud. Generation used to
 * emit TypeScript it never proved compiles, so a customer only found out at their
 * own tsc. This is the loud-flag half of the compile invariant: the kit is still
 * written, but a non-compiling one exits non-zero and names the damage. (The
 * census keeps the hard zero-error gate; a customer kit is not refused yet.)
 */
export type KitCompile =
  | { status: "skipped" }
  | { status: "clean" }
  | { status: "errors"; count: number; top: string[]; errors: { file: string; line: number; message: string }[] };

/** Classify a written kit's strict-compile result. Pure of side effects so it is testable. */
export function checkKitCompiles(out: string): KitCompile {
  // The module tree is the same SDK in another layout, and it must compile on its own.
  const errors = strictTypeErrors(out, ["sdk.ts", "cli.ts", "mcp.ts", "mcp-server.ts", ...(existsSync(join(out, "sdk/index.ts")) ? ["sdk/index.ts"] : [])]);
  if (errors === undefined) return { status: "skipped" };
  if (errors.length === 0) return { status: "clean" };
  const byCode = new Map<string, number>();
  for (const e of errors) {
    const code = /TS\d+/.exec(e.message)?.[0] ?? "TS?";
    byCode.set(code, (byCode.get(code) ?? 0) + 1);
  }
  const top = [...byCode.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([c, n]) => `${c} x${n}`);
  return { status: "errors", count: errors.length, top, errors };
}

export function reportKitCompile(out: string): void {
  const result = checkKitCompiles(out);
  // A regenerate into a reused directory must not leave a stale failure report.
  const stale = join(out, "COMPILE.md");
  if (result.status !== "errors" && existsSync(stale)) rmSync(stale);
  if (result.status === "skipped") {
    process.stdout.write("compile check skipped: node ambient types did not resolve\n");
    return;
  }
  if (result.status === "clean") {
    process.stdout.write("strict typecheck clean\n");
    return;
  }
  const { count, top, errors } = result;
  const report = [
    `# Compile report`,
    ``,
    `The generated TypeScript does not strict-compile: ${count} errors.`,
    `Top codes: ${top.join(", ")}.`,
    ``,
    ...errors.slice(0, 20).map((e) => `${e.file}:${e.line} ${e.message}`),
    count > 20 ? `... and ${count - 20} more` : ``,
  ].join("\n");
  writeFileSync(join(out, "COMPILE.md"), `${report}\n`);
  process.stderr.write(
    `strict typecheck FAILED: ${count} errors (${top.join(", ")}). See ${join(out, "COMPILE.md")}.\n`,
  );
  process.exitCode = 1;
}

/** The summary `stats` and `analyze` print: name, version, counts and auth. */
export function stats(file: string, overlay?: SpecOverlay): void {
  const text = sources.read(file);
  const ir = file.endsWith(".json") && text.includes("\"resources\"")
    ? JSON.parse(text) as ApiIR
    : legacyApi(file, { text, overlay });
  printStats(ir);
}

/** The `stats` summary of an IR already in hand. */
export function printStats(ir: ApiIR): void {
  process.stdout.write(
    JSON.stringify(
      {
        name: ir.name,
        version: ir.version,
        openapi: ir.source.openapi,
        paths: ir.source.pathCount,
        operations: ir.source.operationCount,
        resources: ir.resources.length,
        schemas: Object.keys(ir.schemas).length,
        auth: ir.auth,
      },
      null,
      2,
    ) + "\n",
  );
}

export function printProjectHint(project?: ProjectConfig): void {
  if (project) {
    process.stdout.write(`\nUsing ${project.path}\n`);
    if (project.name) process.stdout.write(`  ${project.name}\n`);
    if (project.spec) process.stdout.write(`  spec ${project.spec}\n`);
    return;
  }
  process.stdout.write("\nNo lockstep.yaml here. Run lockstep init.\n");
}

/** `lockstep <spec>` and `lockstep run <spec>`: generate a kit into lockstep-out. */
export async function runSpec(target: string, runtime: RuntimeContext): Promise<number | void> {
  if (target.startsWith("file:")) throw new Error("refusing file URLs");
  const source = isSpecUrl(target) ? target : resolve(target);
  if (isSpecUrl(target)) await sources.prefetch([target]);
  const text = sources.read(source);
  const ir = parseApiSource(source, text);
  const out = resolve("lockstep-out");
  // No project file is read: `lockstep <spec>` names everything it generates from.
  const inputs = resolveInputs(out, { cwd: process.cwd(), invoked: invocationCwd(), project: null, specOverride: source, specText: text });
  // Loaded here, not at the top: every command imports this file, and only generation needs the emitters.
  const { generateKit } = await import("../kit/generate.js");
  const { applyKit, applyLines } = await import("../kit/apply.js");
  const kit = generateKit(graphOfView(ir), inputs, { view: ir });
  // applyKit, not a plain write: a sealed hand edit in lockstep-out is kept (or merged) as generate keeps it.
  const applied = await applyKit(kit, out, runtime);
  process.stdout.write(`Lockstep\n`);
  process.stdout.write(`API analyzed\n`);
  process.stdout.write(`${ir.source.operationCount} operations\n`);
  process.stdout.write(`${ir.resources.length} resources\n`);
  process.stdout.write(`${ir.auth} auth\n`);
  process.stdout.write(`\nGenerated:\n`);
  process.stdout.write(`  TypeScript SDK\n`);
  process.stdout.write(`  Python SDK\n`);
  process.stdout.write(`  Go SDK\n`);
  process.stdout.write(`  CLI\n`);
  process.stdout.write(`  MCP\n`);
  process.stdout.write(`  docs\n`);
  process.stdout.write(`  skills\n`);
  process.stdout.write("\n");
  for (const line of applyLines(applied, out)) process.stdout.write(`${line}\n`);
  return applied.conflicts.length ? 1 : undefined;
}

/** A command's generation: the inputs resolveInputs builds for the kit at `out`, and the views of the spec and of `--previous`. */
export interface CommandGeneration {
  readonly inputs: GenerationInputs;
  readonly view: ApiIR;
  readonly loaded: LoadedViews;
}

/**
 * The generation of a command that builds a kit (generate, polish, upgrade, surface-manifest): the project the CLI
 * resolved, the spec it named, the flags that change bytes, and the kit at `out` (its lock, release state, action
 * pin and project file), all through resolveInputs. The spec is read once, by the caller.
 */
export function commandGeneration(
  argv: string[],
  project: ProjectConfig | undefined,
  out: string | undefined,
  file: string,
  specText: string,
  extra: Partial<Invocation> = {},
  mode?: LegacyMode,
): CommandGeneration {
  // The project's load options (`hints:` included), so the graph generation reads is the one its planner names.
  // `mode`: a command that reads only the graph behind the view (names) takes the by-reference view.
  const parseOptions = { ...projectLoadOptions(project), graphqlName: graphqlProjectName(argv, project), ...(mode ? { mode } : {}) };
  const view = parseApiSource(file, specText, parseOptions);
  const invocation: Invocation = {
    cwd: process.cwd(),
    invoked: invocationCwd(),
    project: project ?? null,
    // A spec named on the command line names itself; without one the project's spec is the input.
    ...(positionals(argv)[0] ? { specOverride: file } : {}),
    specText,
    mcpMode: mcpModeOf(argv, project),
    sanitizeIds: !argv.includes("--no-sanitize"),
    ...extra,
  };
  // No kit folder (`out` undefined): the inputs of a kit with no lock, release state or project file of its own.
  const inputs = out === undefined ? inputsOf({}, invocation) : resolveInputs(out, invocation);
  const previous = inputs.previousSpec ? parseApiSource(inputs.previousSpec.input, inputs.previousSpec.text, parseOptions) : undefined;
  return { inputs, view, loaded: { view, ...(previous ? { previous } : {}) } };
}
