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
import { renameScratchPaths } from "../gate-output.js";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { KitIdentity } from "../client/model.js";
import { textAfterWrite, type RenderedKitFile, type WriteKitHooks } from "../kit/generate.js";
import type { Spawner, SpawnOptions } from "../runtime/spawn.js";
import { pythonLinkFindings } from "../python-links.js";
import { SDK_TARGETS, type SdkTarget } from "./contract.js";
import type { PackGate } from "./pack.js";
import { packOf } from "./registry.js";
import { GO_ROOT } from "./go/kit.js";
import { PY_SRC } from "./python/layout.js";
import type { GateLevel } from "./gate-flags.js";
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

export { gateLevel, gateTargets, type GateLevel } from "./gate-flags.js";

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
  /** Stops the spawned commands (generation failed after they started). */
  readonly signal?: AbortSignal;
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
  const absent = [...new Set(pending.map((gate) => gate.command))].find((command) => !options.spawn.which(command));
  const runGate = async (gate: PackGate, signal = options.signal): Promise<GateOutcome> => {
    const spawnOptions: SpawnOptions = {
      cwd: gate.cwd,
      envAllow: TOOLCHAIN_ENV,
      // The Go toolchain runs below normal priority: on a small kit it has slack, and its compiles would take
      // cores from the checker processes while they load the compiler, whose typecheck ends last.
      ...(target === "go" ? { env: GO_ENV, lowPriority: true } : {}),
      timeoutMs: gate.timeoutMs,
      ...(signal ? { signal } : {}),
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
  // Started beside Python's import check, which runs in this process; its outcome counts only if that check is clean.
  let started: { gate: PackGate; outcome: Promise<GateOutcome> } | undefined;
  // Python's import check reads files only: it runs where uv is missing too, and a red one ends the language.
  if (target === "python") {
    const first = pending[0];
    const beside = new AbortController();
    if (first && !absent) {
      started = { gate: first, outcome: runGate(first, options.signal ? AbortSignal.any([options.signal, beside.signal]) : beside.signal) };
      started.outcome.catch(() => undefined);
    }
    const links = pythonLinks(kitDir, identity);
    outcomes.push(links);
    if (!links.ok) {
      beside.abort();
      await started?.outcome.catch(() => undefined);
      return [...outcomes, ...pending.map((gate) => ({ id: gate.id, target, ok: true, skipped: "py-links failed", ms: 0, output: "" }))];
    }
  }
  if (absent) return [...outcomes, { id: target, target, ok: true, skipped: `no ${absent} on PATH`, ms: 0, output: "" }];
  // A formatting or vet finding is reported and the build still runs, so those commands start without waiting and
  // run beside the next one; a command whose failure ends the language is waited for before anything after it.
  const pendingOutcomes: Promise<GateOutcome>[] = [];
  let stopped: string | undefined;
  for (const gate of pending) {
    if (stopped) {
      pendingOutcomes.push(Promise.resolve({ id: gate.id, target, ok: true, skipped: `${stopped} failed`, ms: 0, output: "" }));
      continue;
    }
    const outcome = started?.gate === gate ? started.outcome : runGate(gate);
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
  return startKitGates(kitDir, identity, options).finish();
}

/** The kit gates of one generate: started while the kit renders (hooks), finished once it is written. */
export interface KitGateRun {
  /** For writeKit: starts the Go and Python gates and the TypeScript checks on the files about to be written. */
  readonly hooks: WriteKitHooks;
  /** The kit is written: every gate's outcome, the three languages concurrently. */
  finish(): Promise<GateOutcome[]>;
  /** Generation failed: stop whatever started. Safe to call more than once. */
  close(): void;
}

/** The emitter groups (src/legacy-emit/kit.ts) after which a language's files are all rendered. */
const GO_RENDERED = "go";
const TS_RENDERED = "packages";

/**
 * The files an early TypeScript check gets from memory: TypeScript sources and package.json files, not the
 * compiled dist/ tree. A file it reads from disk instead is recorded like any other, so leaving one out costs a
 * second check at most, never a wrong one.
 */
function typescriptReads(path: string): boolean {
  if (path.startsWith("dist/")) return false;
  return /\.(?:[cm]?ts|tsx)$/.test(path) || path === "package.json" || path.endsWith("/package.json");
}

/**
 * Start the kit gates. Without the hooks, finish runs every gate on the written kit. With them (generate), the
 * Go gate, the Python gate (at the offline level) and the TypeScript checks start while the rest of the kit still
 * renders, on the files as the folder will hold them: Go and Python in a scratch copy of the files their gates read
 * (EARLY_SCOPE), TypeScript in the waiting checker processes (TsChecks.early). finish keeps an early result only
 * where the written kit is what it checked (the copied files byte for byte; every file system answer the checkers
 * got), and otherwise runs that gate on the written kit.
 */
export function startKitGates(kitDir: string, identity: KitIdentity, options: RunKitGatesOptions): KitGateRun {
  const targets = SDK_TARGETS.filter((target) => (options.targets ?? SDK_TARGETS).includes(target));
  const abort = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, abort.signal]) : abort.signal;
  const early = new Map<EarlyTarget, EarlyRun>();
  let closed = false;
  const startEarly = (target: EarlyTarget, rendered: ReadonlyMap<string, RenderedKitFile>): void => {
    if (!targets.includes(target) || early.has(target)) return;
    const run = startEarlyCopy(kitDir, identity, target, rendered, { ...options, signal });
    if (run) early.set(target, run);
  };
  const hooks: WriteKitHooks = {
    afterGroup(group, rendered) {
      if (closed) return;
      // Starting early saves time only: a gate that cannot start here runs on the written kit.
      const attempt = (step: () => void): void => {
        try {
          step();
        } catch {
          // The gate runs on the written kit.
        }
      };
      if (group === GO_RENDERED) attempt(() => startEarly("go", rendered));
      if (group === TS_RENDERED) {
        attempt(() => {
          if (!targets.includes("ts") || !options.tsChecks || typeof options.tsChecks === "string") return;
          const overlay = new Map<string, string>();
          // The other rendered files by path only: while it resolves an import the compiler looks for a vendored
          // package's JavaScript and lists its folders, and must get the answers the written kit will give.
          const present: string[] = [];
          for (const [path, file] of rendered) {
            if (typescriptReads(path)) overlay.set(path, textAfterWrite(kitDir, path, file));
            else present.push(path);
          }
          options.tsChecks.early(kitDir, overlay, present);
        });
        // Python's files are all rendered with the package files (pyproject.toml, the webhooks module).
        if (options.level === "offline") attempt(() => startEarly("python", rendered));
      }
    },
  };
  const discardEarly = (): void => {
    for (const run of early.values()) run.discard();
  };
  const close = (): void => {
    if (closed) return;
    closed = true;
    abort.abort();
    discardEarly();
    if (options.tsChecks && typeof options.tsChecks !== "string") options.tsChecks.close();
  };
  return {
    hooks,
    close,
    async finish(): Promise<GateOutcome[]> {
      try {
        const runs = await Promise.all(targets.map(async (target) => {
          const started = target === "ts" ? undefined : early.get(target);
          if (started) {
            const kept = await started.result(kitDir);
            if (kept) return kept;
          }
          return runLanguage(kitDir, identity, target, { ...options, signal });
        }));
        return runs.flat();
      } finally {
        closed = true;
        discardEarly();
        if (options.tsChecks && typeof options.tsChecks !== "string") options.tsChecks.close();
      }
    },
  };
}

