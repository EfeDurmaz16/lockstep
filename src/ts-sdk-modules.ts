import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { startTranspiles, type TranspileJob } from "./ts-transpile.js";
import { typescriptVersion } from "./typescript-lazy.js";

/**
 * Compile a kit's TypeScript module tree (`sdk/**`) to ESM with declarations, one output file per module, in
 * memory. The native TypeScript pack (src/emit/ts/package.ts) ships the result as the kit's `dist/sdk/**`.
 * Its relative `.ts` specifiers become `.mjs`.
 */

function rewriteImportExtensions(source: string, extension: string): string {
  return source.replace(/(from\s+")(\.{1,2}\/[^"]+)\.ts(")/g, `$1$2${extension}$3`);
}

/**
 * Compile the module tree to ESM, one output file per module, so a bundler can drop
 * every resource the application never imports. Declarations sit next to each file.
 */
export function compileTsSdkModules(files: Record<string, string>, precompiled?: PrecompiledRuntime): Record<string, string> {
  return startTsSdkModules(files, precompiled)();
}

/**
 * compileTsSdkModules in two steps: the compiles start now (on generate's transpile workers, src/ts-transpile.ts),
 * and the returned function waits for them and returns the files.
 */
export function startTsSdkModules(files: Record<string, string>, precompiled?: PrecompiledRuntime): () => Record<string, string> {
  // Made by another compiler, the table's output could differ from this one's: compile everything.
  const ready = precompiled && precompiled.typescript === typescriptVersion() ? precompiled.modules : undefined;
  /** Each module in file order: its precompiled output, or the index of its two jobs. */
  const modules: { base: string; path: string; ready?: PrecompiledModule; job?: number }[] = [];
  const jobs: TranspileJob[] = [];
  for (const [path, source] of Object.entries(files)) {
    if (!path.startsWith("sdk/") || !path.endsWith(".ts")) continue;
    const base = `dist/${path.slice(0, -3)}`;
    // A vendored runtime module whose bytes are the ones Lockstep was built with: its output is the same in every
    // kit, compiled once when the table was made (scripts/pr6/runtime-ts-dist.mjs).
    const entry = ready?.get(path);
    if (entry && entry.sha256 === sha256(source)) {
      modules.push({ base, path, ready: entry });
      continue;
    }
    const text = rewriteImportExtensions(source, ".mjs");
    const fileName = `${path.slice(0, -3)}.mts`;
    modules.push({ base, path, job: jobs.length });
    jobs.push({ source: text, fileName, emit: "esnext", verbatimModuleSyntax: true }, { source: text, fileName, emit: "declaration" });
  }
  const started = startTranspiles(jobs);
  let done: Record<string, string> | undefined;
  return () => {
    if (done) return done;
    const texts = started();
    const emitted: Record<string, string> = {};
    for (const { base, path, ready, job } of modules) {
      if (ready) {
        emitted[`${base}.mjs`] = ready.mjs;
        emitted[`${base}.d.mts`] = ready.dmts;
        continue;
      }
      emitted[`${base}.mjs`] = texts[job!]!;
      const declaration = texts[job! + 1]!;
      // transpileDeclaration cannot infer: a declaration without an annotation becomes any,
      // and a strict consumer would never see the hole. Fail generation instead.
      const degraded = declaration
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/"(?:[^"\\\n]|\\.)*"/g, '""')
        .split("\n")
        .filter((line) => !/^\s*\/\//.test(line) && /(?:[:<|(,]\s*)any\b/.test(line));
      if (degraded.length) {
        throw new Error(`SDK module ${path} declares any (annotate it): ${degraded.map((line) => line.trim()).join("; ")}`);
      }
      emitted[`${base}.d.mts`] = declaration;
    }
    return (done = emitted);
  };
}

/** One module's compiled output, keyed by its kit path, for the source whose sha256 it names. */
export interface PrecompiledModule {
  readonly sha256: string;
  readonly mjs: string;
  readonly dmts: string;
}
/** The table as generation carries it (RuntimePack.precompiled): the compiler version and the modules by kit path. */
export interface PrecompiledRuntime {
  readonly typescript: string;
  readonly modules: ReadonlyMap<string, PrecompiledModule>;
}

/** The table's file: the vendored runtime's compiled output, made by scripts/pr6/runtime-ts-dist.mjs. */
export const RUNTIME_DIST_FILE = "src/data/runtime-ts-dist.json";

export interface RuntimeDistTable {
  /** The compiler that made the outputs; another version compiles every module itself. */
  readonly typescript: string;
  readonly modules: readonly ({ readonly path: string } & PrecompiledModule)[];
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Impure: reads the precompiled runtime table under the package root, or undefined when it is missing or
 * unreadable. Each entry is used only for the exact source bytes it was compiled from, so a stale table costs
 * time, never output.
 */
export function loadPrecompiledRuntime(packageRootDir: string): PrecompiledRuntime | undefined {
  try {
    const table = JSON.parse(readFileSync(join(packageRootDir, RUNTIME_DIST_FILE), "utf8")) as RuntimeDistTable;
    return { typescript: table.typescript, modules: new Map(table.modules.map(({ path, ...entry }) => [path, entry] as const)) };
  } catch {
    return undefined;
  }
}
