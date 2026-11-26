/**
 * generate's default TypeScript gate: the strict typecheck of the written kit, offline, with the compiler's
 * start-up cost moved off the critical path. Before generation starts, generate starts one checker process
 * per share (src/emit/ts-check-child.ts) through the Spawner. Each one loads the compiler and parses and binds
 * the standard library and node's types while the kit is generated (processes, not worker threads: a worker's
 * heap adds to generate's peak memory, a child's does not). Once the kit is written, each share gets its
 * job:
 *
 *   tsc-strict     the kit's tsconfig.sdk.json settings (the strictest consumer: exactOptionalPropertyTypes,
 *                  noUncheckedIndexedAccess) over sdk/**, sdk.ts and tests/ts, the files `tsc -p
 *                  tsconfig.sdk.json` reads, with skipLibCheck (no library file is generated)
 *   kit-surfaces   strict over the CLI and MCP modules, which call into the SDK, in two processes (cli.ts; the
 *                  MCP modules and sdk.ts), because those are the largest files of a kit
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
import { checkConfig } from "./ts/package.js";

/** The TypeScript files the CLI and MCP emitters write; each imports the SDK. */
export const SURFACE_FILES = ["sdk.ts", "cli.ts", "mcp.ts", "mcp-server.ts"] as const;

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
  /** Check the written kit. Each process answers once; run stops them all. */
  run(kitDir: string): Promise<TsCheckOutcome[]>;
  /** Stops the processes without a job (generation failed). Safe to call more than once. */
  close(): void;
}

interface Share {
  readonly id: TsCheckId;
  readonly options: Readonly<Record<string, unknown>>;
  /** Kit-relative roots, or undefined when the kit has none of them. */
  roots(kitDir: string): string[] | undefined;
  /** Report only the roots (the surfaces); otherwise every file of the program but the vendored runtime. */
  readonly rootsOnly: boolean;
}

/** Kit-relative .ts files under `dir`, sorted. */
function tsFiles(kitDir: string, dir: string, out: string[] = []): string[] {
  const full = join(kitDir, dir);
  if (!existsSync(full)) return out;
  for (const name of readdirSync(full).sort()) {
    const rel = `${dir}/${name}`;
    if (statSync(join(kitDir, rel)).isDirectory()) tsFiles(kitDir, rel, out);
    else if (name.endsWith(".ts") && !name.endsWith(".d.ts")) out.push(rel);
  }
  return out;
}

function present(kitDir: string, names: readonly string[]): string[] | undefined {
  const found = names.filter((name) => existsSync(join(kitDir, name)));
  return found.length ? found : undefined;
}

function shares(): Share[] {
  const sdk = (checkConfig() as { compilerOptions: Record<string, unknown> }).compilerOptions;
  return [
    {
      id: "tsc-strict",
      options: { ...sdk, skipLibCheck: true },
      roots: (kitDir) => {
        const files = [...tsFiles(kitDir, "sdk"), ...(existsSync(join(kitDir, "sdk.ts")) ? ["sdk.ts"] : []), ...tsFiles(kitDir, "tests/ts")];
        return files.length ? files : undefined;
      },
      rootsOnly: false,
    },
    { id: "kit-surfaces", options: SURFACE_OPTIONS, roots: (kitDir) => present(kitDir, ["cli.ts"]), rootsOnly: true },
    { id: "kit-surfaces", options: SURFACE_OPTIONS, roots: (kitDir) => present(kitDir, SURFACE_FILES.filter((name) => name !== "cli.ts")), rootsOnly: true },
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
function vendoredRuntime(kitDir: string, files: readonly string[]): string[] {
  const source = join(packageRoot(), RUNTIME_SOURCE);
  return files.filter((rel) => {
    if (!rel.startsWith(`${VENDORED_ROOT}/`)) return false;
    const own = join(source, rel.slice(VENDORED_ROOT.length + 1));
    return existsSync(own) && readFileSync(own, "utf8") === readFileSync(join(kitDir, rel), "utf8");
  });
}

interface Answer {
  readonly diagnostics: readonly { file: string; line: number; column: number; code: number; message: string }[];
  readonly ms: number;
  readonly readyAt: number;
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
    const result = spawn.run(process.execPath, [child, input], { cwd: scratch, timeoutMs: CHECK_TIMEOUT_MS, signal: abort.signal });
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
  return {
    close() {
      if (done) return;
      for (const entry of running) post(entry.jobFile, { abort: true });
      abort.abort();
      void Promise.allSettled(running.map((entry) => entry.result)).then(finish);
    },
    async run(kitDir: string): Promise<TsCheckOutcome[]> {
      const unreported = vendoredRuntime(kitDir, tsFiles(kitDir, "sdk"));
      const results = await Promise.all(
        running.map(async ({ share, jobFile, result }) => {
          const roots = share.roots(kitDir);
          post(jobFile, roots ? { kitDir, roots, unreported, ...(share.rootsOnly ? { reported: roots } : {}) } : { abort: true });
          const answer = answerOf(await result);
          return { id: share.id, ran: roots !== undefined, answer };
        }),
      );
      finish();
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
    },
  };
}