/** The languages whose gates can run early in a scratch copy of the files they read. */
type EarlyTarget = "go" | "python";

interface EarlyRun {
  /** The outcomes when the written kit holds the files the copy held, else undefined (the copy's run is stopped). */
  result(kitDir: string): Promise<GateOutcome[] | undefined>;
  /** Stop the run and remove the copy. */
  discard(): void;
}

/**
 * The kit files a language's default gates read: whole folders and single files, kit-relative, and the file
 * without which the language's gates do not run. Go: the go folder (gofmt, vet and build run in it, GOWORK off).
 * Python: py-links reads src/ and sdk.py, py-compile compiles src/<package>, and uv runs in the kit folder,
 * where pyproject.toml is (offline level only: the fast level's import resolves the project's dependencies).
 */
const EARLY_SCOPE: Readonly<Record<EarlyTarget, { readonly folders: readonly string[]; readonly files: readonly string[]; readonly marker: string }>> = {
  go: { folders: [GO_ROOT], files: [], marker: `${GO_ROOT}/go.mod` },
  python: { folders: [PY_SRC], files: ["sdk.py", "pyproject.toml"], marker: "pyproject.toml" },
};

function inScope(target: EarlyTarget, path: string): boolean {
  const scope = EARLY_SCOPE[target];
  return scope.files.includes(path) || scope.folders.some((folder) => path.startsWith(`${folder}/`));
}

/** Every entry under `dir` (kit-relative `prefix`), or undefined when one is not a folder or a regular file. */
function regularTree(dir: string, prefix: string, out = new Map<string, Buffer>()): Map<string, Buffer> | undefined {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    const stat = lstatSync(path);
    if (stat.isDirectory()) {
      if (!regularTree(path, `${prefix}/${name}`, out)) return undefined;
    } else if (stat.isFile()) out.set(`${prefix}/${name}`, readFileSync(path));
    else return undefined;
  }
  return out;
}

