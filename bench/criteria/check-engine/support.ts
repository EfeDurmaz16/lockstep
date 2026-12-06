// Helpers shared by the system criteria of check-engine, change-impact, published-audit,
// fleet-report and drift-matrix. A system criterion judges the Lockstep build (a tool subject) by
// running its commands on inputs bench controls; a red fixture is canned tool output (a fixture
// subject) or a copy of the build with one planted generator bug.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { FixtureContext, RunContext } from "../../core/criterion.js";
import { benchPath, repoRoot, sha256 } from "../../core/paths.js";
import { cannedToolRunner, cliToolRunner, type ToolResult, type ToolRunner, type ToolRunOptions } from "../../core/tools.js";
import type { EvidenceRef, Subject } from "../../core/types.js";

export const SYSTEM = ["tool", "fixture"] as const;

/** The repo a tool subject was built from; for a fixture, the bench repo (its inputs). */
export function repoOf(ctx: RunContext): string {
  return ctx.subject.kind === "tool" ? ctx.subject.root : repoRoot();
}

/** A file of the measuring instrument: bench/criteria/<path> of the bench repo (never the subject's). */
export function criteriaFile(path: string): string {
  return benchPath(join("criteria", path));
}

export function harborSpec(ctx: RunContext): string {
  return join(repoOf(ctx), "examples", "harbor", "openapi.yaml");
}
export function harborV2Spec(ctx: RunContext): string {
  return join(repoOf(ctx), "examples", "harbor", "openapi-v2.yaml");
}

export function firstLine(text: string, max = 160): string {
  return (text.trim().split("\n").find((line) => line.trim()) ?? "").trim().slice(0, max);
}
export function lastLine(text: string, max = 160): string {
  return (text.trim().split("\n").filter((line) => line.trim()).at(-1) ?? "").trim().slice(0, max);
}

/** A command or flag the build does not have: exit 2 with an unknown-command or unknown-flag message. */
export function absent(result: ToolResult): boolean {
  return result.exit === 2 && /unknown (command|flag|option|argument)|not a lockstep command|no such command|does not take/i.test(`${result.stderr}\n${result.stdout}`);
}

export function exitLine(label: string, result: ToolResult): EvidenceRef {
  const said = firstLine(result.stderr) || firstLine(result.stdout);
  return { kind: "exit", summary: `${label}: exit ${result.exit}${result.timedOut ? " (timed out)" : ""}, ${(result.ms / 1000).toFixed(1)} s${said ? `: ${said}` : ""}` };
}

/** A crash, not a verdict: killed, a signal, or an exit outside 0, 1, 2. */
export function crashed(result: ToolResult): boolean {
  return result.timedOut || result.exit === null || ![0, 1, 2].includes(result.exit);
}

