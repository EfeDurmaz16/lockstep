/**
 * generate's default TypeScript gate: the strict typecheck of the written kit, offline, with the compiler's
 * start-up cost moved off the critical path. Before generation starts, generate starts one checker process
 * per share (src/emit/ts-check-child.ts) through the Spawner. Each one loads the compiler and parses and binds
 * the standard library and node's types while the kit is generated (processes, not worker threads: a worker's
 * heap adds to generate's peak memory, a child's does not). Each share gets its job once the kit is written, or
 * earlier, while the rest of the kit still renders (TsChecks.early, from startKitGates in src/emit/gates.ts),
 * with the files as the folder will hold them; that answer is kept only when the written kit gives every file
 * system answer the check got. The jobs:
 *
 *   tsc-strict     the kit's tsconfig.sdk.json settings (the strictest consumer: exactOptionalPropertyTypes,
 *                  noUncheckedIndexedAccess) over sdk/**, sdk.ts and tests/ts, the files `tsc -p
 *                  tsconfig.sdk.json` reads, with skipLibCheck (no library file is generated)
 *   kit-surfaces   strict over the CLI and MCP entries (agent/cli.ts, agent/mcp-server.ts), which load the kit
 *                  runtime and the SDK, in two processes (the CLI entry; the MCP entry and sdk.ts)
 *
 * The vendored runtime files are compiled into every program, so the generated code is checked against them.
 * Their own diagnostics are not asked for when their bytes are Lockstep's runtime source: `pnpm runtime:check
 * ts` checks that source in Lockstep's CI, with stricter settings. A vendored file whose bytes differ is
 * reported like any other file.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { packageRoot } from "../package-root.js";
import type { Spawner, SpawnResult } from "../runtime/spawn.js";
import { observationsStillHold, type Observation } from "../ts-transpile.js";
import { LAYOUT } from "../surfaces/layout.js";
import { checkConfig } from "./ts/package.js";

/** The SDK entry and the CLI and MCP entries the surface renderers write; each entry imports the SDK. */
export const SURFACE_FILES = ["sdk.ts", LAYOUT.cli.entry, LAYOUT.mcp.entry] as const;

/** The options `kit-surfaces` checks with. */
const SURFACE_OPTIONS: Readonly<Record<string, unknown>> = {
  strict: true,
  skipLibCheck: true,
  allowImportingTsExtensions: true,
  module: "nodenext",
  moduleResolution: "nodenext",
  target: "es2022",
  types: ["node"],
};

const VENDORED_ROOT = "sdk/core";
const RUNTIME_SOURCE = "runtime/ts/src";
const CHECK_TIMEOUT_MS = 600_000;

/**
 * The checker processes' V8 tiers: up to Maglev, without TurboFan. A checker lives about a second on a small kit,
 * too short for TurboFan's compiles of the compiler's hot paths to pay back; they ran on background threads beside
 * generation and cost about a quarter of each checker's CPU time. On GitHub's kit, whose checks take seconds,
 * the checks take as long without them.
 */
const CHILD_V8_FLAGS = ["--max-opt=2"] as const;

export type TsCheckId = "tsc-strict" | "kit-surfaces";

export interface TsCheckOutcome {
  readonly id: TsCheckId;
  readonly ok: boolean;
  readonly skipped?: string;
  readonly ms: number;
  /** When the slowest of its checker processes had loaded the compiler and the libraries (ms since the epoch). */
  readonly readyAt?: number;
  /** `file(line,col): error TS1234: message` lines, the shape tsc prints and tscErrors reads. */
  readonly output: string;
}

export interface TsChecks {
  /**
   * Give the processes their job before the kit is written: `overlay` holds kit-relative files as the folder will
   * hold them once written (the rest is read from disk). Each process records every file and folder it asked
   * about, with the answer; run keeps the result only when the written kit gives every one of those answers, and
   * otherwise checks the written kit with new processes. Called at most once, before run. `present` names the
   * other kit-relative files the written kit will hold, whose text no check reads: a vendored package's
   * JavaScript, which the compiler looks for (and whose folders it lists) while it resolves an import.
   */
  early(kitDir: string, overlay: ReadonlyMap<string, string>, present?: readonly string[]): void;
  /** Check the written kit. Each process answers once; run stops them all. */
  run(kitDir: string): Promise<TsCheckOutcome[]>;
  /** Stops the processes without a job (generation failed). Safe to call more than once. */
  close(): void;
}