/** The scope's files `kitDir` holds now, or undefined when one of them is not a regular file (or folder). */
function scopeFiles(kitDir: string, target: EarlyTarget): Map<string, Buffer> | undefined {
  const scope = EARLY_SCOPE[target];
  const out = new Map<string, Buffer>();
  for (const folder of scope.folders) {
    const path = join(kitDir, folder);
    if (existsSync(path) && !lstatSync(path).isDirectory()) return undefined;
    if (!regularTree(path, folder, out)) return undefined;
  }
  for (const file of scope.files) {
    const path = join(kitDir, file);
    if (!existsSync(path)) continue;
    if (!lstatSync(path).isFile()) return undefined;
    out.set(file, readFileSync(path));
  }
  return out;
}

function sameTree(left: ReadonlyMap<string, Buffer>, right: ReadonlyMap<string, Buffer>): boolean {
  if (left.size !== right.size) return false;
  for (const [path, bytes] of left) if (!right.get(path)?.equals(bytes)) return false;
  return true;
}

/** Files and folders by which uv reads settings (uv.toml, pyproject.toml) or picks an interpreter (.venv). */
const UV_DISCOVERED = ["uv.toml", "pyproject.toml", ".venv"] as const;

/**
 * True when uv, run in `kitDir` and in `scratch`, finds the same settings and environments: neither folder's
 * parents hold a file uv discovers, and the kit folder holds none but the pyproject.toml the copy carries.
 * Otherwise the early run could pick another interpreter or settings than the run in the kit folder.
 */
function uvSeesTheSame(kitDir: string, scratch: string): boolean {
  const parents = (dir: string): string[] => {
    const out: string[] = [];
    for (let at = dirname(resolve(dir)); ; at = dirname(at)) {
      out.push(at);
      if (dirname(at) === at) return out;
    }
  };
  const holds = (dir: string, names: readonly string[]) => names.some((name) => existsSync(join(dir, name)));
  if (holds(kitDir, UV_DISCOVERED.filter((name) => name !== "pyproject.toml"))) return false;
  return ![...parents(kitDir), ...parents(scratch)].some((dir) => holds(dir, UV_DISCOVERED));
}

/**
 * A language's gates on a scratch copy of the files they read as writeKit will leave them: what the folder holds
 * now, with every rendered file of the scope laid over it. Undefined when the copy cannot stand in for the kit
 * (an entry that is not a regular file, no marker file, uv settings that could differ).
 */
function startEarlyCopy(kitDir: string, identity: KitIdentity, target: EarlyTarget, rendered: ReadonlyMap<string, RenderedKitFile>, options: RunKitGatesOptions): EarlyRun | undefined {
  const expected = scopeFiles(kitDir, target);
  if (!expected) return undefined;
  for (const [path, file] of rendered) if (inScope(target, path)) expected.set(path, Buffer.from(textAfterWrite(kitDir, path, file), "utf8"));
  if (!expected.has(EARLY_SCOPE[target].marker)) return undefined;
  const scratch = mkdtempSync(join(tmpdir(), `lockstep-${target === "go" ? "go" : "py"}-gate-`));
  const stop = new AbortController();
  let removed = false;
  const remove = () => {
    if (removed) return;
    removed = true;
    rmSync(scratch, { recursive: true, force: true });
  };
  let running: Promise<GateOutcome[]>;
  try {
    if (target === "python" && !uvSeesTheSame(kitDir, scratch)) {
      remove();
      return undefined;
    }
    for (const [path, bytes] of expected) {
      mkdirSync(dirname(join(scratch, path)), { recursive: true });
      writeFileSync(join(scratch, path), bytes);
    }
    running = runLanguage(scratch, identity, target, { ...options, signal: options.signal ? AbortSignal.any([options.signal, stop.signal]) : stop.signal });
  } catch (error) {
    remove();
    throw error;
  }
  // Settled before the copy goes: the commands must not run in a folder that is being removed.
  const settled = running.then(() => undefined, () => undefined);
  const discard = () => {
    stop.abort();
    void settled.then(remove);
  };
  return {
    discard,
    async result(dir: string) {
      const written = scopeFiles(dir, target);
      if (!written || !sameTree(written, expected)) {
        discard();
        await settled;
        return undefined;
      }
      try {
        const outcomes = await running;
        // The commands ran in the copy: name the kit's folder where their output names the copy's.
        const real = realpathSync(scratch);
        const kit = resolve(dir);
        return outcomes.map((outcome) => ({ ...outcome, output: renameScratchPaths(outcome.output, [real, scratch], kit) }));
      } finally {
        remove();
      }
    },
  };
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
