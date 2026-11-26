/**
 * The child process behind generate's default TypeScript gate (src/emit/ts-check.ts). generate starts it,
 * through the Spawner, before it generates the kit. Meanwhile the child loads the compiler and parses and binds the
 * standard library and node's types. Then it waits for its job file. The job names the written kit's root files and which files to
 * report. The child prints the diagnostics as one JSON line and exits.
 *
 * Self-contained on purpose: it imports only node built-ins and the compiler, so the compiled dist/ module runs
 * as is, and under the test runner the TypeScript source runs with its types stripped.
 *
 * Input (stdin, JSON): { options, typeRoot, jobFile }. The job file (JSON) is
 * { kitDir, roots, unreported, reported? } (kit-relative paths), or { abort: true }.
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, sep } from "node:path";
import type * as TypeScript from "typescript";

interface ChildInput {
  readonly options: Readonly<Record<string, unknown>>;
  readonly typeRoot: string;
  readonly jobFile: string;
}

interface Job {
  readonly abort?: boolean;
  readonly kitDir: string;
  readonly roots: readonly string[];
  readonly unreported: readonly string[];
  readonly reported?: readonly string[];
}

/** A root that exists only in memory, for the warm-up program. */
const WARM_ROOT = "/__lockstep_typecheck_warm__.ts";

function forward(path: string): string {
  return sep === "/" ? path : Array.from(path, (char) => (char === "\\" ? "/" : char)).join("");
}

function readStdin(): string {
  return readFileSync(0, "utf8");
}

function waitFor(path: string): Promise<Job> {
  return new Promise((resolve) => {
    const poll = () => {
      if (existsSync(path)) {
        try {
          resolve(JSON.parse(readFileSync(path, "utf8")) as Job);
          return;
        } catch {
          // The parent writes the job to a temporary name and renames it, so a parse error is a torn read: retry.
        }
      }
      setTimeout(poll, 4);
    };
    poll();
  });
}

async function main(): Promise<void> {
  const input = JSON.parse(readStdin()) as ChildInput;
  const ts = createRequire(import.meta.url)("typescript") as typeof TypeScript;
  const converted = ts.convertCompilerOptionsFromJson({ ...input.options, typeRoots: [input.typeRoot], noEmit: true }, "/");
  if (converted.errors.length) throw new Error(converted.errors.map((error) => ts.flattenDiagnosticMessageText(error.messageText, " ")).join("; "));
  const options = converted.options;
  const host = ts.createCompilerHost(options, true);
  const libraryDir = forward(join(ts.getDefaultLibFilePath(options), ".."));
  // Library files (the standard library, everything under node_modules) are parsed and bound once, by the warm-up.
  const isLibrary = (fileName: string) => fileName.endsWith(".d.ts") && (fileName.includes("/node_modules/") || fileName.startsWith(libraryDir));
  const library = new Map<string, TypeScript.SourceFile>();
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, languageVersion, onError, shouldCreate) => {
    if (fileName === WARM_ROOT) return ts.createSourceFile(fileName, "export {};\n", languageVersion);
    if (!isLibrary(fileName)) return read(fileName, languageVersion, onError, shouldCreate);
    let file = library.get(fileName);
    if (!file) {
      file = read(fileName, languageVersion, onError, shouldCreate);
      if (file) library.set(fileName, file);
    }
    return file;
  };
  const exists = host.fileExists.bind(host);
  host.fileExists = (fileName) => fileName === WARM_ROOT || exists(fileName);
  // An empty module as the only root: the program loads the libraries and node's types, and the checker binds them.
  // (Checking Lockstep's runtime source here as well, to compile the checker's hot paths, made generate slower:
  // three processes doing it competed with generation for the cores.)
  ts.createProgram({ rootNames: [WARM_ROOT], options, host }).getGlobalDiagnostics();

  const job = await waitFor(input.jobFile);
  if (job.abort) return;
  const started = performance.now();
  const at = (rel: string) => forward(join(job.kitDir, rel));
  const program = ts.createProgram({ rootNames: job.roots.map(at), options, host });
  const skip = new Set(job.unreported.map(at));
  const only = job.reported ? new Set(job.reported.map(at)) : undefined;
  const all: TypeScript.Diagnostic[] = [...program.getOptionsDiagnostics(), ...program.getGlobalDiagnostics()];
  let files = 0;
  for (const file of program.getSourceFiles()) {
    if (file.isDeclarationFile && isLibrary(file.fileName)) continue;
    if (only ? !only.has(file.fileName) : skip.has(file.fileName)) continue;
    files += 1;
    all.push(...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file));
  }
  const diagnostics = all.map((diagnostic) => {
    const position = diagnostic.file && diagnostic.start !== undefined ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start) : undefined;
    return {
      file: diagnostic.file ? forward(relative(job.kitDir, diagnostic.file.fileName)) : "",
      line: position ? position.line + 1 : 0,
      column: position ? position.character + 1 : 0,
      code: diagnostic.code,
      message: ts.flattenDiagnosticMessageText(diagnostic.messageText, " "),
    };
  });
  process.stdout.write(`${JSON.stringify({ diagnostics, files, ms: performance.now() - started })}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
});