/** The kit folder as a check sees it: the disk, or the disk with the files about to be written laid over it. */
interface KitView {
  isFile(rel: string): boolean;
  isDirectory(rel: string): boolean;
  /** Entry names of a folder, sorted. */
  list(rel: string): string[];
  text(rel: string): string;
}

function diskView(kitDir: string): KitView {
  const stat = (rel: string) => statSync(join(kitDir, rel), { throwIfNoEntry: false });
  return {
    isFile: (rel) => stat(rel)?.isFile() ?? false,
    isDirectory: (rel) => stat(rel)?.isDirectory() ?? false,
    list: (rel) => (stat(rel)?.isDirectory() ? readdirSync(join(kitDir, rel)).sort() : []),
    text: (rel) => readFileSync(join(kitDir, rel), "utf8"),
  };
}

function overlayView(kitDir: string, overlay: ReadonlyMap<string, string>, present: readonly string[] = []): KitView {
  const disk = diskView(kitDir);
  const others = new Set(present);
  const children = new Map<string, Set<string>>();
  for (const path of [...overlay.keys(), ...present]) {
    const parts = path.split("/");
    for (let index = 0; index < parts.length; index += 1) {
      const parent = parts.slice(0, index).join("/");
      if (!children.has(parent)) children.set(parent, new Set());
      children.get(parent)!.add(parts[index]!);
    }
  }
  return {
    isFile: (rel) => overlay.has(rel) || others.has(rel) || disk.isFile(rel),
    isDirectory: (rel) => (children.has(rel) && !overlay.has(rel) && !others.has(rel)) || disk.isDirectory(rel),
    list: (rel) => [...new Set([...disk.list(rel), ...(children.get(rel) ?? [])])].sort(),
    text: (rel) => overlay.get(rel) ?? disk.text(rel),
  };
}

interface Share {
  readonly id: TsCheckId;
  readonly options: Readonly<Record<string, unknown>>;
  /** Kit-relative roots, or undefined when the kit has none of them. */
  roots(view: KitView): string[] | undefined;
  /** Report only the roots (the surfaces); otherwise every file of the program but the vendored runtime. */
  readonly rootsOnly: boolean;
}

/** Kit-relative .ts files under `dir`, each folder's entries in sorted order. */
function tsFiles(view: KitView, dir: string, out: string[] = []): string[] {
  for (const name of view.list(dir)) {
    const rel = `${dir}/${name}`;
    if (view.isDirectory(rel)) tsFiles(view, rel, out);
    else if (name.endsWith(".ts") && !name.endsWith(".d.ts")) out.push(rel);
  }
  return out;
}

function present(view: KitView, names: readonly string[]): string[] | undefined {
  const found = names.filter((name) => view.isFile(name) || view.isDirectory(name));
  return found.length ? found : undefined;
}

function shares(): Share[] {
  const sdk = (checkConfig() as { compilerOptions: Record<string, unknown> }).compilerOptions;
  return [
    {
      id: "tsc-strict",
      options: { ...sdk, skipLibCheck: true },
      roots: (view) => {
        const files = [...tsFiles(view, "sdk"), ...(view.isFile("sdk.ts") || view.isDirectory("sdk.ts") ? ["sdk.ts"] : []), ...tsFiles(view, "tests/ts")];
        return files.length ? files : undefined;
      },
      rootsOnly: false,
    },
    { id: "kit-surfaces", options: SURFACE_OPTIONS, roots: (view) => present(view, [LAYOUT.cli.entry]), rootsOnly: true },
    { id: "kit-surfaces", options: SURFACE_OPTIONS, roots: (view) => present(view, SURFACE_FILES.filter((name) => name !== LAYOUT.cli.entry)), rootsOnly: true },
  ];
}

/** The compiled child beside this module; under the test runner, the TypeScript source (types are stripped). */
function childFile(): string | undefined {
  for (const name of ["ts-check-child.js", "ts-check-child.ts"]) {
    const path = fileURLToPath(new URL(`./${name}`, import.meta.url));
    if (existsSync(path)) return path;
  }
  return undefined;
}

function nodeTypeRoot(): string | undefined {
  try {
    return dirname(dirname(createRequire(import.meta.url).resolve("@types/node/package.json")));
  } catch {
    return undefined;
  }
}

