/**
 * The kit gates `generate` runs on a written kit (design-pr6 4.10, 5.15).
 *
 * Each pack lists its toolchain commands (LanguagePack.gates). Here they run
 * through PR 2's Spawner, the three languages at the same time; within a
 * language the commands run in order and a red build stops the rest. The kit
 * also gets one gate no pack owns: the strict compile of the TypeScript CLI,
 * MCP and MCP server modules, which call into the SDK (`kit-surfaces`).
 *
 * A missing toolchain is `skipped` with the reason; it is never reported as a
 * pass. Three levels, each running what the one before it runs:
 *
 *   offline  what `generate` runs by default: no package is resolved or downloaded and no generated code
 *            runs. TypeScript: strict tsc over the SDK and its tests, and the kit surfaces' strict compile.
 *            Python: every import of the package resolved against the files the kit wrote
 *            (src/python-links.ts) and every module compiled by the floor interpreter, offline. Go: gofmt -l,
 *            go vet and go build (GOPROXY=off).
 *   fast     `--gate=fast`: plus Python's import of every module with the pinned httpx, pydantic and
 *            typing-extensions (uv may fetch them on a cold cache).
 *   full     `--gate=full`: plus node --test, pyright, pytest and go test.
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { KitIdentity } from "../client/model.js";
import type { Spawner, SpawnOptions } from "../runtime/spawn.js";
import { pythonLinkFindings } from "../python-links.js";
import { SDK_TARGETS, type SdkTarget } from "./contract.js";
import type { PackGate } from "./pack.js";
import { packOf } from "./registry.js";
import { PY_SRC } from "./python/layout.js";
import { SURFACE_FILES, type TsChecks } from "./ts-check.js";

export interface GateOutcome {
  readonly id: string;
  readonly target: SdkTarget;
  readonly ok: boolean;
  /** Why the command did not run: no toolchain, no folder, or an earlier command of the language failed. */
  readonly skipped?: string;
  readonly ms: number;
  readonly output: string;
}

export type GateLevel = "offline" | "fast" | "full";

const RANK: Readonly<Record<GateLevel, number>> = { offline: 0, fast: 1, full: 2 };

/** True when a gate listed at `gate` runs at `level`. */
export function runsAt(gate: GateLevel, level: GateLevel): boolean {
  return RANK[gate] <= RANK[level];
}

export interface RunKitGatesOptions {
  readonly level: GateLevel;
  readonly spawn: Spawner;
  /** Default: every language. `--skip-gates=go` leaves go out. */
  readonly targets?: readonly SdkTarget[];
  /**
   * The checker processes generate started before it generated the kit (startTsChecks), or why they could not
   * start. When given, they run tsc-strict and kit-surfaces in place of the spawned tsc; run stops them.
   */
  readonly tsChecks?: TsChecks | string;
}

/** Env names the toolchains may inherit (all in PR 2's ENV_ALLOW). */
const TOOLCHAIN_ENV: readonly string[] = ["GOPATH", "GOROOT", "GOCACHE", "GOMODCACHE", "UV_CACHE_DIR", "UV_PYTHON", "UV_OFFLINE", "XDG_CACHE_HOME", "VIRTUAL_ENV"];

/** Commands whose finding is reported while the commands after them still run. */
const ADVISORY_GATES: ReadonlySet<string> = new Set(["gofmt", "go-vet"]);

/** Fixed values for the Go toolchain: offline, the installed toolchain, no workspace. */
const GO_ENV: Readonly<Record<string, string>> = { GOTOOLCHAIN: "local", GOPROXY: "off", GOWORK: "off", GOSUMDB: "off", CGO_ENABLED: "0", GOMEMLIMIT: "2GiB" };

const requireHere = createRequire(import.meta.url);

function resolved(id: string): string | undefined {
  try {
    return requireHere.resolve(id);
  } catch {
    return undefined;
  }
}

