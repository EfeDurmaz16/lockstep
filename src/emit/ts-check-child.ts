/**
 * The child process behind generate's default TypeScript gate (src/emit/ts-check.ts). generate starts it,
 * through the Spawner, before it generates the kit. Meanwhile the child loads the compiler and parses and binds the
 * standard library and node's types. Then it waits for its job file. The job names the written kit's root files and which files to
 * report. The child prints the diagnostics as one JSON line and exits.
 *
 * Self-contained on purpose: it imports only node built-ins and the compiler, so the compiled dist/ module runs
 * as is, and under the test runner the TypeScript source runs with its types stripped.
 *
 * Input (the first argument, JSON): { options, typeRoot, jobFile }. The job file (JSON) is
 * { kitDir, roots, unreported, reported?, overlayFile?, self? } (kit-relative paths), or { abort: true }. `self`
 * resolves the kit's own package name to its SDK source.
 *
 * An early job (src/emit/ts-check.ts TsChecks.early) comes before the kit is written: its overlay file holds the files
 * as the folder will hold them ({ files, present }: kit-relative path to text, and the other files the written kit
 * will hold, whose text no check reads), and every other path is read from disk. The child then answers with every file
 * system question it asked outside the standard library and node's types, with the answer it got, so the parent
 * can tell whether the written kit gives the same answers (the compiler's result is a function of them).
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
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
  readonly overlayFile?: string;
  readonly self?: { readonly name: string; readonly source: string };
}

type Observation = readonly [kind: "file" | "read" | "dir" | "dirs" | "realpath", path: string, answer: string];

/** A root that exists only in memory, for the warm-up program. */
const WARM_ROOT = "/__lockstep_typecheck_warm__.ts";

function forward(path: string): string {
  return sep === "/" ? path : Array.from(path, (char) => (char === "\\" ? "/" : char)).join("");
}

/** The real path of `path`: its nearest folder on disk resolved, then the rest as written (the kit may not exist yet). */
function realRoot(path: string): string {
  let base = path;
  while (dirname(base) !== base && !existsSync(base)) base = dirname(base);
  try {
    return forward(join(realpathSync(base), relative(base, path)));
  } catch {
    return forward(path);
  }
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
  const input = JSON.parse(process.argv[2] ?? "") as ChildInput;
  const ts = createRequire(import.meta.url)("typescript") as typeof TypeScript;
  const converted = ts.convertCompilerOptionsFromJson({ ...input.options, typeRoots: [input.typeRoot], noEmit: true }, "/");
  if (converted.errors.length) throw new Error(converted.errors.map((error) => ts.flattenDiagnosticMessageText(error.messageText, " ")).join("; "));
  const options = converted.options;
  const host = ts.createCompilerHost(options, true);
  // Parse JSDoc as tsc does (its command line sets this mode): in a .ts or .d.ts file only the comments that can
  // give a type error. The standard library and node's types are mostly doc comments, so this cuts their parse
  // time, and no diagnostic changes: `tsc -p tsconfig.sdk.json` parses the same way.
  host.jsDocParsingMode = ts.JSDocParsingMode.ParseForTypeErrors;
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
  // An early job's overlay and what the job asked the file system (both unset until an early job arrives).
  let overlay: Map<string, string> | undefined;
  let overlayDirs: Map<string, Set<string>> | undefined;
  let overlayPresent: Set<string> | undefined;
  let observed: Map<string, Observation> | undefined;
  const typeRoot = forward(input.typeRoot);
  const fixed = (path: string) => path.startsWith(libraryDir) || path.startsWith(`${typeRoot}/`);
  const note = (kind: Observation[0], path: string, answer: string): string => {
    if (observed && !fixed(path)) observed.set(`${kind}\0${path}`, [kind, path, answer]);
    return answer;
  };
  const exists = host.fileExists.bind(host);
  host.fileExists = (fileName) => {
    if (fileName === WARM_ROOT) return true;
    return note("file", fileName, String(overlay?.has(fileName) || overlayPresent?.has(fileName) || exists(fileName))) === "true";
  };
  const readText = host.readFile.bind(host);
  host.readFile = (fileName) => {
    const text = overlay?.get(fileName) ?? readText(fileName);
    note("read", fileName, text === undefined ? "" : `=${createHash("sha256").update(text).digest("hex")}`);
    return text;
  };
  const directoryExists = host.directoryExists?.bind(host) ?? ts.sys.directoryExists;
  host.directoryExists = (path) => note("dir", path, String(Boolean(overlayDirs?.has(path)) || directoryExists(path))) === "true";
  const getDirectories = host.getDirectories?.bind(host) ?? ts.sys.getDirectories;
  host.getDirectories = (path) => {
    const found = [...new Set([...(directoryExists(path) ? getDirectories(path) : []), ...(overlayDirs?.get(path) ?? [])])].sort();
    note("dirs", path, JSON.stringify(found));
    return found;
  };
  const realpath = host.realpath?.bind(host);
  host.realpath = (path) => {
    let answer = realpath ? realpath(path) : path;
    // A path only the overlay has: the real path of its nearest folder on disk, then the rest as written.
    if (overlay && answer === path && !exists(path) && !directoryExists(path)) {
      let base = path;
      while (dirname(base) !== base && !directoryExists(base)) base = dirname(base);
      if (realpath && directoryExists(base)) answer = forward(join(realpath(base), relative(base, path)));
    }
    return note("realpath", path, answer);
  };
  // An empty module as the only root: the program loads the libraries and node's types, and the checker binds them.
  // (Checking Lockstep's runtime source here as well, to compile the checker's hot paths, made generate slower:
  // three processes doing it competed with generation for the cores.)
  ts.createProgram({ rootNames: [WARM_ROOT], options, host }).getGlobalDiagnostics();
  const readyAt = Date.now();

  const job = await waitFor(input.jobFile);
  if (job.abort) return;
  const started = performance.now();
  const at = (rel: string) => forward(join(resolve(job.kitDir), rel));
  if (job.overlayFile) {
    const { files, present } = JSON.parse(readFileSync(job.overlayFile, "utf8")) as { files: Record<string, string>; present: readonly string[] };
    // The compiler asks for a file under node_modules (a vendored package) by its real path, so every overlay path
    // is known under the kit's real root as well (/tmp is /private/tmp on macOS), as host.realpath spells it.
    const roots = [...new Set([forward(resolve(job.kitDir)), realRoot(resolve(job.kitDir))])];
    const under = (rel: string) => roots.map((root) => `${root}/${rel}`);
    overlay = new Map(Object.entries(files).flatMap(([rel, text]) => under(rel).map((path) => [path, text] as const)));
    overlayPresent = new Set(present.flatMap(under));
    overlayDirs = new Map();
    for (const kitRoot of roots) {
      for (const path of [...overlay.keys(), ...overlayPresent]) {
        if (!path.startsWith(`${kitRoot}/`)) continue;
        for (let child = path, parent = dirname(path); child !== kitRoot && parent.length >= kitRoot.length; child = parent, parent = dirname(parent)) {
          if (!overlayDirs.has(parent)) overlayDirs.set(parent, new Set());
          if (child !== path) overlayDirs.get(parent)!.add(basename(child));
        }
      }
    }
    observed = new Map();
  }
  const jobOptions = job.self ? { ...options, paths: { [job.self.name]: [at(job.self.source)] } } : options;
  const program = ts.createProgram({ rootNames: job.roots.map(at), options: jobOptions, host });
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
  process.stdout.write(`${JSON.stringify({ diagnostics, files, ms: performance.now() - started, readyAt, ...(observed ? { observed: [...observed.values()] } : {}) })}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
});