/** The kit's vendored runtime files whose bytes are the runtime source Lockstep ships. */
function vendoredRuntime(view: KitView, files: readonly string[]): string[] {
  const source = join(packageRoot(), RUNTIME_SOURCE);
  return files.filter((rel) => {
    if (!rel.startsWith(`${VENDORED_ROOT}/`)) return false;
    const own = join(source, rel.slice(VENDORED_ROOT.length + 1));
    return existsSync(own) && readFileSync(own, "utf8") === view.text(rel);
  });
}

/** A job: the roots, what is not reported, and (for an early job) the files laid over the folder. */
interface Job {
  readonly kitDir: string;
  readonly roots: readonly string[];
  readonly unreported: readonly string[];
  readonly reported?: readonly string[];
  /** A JSON file of the kit-relative files laid over the folder, one file for every process. */
  readonly overlayFile?: string;
  /** The kit's own package name and the kit-relative SDK source it is resolved to (see selfSource). */
  readonly self?: { readonly name: string; readonly source: string };
}

/**
 * The MCP entry imports the SDK by the kit's npm name (design-pr7 section 6), which package.json's exports resolve to
 * the compiled declarations under dist/. The checks resolve that name to the SDK source the declarations are
 * compiled from instead: dist/ is written after an early job starts, so a program that read it would never give the
 * early answers again and every generate would check the kit twice. The spawned tsc fallback (kitGateCommands)
 * reads dist/, which holds the same declarations once the kit is written.
 */
function selfSource(view: KitView): Job["self"] {
  if (!view.isFile("package.json")) return undefined;
  let manifest: { name?: unknown; exports?: { ".": { types?: unknown } } };
  try {
    manifest = JSON.parse(view.text("package.json")) as typeof manifest;
  } catch {
    return undefined;
  }
  const types = manifest.exports?.["."]?.types;
  if (typeof manifest.name !== "string" || typeof types !== "string") return undefined;
  const source = /^\.\/dist\/(.+)\.d\.mts$/.exec(types)?.[1];
  return source !== undefined && view.isFile(`${source}.ts`) ? { name: manifest.name, source: `${source}.ts` } : undefined;
}

function jobOf(share: Share, kitDir: string, view: KitView, unreported: readonly string[], overlayFile?: string): Job | undefined {
  const roots = share.roots(view);
  if (!roots) return undefined;
  const self = share.id === "kit-surfaces" ? selfSource(view) : undefined;
  return { kitDir, roots, unreported, ...(share.rootsOnly ? { reported: roots } : {}), ...(overlayFile ? { overlayFile } : {}), ...(self ? { self } : {}) };
}

interface Answer {
  readonly diagnostics: readonly { file: string; line: number; column: number; code: number; message: string }[];
  readonly ms: number;
  readonly readyAt: number;
  /** The early job's file system answers. */
  readonly observed?: readonly Observation[];
}

function answerOf(result: SpawnResult): Answer | string {
  if (result.exit !== 0 || result.timedOut) return `${result.timedOut ? "timed out" : `exit ${result.exit}`}: ${result.stderr.trim()}`.trim();
  try {
    return JSON.parse(result.stdout.trim()) as Answer;
  } catch {
    return `unreadable answer: ${result.stdout.slice(0, 200)}`;
  }
}

/**
 * Start the checker processes. A string (the gate is skipped with that reason) when the child or node's types
 * are not installed beside Lockstep.
 */