/** Lockstep's own tsc and the @types folder that holds node's types: a written kit has no node_modules. */
function typescriptTools(): { tsc: string; typeRoot: string } | undefined {
  const tsc = resolved("typescript/bin/tsc");
  const nodeTypes = resolved("@types/node/package.json");
  return tsc && nodeTypes ? { tsc, typeRoot: dirname(dirname(nodeTypes)) } : undefined;
}

/**
 * The commands of one language at `level`. The TypeScript pack's tsc runs as Lockstep's own copy with node's
 * types from Lockstep's install, and the kit gate `kit-surfaces` strict-compiles the CLI and MCP modules.
 */
export function kitGateCommands(kitDir: string, identity: KitIdentity, target: SdkTarget, level: GateLevel): readonly PackGate[] | string {
  const pack = packOf(target);
  if (!pack) return `no ${target} pack`;
  let listed: readonly PackGate[];
  try {
    listed = pack.gates(kitDir, identity);
  } catch (error) {
    // A pack resolves its tools when it lists them (pyright for Python); an install without one skips the language.
    return error instanceof Error ? error.message.split("\n")[0]! : String(error);
  }
  const wanted = listed.filter((gate) => runsAt(gate.level, level));
  if (target !== "ts") return wanted;
  const tools = typescriptTools();
  if (!tools) return "typescript or @types/node is not installed beside Lockstep";
  const node = process.execPath;
  const gates: PackGate[] = wanted.map((gate) =>
    gate.id === "tsc-strict"
      ? { ...gate, command: node, args: [tools.tsc, ...gate.args.slice(gate.args.indexOf("tsc") + 1), "--typeRoots", tools.typeRoot, "--pretty", "false"] }
      : gate.command === "node" ? { ...gate, command: node } : gate,
  );
  const surfaces = SURFACE_FILES.filter((file) => existsSync(join(kitDir, file)));
  if (surfaces.length > 0) {
    gates.push({
      id: "kit-surfaces",
      command: node,
      args: [
        tools.tsc, "--noEmit", "--strict", "--pretty", "false", "--skipLibCheck", "--allowImportingTsExtensions",
        "--module", "nodenext", "--moduleResolution", "nodenext", "--target", "es2022",
        "--typeRoots", tools.typeRoot, "--types", "node", ...surfaces,
      ],
      cwd: kitDir,
      timeoutMs: 600_000,
      level: "offline",
    });
  }
  return gates;
}

/** The folder a language's gates need, or why they cannot run. */
function missingFolder(kitDir: string, target: SdkTarget): string | undefined {
  const marker = target === "ts" ? "sdk" : target === "python" ? "pyproject.toml" : "go/go.mod";
  return existsSync(join(kitDir, marker)) ? undefined : `no ${marker} in ${kitDir}`;
}

/** Python's offline import check: every import of the package names a module the kit wrote and a name it binds. */
function pythonLinks(kitDir: string, identity: KitIdentity): GateOutcome {
  const started = performance.now();
  const importName = identity.packages.pyImport;
  const top = importName.includes(".") ? importName.slice(0, importName.indexOf(".")) : importName;
  const findings = pythonLinkFindings(join(kitDir, PY_SRC), top, { root: kitDir, files: ["sdk.py"] });
  return { id: "py-links", target: "python", ok: findings.length === 0, ms: performance.now() - started, output: findings.join("\n") };
}