export function parseJson(text: string): unknown | undefined {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** The JSON part of stdout: the whole text, or the text from the first "{" or "[" line. */
export function jsonOf(result: ToolResult): unknown | undefined {
  const whole = parseJson(result.stdout);
  if (whole !== undefined) return whole;
  const lines = result.stdout.split("\n");
  const start = lines.findIndex((line) => /^\s*[[{]/.test(line));
  if (start < 0) return undefined;
  for (let end = lines.length; end > start; end -= 1) {
    if (!/[\]}]\s*$/.test(lines[end - 1]!)) continue;
    const parsed = parseJson(lines.slice(start, end).join("\n"));
    if (parsed !== undefined) return parsed;
  }
  return undefined;
}

const memo = new Map<string, Promise<ToolResult>>();

/**
 * The scope a shared result lives in: one bench run of one subject. The run's scratch root is part of
 * it, so a second run in the same process never reads files a first run's cleanup removed.
 */
export function memoScope(ctx: RunContext): string {
  return `${ctx.subject.id}\0${resolve(ctx.scratch, "..", "..")}`;
}

export interface RunOnceOptions extends ToolRunOptions {
  /** A runner other than ctx.tool (a planted build). Part of the memo key through its label. */
  runner?: { runner: ToolRunner; label: string };
  /** Do not share the result with other criteria (the run has side effects the caller reads). */
  fresh?: boolean;
}

/**
 * Run a command of the build under test from a private working dir with a private TMPDIR, so a
 * command that leaves temp dirs behind cannot litter the machine or another criterion's census.
 * Results on a tool subject are shared across the criteria of one process (check on Harbor runs once).
 */
export function runOnce(ctx: RunContext, name: string, args: string[], options: RunOnceOptions = {}): Promise<ToolResult> {
  const runner = options.runner?.runner ?? ctx.tool;
  const shared = ctx.subject.kind === "tool" && !options.fresh && options.cwd === undefined;
  const key = shared ? sha256(JSON.stringify([memoScope(ctx), ctx.subject.lockstepCli, options.runner?.label ?? "", name, args, options.env ?? {}, options.stdin ?? ""])) : "";
  const hit = shared ? memo.get(key) : undefined;
  if (hit) return hit;
  mkdirSync(ctx.scratch, { recursive: true });
  const cwd = options.cwd ?? mkdtempSync(join(ctx.scratch, `run-${name.replace(/[^a-z0-9-]/gi, "")}-`));
  const tmp = join(cwd, ".tmp");
  mkdirSync(tmp, { recursive: true });
  const started = runner.run(name, args, { ...options, cwd, env: { TMPDIR: tmp, ...(options.env ?? {}) } });
  if (shared) {
    memo.set(key, started);
    started.catch(() => memo.delete(key));
  }
  return started;
}

/** The temp entries a command left in its private TMPDIR (runOnce with an explicit cwd). */
export function tmpDirOf(cwd: string): string {
  return join(cwd, ".tmp");
}

/** A label data set: a fixture carries its own under <root>/labels/, everything else reads bench/data/labels. */
export function labelsOf<T>(ctx: RunContext, datasetId: string): T | undefined {
  if (ctx.subject.kind === "fixture") {
    const own = join(ctx.subject.root, "labels", `${datasetId}.json`);
    return existsSync(own) ? (JSON.parse(readFileSync(own, "utf8")) as T) : undefined;
  }
  return ctx.labels<T>(datasetId);
}

/** A path under the data dir: a fixture's own root, else bench/data. */
export function dataPathOf(ctx: RunContext, relative: string): string {
  return ctx.subject.kind === "fixture" ? join(ctx.subject.root, relative) : ctx.dataPath(relative);
}

/** A file the fixture tree carries, else undefined. */
export function fixtureFile(ctx: RunContext, path: string): string | undefined {
  if (ctx.subject.kind !== "fixture") return undefined;
  const full = join(ctx.subject.root, path);
  return existsSync(full) ? full : undefined;
}

/** Canned tool output for a red fixture: tool/<name>.json = { exit, stdout, stderr }. */
export function canned(exit: number | null, stdout = "", stderr = ""): string {
  return JSON.stringify({ exit, stdout, stderr });
}

/** Write a fake tree and return it as a fixture subject (same shape as architecture/support fakeTree). */
export async function cannedTree(fx: FixtureContext, name: string, files: Record<string, string>): Promise<Subject> {
  const dir = join(fx.scratch, name);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return fx.canned(dir);
}

// ---------------------------------------------------------------------------------------------
// Planted builds: a copy of the build under test with one generator bug planted in its emitter
// text. The criterion asks whether check (or another gate) catches the bug the build now emits.
// A plant point that is gone from the build is reported as unknown (the criterion needs a
// version bump), never as a pass.
// ---------------------------------------------------------------------------------------------

export interface Plant {
  /**
   * Path under dist/src of the build, e.g. "commands/check.js", or, starting with "kit-runtime/", a path under the
   * build's src/kit-runtime (the kit runtime source a planted build compiles into every kit it writes).
   */
  file: string;
  find: string;
  replace: string;
  /** What the plant breaks, one line. */
  describe: string;
}

export type PlantedRunner = { ok: true; runner: ToolRunner; label: string } | { ok: false; reason: string };

/** A plant whose file starts with this edits the build's kit runtime source (src/kit-runtime), not dist/src. */
export const KIT_RUNTIME_PLANT = "kit-runtime/";

/**
 * Copy the build that holds `lockstepCli` (its dist/src, package.json and src/data, with the repo's
 * node_modules linked, not copied) under scratch and apply the plants. Returns the planted cli.js.
 */
export function plantCopy(lockstepCli: string, scratch: string, plants: readonly Plant[]): { ok: true; cli: string } | { ok: false; reason: string } {
  const distSrc = dirname(resolve(lockstepCli));
  const repo = resolve(distSrc, "..", "..");
  mkdirSync(scratch, { recursive: true });
  const dir = mkdtempSync(join(scratch, "planted-build-"));
  cpSync(distSrc, join(dir, "dist", "src"), { recursive: true });
  if (existsSync(join(repo, "package.json"))) cpSync(join(repo, "package.json"), join(dir, "package.json"));
  if (existsSync(join(repo, "src", "data"))) cpSync(join(repo, "src", "data"), join(dir, "src", "data"), { recursive: true });
  // generate vendors each kit's runtime from <package root>/runtime (PR 6), so a build without it cannot write a kit.
  if (existsSync(join(repo, "runtime"))) cpSync(join(repo, "runtime"), join(dir, "runtime"), { recursive: true });
  // PR 7: generate copies the kit runtime (the CLI and MCP fronts) from dist/kit-runtime-bundle.json, and the MCP
  // server package's file list from dist/mcp-vendor-index.json, so a build without the bundle cannot write a kit.
  for (const file of ["kit-runtime-bundle.json", "mcp-vendor-index.json"]) {
    if (existsSync(join(repo, "dist", file))) cpSync(join(repo, "dist", file), join(dir, "dist", file));
  }
  // A kit-runtime plant edits a copy of the runtime source; with sources present, generate compiles them in process
  // instead of reading the bundle (src/kit/agent-runtime.ts loadKitRuntimeBundle), so every kit carries the plant.
  if (plants.some((plant) => plant.file.startsWith(KIT_RUNTIME_PLANT)) && existsSync(join(repo, "src", "kit-runtime"))) {
    cpSync(join(repo, "src", "kit-runtime"), join(dir, "src", "kit-runtime"), { recursive: true });
  }
  if (existsSync(join(repo, "node_modules"))) symlinkSync(join(repo, "node_modules"), join(dir, "node_modules"), "dir");
  for (const plant of plants) {
    const path = plant.file.startsWith(KIT_RUNTIME_PLANT) ? join(dir, "src", plant.file) : join(dir, "dist", "src", plant.file);
    const before = existsSync(path) ? readFileSync(path, "utf8") : undefined;
    if (before === undefined || !before.includes(plant.find)) return { ok: false, reason: `the plant point for "${plant.describe}" is gone from ${plant.file} in this build; bump this criterion` };
    writeFileSync(path, before.split(plant.find).join(plant.replace));
  }
  return { ok: true, cli: join(dir, "dist", "src", "cli.js") };
}

/** A runner over a copy of the subject's build with the plants applied. A fixture replays <root>/planted/tool/. */
export function plantedBuild(ctx: RunContext, plants: readonly Plant[]): PlantedRunner {
  const label = `planted:${sha256(JSON.stringify(plants)).slice(0, 12)}`;
  if (ctx.subject.kind === "fixture") return { ok: true, runner: cannedToolRunner(join(ctx.subject.root, "planted")), label };
  if (!ctx.subject.lockstepCli) return { ok: false, reason: "the subject has no Lockstep build to plant a bug in" };
  const copy = plantCopy(ctx.subject.lockstepCli, ctx.scratch, plants);
  return copy.ok ? { ok: true, runner: cliToolRunner(copy.cli), label } : copy;
}

/** A red fixture that is a real build: the bench repo's build with plants applied, as a tool subject. */
export async function plantedTool(fx: FixtureContext, plants: readonly Plant[]): Promise<Subject> {
  const root = repoRoot();
  const cli = join(root, "dist", "src", "cli.js");
  if (!existsSync(cli)) throw new Error("no dist/src/cli.js in the bench repo: run pnpm build");
  const copy = plantCopy(cli, fx.scratch, plants);
  if (!copy.ok) throw new Error(copy.reason);
  return fx.base({ kind: "tool", lockstepCli: copy.cli, repoRoot: root });
}

/** A planted-bug fixture: canned control output under tool/ and canned planted-build output under planted/tool/. */
export function plantedFixture(control: Record<string, string>, planted: Record<string, string>): Record<string, string> {
  const files: Record<string, string> = {};
  for (const [name, content] of Object.entries(control)) files[`tool/${name}.json`] = content;
  for (const [name, content] of Object.entries(planted)) files[`planted/tool/${name}.json`] = content;
  return files;
}

// Plants the system criteria share. Each drops one field on one surface of the generated kit.

/** Code that deletes `field` from every object inside `target`, as a statement for a plant. */
function deepDrop(target: string, field: string): string {
  return `{ const benchDrop = (value: unknown): void => { if (Array.isArray(value)) value.forEach(benchDrop); else if (value && typeof value === "object") { delete (value as Record<string, unknown>)[${JSON.stringify(field)}]; Object.values(value as Record<string, unknown>).forEach(benchDrop); } }; benchDrop(${target}); }`;
}

// PR 7: the generated CLI and MCP server run the kit runtime (src/kit-runtime/{cli,mcp}), compiled into every kit;
// the String.raw runtimes these plants edited before (src/cli-kit/runtime.ts, src/mcp-server-runtime.ts) are deleted.

/** The generated CLI prints every result without the `carrier` field (only shipments carry it). */
export const CLI_DROPS_RESPONSE_FIELD: Plant = {
  file: "kit-runtime/cli/main.ts",
  find: "    // Rows --jsonl already printed page by page are not printed again.\n",
  replace: `    ${deepDrop("result.data", "carrier")}\n    // Rows --jsonl already printed page by page are not printed again.\n`,
  describe: "the generated CLI drops carrier from every JSON result",
};

/**
 * The generated CLI sends every request body without the `carrier` field. The drop is after the runtime's input
 * validation, on the body that goes out (CLI calls only): dropped before it, a required carrier is refused, not sent.
 */
export const CLI_DROPS_BODY_FIELD: Plant = {
  file: "kit-runtime/core/invoke.ts",
  find: "    const input = valid.input;\n",
  replace: '    const input = valid.input;\n    if (ctx.surface === "cli" && input.body && typeof input.body === "object" && !Array.isArray(input.body)) delete (input.body as Record<string, unknown>)["carrier"];\n',
  describe: "the generated CLI drops carrier from every request body",
};

function mcpDrop(field: string): Plant {
  return {
    file: "kit-runtime/mcp/results.ts",
    find: '  let value = untrustedDeep(result.data, "model");\n',
    replace: `  let value = untrustedDeep(result.data, "model");\n  ${deepDrop("value", field)}\n`,
    describe: `the generated stdio MCP server drops ${field} from every tool result`,
  };
}
export const MCP_DROPS_CARRIER = mcpDrop("carrier");
export const MCP_DROPS_EMAIL = mcpDrop("email");

/** The generated TypeScript SDK retries a POST sent without an idempotency key (old M13). */
export const TS_RETRIES_KEYLESS_POST: Plant[] = [
  {
    file: "legacy-emit/ts-runtime.js",
    find: "const maxRetries = unsafe && !retry && baseHeaders[${IDEMPOTENCY_HEADER_JSON}] === undefined ? 0 : requested;",
    replace: "const maxRetries = 2;",
    describe: "the generated TypeScript SDK retries every request twice",
  },
  {
    file: "legacy-emit/ts-runtime.js",
    find: "const replayable = retry || !unsafe || baseHeaders[${IDEMPOTENCY_HEADER_JSON}] !== undefined;",
    replace: "const replayable = true;",
    describe: "the generated TypeScript SDK replays a keyless POST",
  },
];

/** Every argument flag the result rejects as unknown, for a capability probe. */
export function flagRefused(result: ToolResult, flag: string): boolean {
  return absent(result) && `${result.stderr}\n${result.stdout}`.includes(flag.replace(/=.*$/, ""));
}

/** The text a run printed, for keyword reads (stdout then stderr). */
export function printed(result: ToolResult): string {
  return `${result.stdout}\n${result.stderr}`;
}

/** Write text to a file under dir and return its path. */
export function writeText(dir: string, name: string, text: string): string {
  const path = join(dir, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}