export function startTsChecks(spawn: Spawner): TsChecks | string {
  const child = childFile();
  if (!child) return "the typecheck child is not built";
  const typeRoot = nodeTypeRoot();
  if (!typeRoot) return "@types/node is not installed beside Lockstep";
  const scratch = mkdtempSync(join(tmpdir(), "lockstep-typecheck-"));
  const abort = new AbortController();
  const running = shares().map((share, index) => {
    const jobFile = join(scratch, `job-${index}.json`);
    // The input goes on the command line, not stdin: generation keeps this thread busy, and a stdin ends only when
    // the event loop runs, so a child reading it would start its warm-up after generation instead of during it.
    const input = JSON.stringify({ options: share.options, typeRoot, jobFile });
    const result = spawn.run(process.execPath, [...CHILD_V8_FLAGS, child, input], { cwd: scratch, timeoutMs: CHECK_TIMEOUT_MS, signal: abort.signal });
    return { share, jobFile, result };
  });
  const post = (jobFile: string, job: unknown) => {
    writeFileSync(`${jobFile}.tmp`, JSON.stringify(job));
    renameSync(`${jobFile}.tmp`, jobFile);
  };
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    rmSync(scratch, { recursive: true, force: true });
  };
  let early: { kitDir: string; jobs: readonly (Job | undefined)[] } | undefined;
  const outcomesOf = (kitDir: string, results: readonly { id: TsCheckId; ran: boolean; answer: Answer | string }[]): TsCheckOutcome[] => {
    const ids: TsCheckId[] = ["tsc-strict", "kit-surfaces"];
    return ids.map((id): TsCheckOutcome => {
      const mine = results.filter((entry) => entry.id === id && entry.ran);
      if (mine.length === 0) return { id, ok: true, skipped: `no ${id === "tsc-strict" ? "sdk/" : "CLI or MCP module"} in ${kitDir}`, ms: 0, output: "" };
      const output: string[] = [];
      let ms = 0;
      let readyAt = 0;
      for (const { answer } of mine) {
        if (typeof answer === "string") output.push(`the typecheck process failed: ${answer}`);
        else {
          ms = Math.max(ms, answer.ms);
          readyAt = Math.max(readyAt, answer.readyAt);
          for (const entry of answer.diagnostics) output.push(`${entry.file || "tsconfig"}(${entry.line},${entry.column}): error TS${entry.code}: ${entry.message}`);
        }
      }
      return { id, ok: output.length === 0, ms, ...(readyAt ? { readyAt } : {}), output: output.join("\n") };
    });
  };
  const jobsFor = (kitDir: string, view: KitView, overlayFile?: string) => {
    const unreported = vendoredRuntime(view, tsFiles(view, "sdk"));
    return running.map(({ share }) => jobOf(share, kitDir, view, unreported, overlayFile));
  };
  return {
    close() {
      if (done) return;
      for (const entry of running) post(entry.jobFile, { abort: true });
      abort.abort();
      void Promise.allSettled(running.map((entry) => entry.result)).then(finish);
    },
    early(kitDir: string, overlay: ReadonlyMap<string, string>, present: readonly string[] = []): void {
      if (early || done) return;
      const overlayFile = join(scratch, "overlay.json");
      writeFileSync(overlayFile, JSON.stringify({ files: Object.fromEntries(overlay), present }));
      const jobs = jobsFor(kitDir, overlayView(kitDir, overlay, present), overlayFile);
      early = { kitDir, jobs };
      running.forEach((entry, index) => post(entry.jobFile, jobs[index] ?? { abort: true }));
    },
    async run(kitDir: string): Promise<TsCheckOutcome[]> {
      const posted = early;
      const jobs = posted ? posted.jobs : jobsFor(kitDir, diskView(kitDir));
      if (!posted) running.forEach((entry, index) => post(entry.jobFile, jobs[index] ?? { abort: true }));
      const results = await Promise.all(
        running.map(async ({ share, result }, index) => ({ id: share.id, ran: jobs[index] !== undefined, answer: answerOf(await result) })),
      );
      finish();
      if (!posted) return outcomesOf(kitDir, results);
      // The early job checked the files as they were about to be written. Its result stands when the written kit
      // has the same roots and runtime files and gives every file system answer the processes got.
      const now = jobsFor(kitDir, diskView(kitDir));
      const sameJobs = posted.kitDir === kitDir && now.every((job, index) => {
        const before = jobs[index];
        if (!job || !before) return job === before;
        const answer = results[index]!.answer;
        return JSON.stringify([job.roots, job.unreported, job.reported, job.self]) === JSON.stringify([before.roots, before.unreported, before.reported, before.self])
          && typeof answer !== "string" && answer.observed !== undefined;
      });
      // Asked through the compiler's file system calls, on generate's transpile worker when it runs one.
      const same = sameJobs && (await Promise.all(results.flatMap(({ answer }) => (typeof answer !== "string" && answer.observed ? [observationsStillHold(answer.observed)] : [])))).every(Boolean);
      if (same) return outcomesOf(kitDir, results);
      const again = startTsChecks(spawn);
      if (typeof again === "string") return [{ id: "tsc-strict", ok: true, skipped: again, ms: 0, output: "" }, { id: "kit-surfaces", ok: true, skipped: again, ms: 0, output: "" }];
      return again.run(kitDir);
    },
  };
}