async function runLanguage(kitDir: string, identity: KitIdentity, target: SdkTarget, options: RunKitGatesOptions): Promise<GateOutcome[]> {
  const missing = missingFolder(kitDir, target);
  if (missing) return [{ id: target, target, ok: true, skipped: missing, ms: 0, output: "" }];
  const commands = kitGateCommands(kitDir, identity, target, options.level);
  if (typeof commands === "string") return [{ id: target, target, ok: true, skipped: commands, ms: 0, output: "" }];
  const outcomes: GateOutcome[] = [];
  let pending = commands;
  if (target === "ts" && options.tsChecks !== undefined) {
    // The checker processes started before generation stand in for the two tsc runs.
    const checks = options.tsChecks;
    if (typeof checks === "string") outcomes.push({ id: "ts", target, ok: true, skipped: checks, ms: 0, output: "" });
    else for (const outcome of await checks.run(kitDir)) outcomes.push({ ...outcome, target });
    pending = commands.filter((gate) => gate.id !== "tsc-strict" && gate.id !== "kit-surfaces");
    if (gatesFailed(outcomes)) return [...outcomes, ...pending.map((gate) => ({ id: gate.id, target, ok: true, skipped: "the typecheck failed", ms: 0, output: "" }))];
    if (pending.length === 0) return outcomes;
  }
  // Python's import check reads files only: it runs where uv is missing too, and a red one ends the language.
  if (target === "python") {
    const links = pythonLinks(kitDir, identity);
    outcomes.push(links);
    if (!links.ok) return [...outcomes, ...pending.map((gate) => ({ id: gate.id, target, ok: true, skipped: "py-links failed", ms: 0, output: "" }))];
  }
  const absent = [...new Set(pending.map((gate) => gate.command))].find((command) => !options.spawn.which(command));
  if (absent) return [...outcomes, { id: target, target, ok: true, skipped: `no ${absent} on PATH`, ms: 0, output: "" }];
  // A formatting or vet finding is reported and the build still runs, so those commands start without waiting and
  // run beside the next one; a command whose failure ends the language is waited for before anything after it.
  const pendingOutcomes: Promise<GateOutcome>[] = [];
  let stopped: string | undefined;
  const runGate = async (gate: PackGate): Promise<GateOutcome> => {
    const spawnOptions: SpawnOptions = {
      cwd: gate.cwd,
      envAllow: TOOLCHAIN_ENV,
      ...(target === "go" ? { env: GO_ENV } : {}),
      timeoutMs: gate.timeoutMs,
    };
    const result = await options.spawn.run(gate.command, gate.args, spawnOptions);
    const output = `${result.stdout}${result.stdout && result.stderr ? "\n" : ""}${result.stderr}`.trim();
    if (result.exit !== 0 && gate.unavailable && output.includes(gate.unavailable)) {
      return { id: gate.id, target, ok: true, skipped: firstLines(output, 1), ms: result.ms, output };
    }
    // gofmt -l lists the files that are not formatted and still exits 0.
    const ok = result.exit === 0 && !result.timedOut && !(gate.id === "gofmt" && result.stdout.trim() !== "");
    return { id: gate.id, target, ok, ms: result.ms, output: result.timedOut ? `timed out after ${gate.timeoutMs} ms\n${output}`.trim() : output };
  };
  for (const gate of pending) {
    if (stopped) {
      pendingOutcomes.push(Promise.resolve({ id: gate.id, target, ok: true, skipped: `${stopped} failed`, ms: 0, output: "" }));
      continue;
    }
    const outcome = runGate(gate);
    pendingOutcomes.push(outcome);
    if (gate.unavailable === undefined && ADVISORY_GATES.has(gate.id)) {
      // Awaited below with the rest; until then a spawn error must not count as an unhandled rejection.
      outcome.catch(() => undefined);
      continue;
    }
    const settled = await outcome;
    // A tool that cannot run here, or a red compile or import, ends the language.
    if (settled.skipped || !settled.ok) stopped = gate.id;
  }
  outcomes.push(...(await Promise.all(pendingOutcomes)));
  return outcomes;
}

/** Run the packs' gates for a written kit, the three languages concurrently. */
export async function runKitGates(kitDir: string, identity: KitIdentity, options: RunKitGatesOptions): Promise<GateOutcome[]> {
  const targets = options.targets ?? SDK_TARGETS;
  try {
    const runs = await Promise.all(SDK_TARGETS.filter((target) => targets.includes(target)).map((target) => runLanguage(kitDir, identity, target, options)));
    return runs.flat();
  } finally {
    if (options.tsChecks && typeof options.tsChecks !== "string") options.tsChecks.close();
  }
}

