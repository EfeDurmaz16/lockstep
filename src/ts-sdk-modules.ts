import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { collectGrowth } from "./memory.js";
import { packageRoot } from "./package-root.js";
import { typescript } from "./typescript-lazy.js";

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
export function compileTsSdkModules(files: Record<string, string>, precompiled: PrecompiledModules = loadPrecompiledRuntime()): Record<string, string> {
  const emitted: Record<string, string> = {};
  for (const [path, source] of Object.entries(files)) {
    if (!path.startsWith("sdk/") || !path.endsWith(".ts")) continue;
    const base = `dist/${path.slice(0, -3)}`;
    // A vendored runtime module whose bytes are the ones Lockstep was built with: its output is the same in every
    // kit, compiled once when the table was made (scripts/pr6/runtime-ts-dist.mjs).
    const ready = precompiled.get(path);
    if (ready && ready.sha256 === sha256(source)) {
      emitted[`${base}.mjs`] = ready.mjs;
      emitted[`${base}.d.mts`] = ready.dmts;
      continue;
    }
    const text = rewriteImportExtensions(source, ".mjs");
    // Each pass parses the module again and leaves the tree behind (src/memory.ts).
    collectGrowth();
    emitted[`${base}.mjs`] = typescript().transpileModule(text, {
      compilerOptions: { module: typescript().ModuleKind.ESNext, target: typescript().ScriptTarget.ES2022, verbatimModuleSyntax: true },
      fileName: `${path.slice(0, -3)}.mts`,
      reportDiagnostics: false,
    }).outputText;
    collectGrowth();
    const declaration = typescript().transpileDeclaration(text, {
      compilerOptions: { target: typescript().ScriptTarget.ES2022 },
      fileName: `${path.slice(0, -3)}.mts`,
      reportDiagnostics: false,
    }).outputText;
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
  return emitted;
}

/** One module's compiled output, keyed by its kit path, for the source whose sha256 it names. */
export interface PrecompiledModule {
  readonly sha256: string;
  readonly mjs: string;
  readonly dmts: string;
}
export type PrecompiledModules = ReadonlyMap<string, PrecompiledModule>;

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

let runtimeTable: PrecompiledModules | undefined;

/**
 * The precompiled runtime modules, or none when the table is missing, unreadable, or made by another compiler
 * version. Each entry is used only for the exact source bytes it was compiled from, so a stale table costs time,
 * never output.
 */
export function loadPrecompiledRuntime(root = packageRoot()): PrecompiledModules {
  if (runtimeTable) return runtimeTable;
  let table: PrecompiledModules = new Map();
  const file = join(root, RUNTIME_DIST_FILE);
  try {
    if (existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as RuntimeDistTable;
      if (parsed.typescript === typescript().version) table = new Map(parsed.modules.map(({ path, ...entry }) => [path, entry] as const));
    }
  } catch {
    table = new Map();
  }
  return (runtimeTable = table);
}