/** The level `generate` runs: `--gate=fast`, `--gate=full`, else offline (also spelled `--gate=offline`). */
export function gateLevel(argv: readonly string[]): GateLevel {
  if (argv.includes("--gate=full")) return "full";
  if (argv.includes("--gate=fast")) return "fast";
  return "offline";
}

/** True when a gate ran and failed. */
export function gatesFailed(outcomes: readonly GateOutcome[]): boolean {
  return outcomes.some((outcome) => !outcome.ok && !outcome.skipped);
}

const LABEL: Readonly<Record<SdkTarget, string>> = { ts: "strict typecheck", python: "python gate", go: "go gate" };

function firstLines(text: string, count = 8): string {
  return text.split("\n").map((line) => line.trimEnd()).filter(Boolean).slice(0, count).join("\n    ");
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

/**
 * One line per language: `strict typecheck clean: tsc-strict, kit-surfaces (1.2 s)`, `python gate skipped: no
 * uv on PATH`, `go gate FAILED: ...` with the failing commands' first lines under it.
 */
export function formatGates(outcomes: readonly GateOutcome[]): string {
  const lines: string[] = [];
  for (const target of SDK_TARGETS) {
    const mine = outcomes.filter((outcome) => outcome.target === target);
    if (mine.length === 0) continue;
    const label = LABEL[target];
    const ran = mine.filter((outcome) => !outcome.skipped);
    if (ran.length === 0) {
      lines.push(`${label} skipped: ${mine[0]!.skipped}`);
      continue;
    }
    const ms = ran.reduce((total, outcome) => total + outcome.ms, 0);
    const failed = ran.filter((outcome) => !outcome.ok);
    if (failed.length === 0) {
      // A command that could not run is named, so a partial pass never reads as the whole gate.
      const notRun = mine.filter((outcome) => outcome.skipped).map((outcome) => `; ${outcome.id === target ? "the rest" : outcome.id} skipped: ${outcome.skipped}`);
      lines.push(`${label} clean: ${ran.map((outcome) => outcome.id).join(", ")} (${seconds(ms)})${notRun.join("")}`);
      continue;
    }
    lines.push(`${label} FAILED: ${failed.map((outcome) => outcome.id).join(", ")} (${seconds(ms)})`);
    for (const outcome of failed) lines.push(`  ${outcome.id}: ${firstLines(outcome.output) || "no output"}`);
  }
  return lines.join("\n");
}

/** A tsc diagnostic line, `file(line,col): error TS1234: message`. */
export interface TscError {
  readonly file: string;
  readonly line: number;
  readonly message: string;
}

export function tscErrors(outcomes: readonly GateOutcome[]): TscError[] {
  const errors: TscError[] = [];
  for (const outcome of outcomes) {
    if (outcome.target !== "ts" || outcome.ok || outcome.skipped) continue;
    for (const line of outcome.output.split("\n")) {
      const match = /^(.+?)\((\d+),\d+\): error (TS\d+: .*)$/.exec(line.trim());
      if (match) errors.push({ file: match[1]!, line: Number(match[2]), message: match[3]! });
    }
  }
  return errors;
}

/** `--skip-gates` (every language), `--skip-gates=ts,go`, and `--skip-go-gate` (an alias of `--skip-gates=go`). */
export function gateTargets(argv: readonly string[]): { targets: readonly SdkTarget[] } | { error: string } {
  const skipped = new Set<SdkTarget>();
  for (const value of argv) {
    if (value === "--skip-go-gate") skipped.add("go");
    if (value === "--skip-gates") for (const target of SDK_TARGETS) skipped.add(target);
    if (!value.startsWith("--skip-gates=")) continue;
    for (const name of value.slice("--skip-gates=".length).split(",")) {
      if (!(SDK_TARGETS as readonly string[]).includes(name)) return { error: `--skip-gates takes ts, python or go, got ${JSON.stringify(name)}` };
      skipped.add(name as SdkTarget);
    }
  }
  return { targets: SDK_TARGETS.filter((target) => !skipped.has(target)) };
}
