import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { LANGUAGES, type LanguageId } from "../lang.js";
import { goModuleOf, isSkippedDir, listSourceFiles, sourceText, type SourceFile } from "../read/files.js";
import { readSdkIsolated } from "../read/isolate.js";
import { toRouteExtraction } from "../read/legacy/routes-view.js";
import type { Spawner } from "../runtime/spawn.js";
import { extractLexicalFile } from "./extract-lexical.js";
import { extractPythonFiles, PYTHON_READER_TIMEOUT_MS, type PythonExtraction } from "./extract-python.js";
import { computeCoverage, legacyConfidence } from "./coverage.js";
import { finalizeCandidates, groupOperations } from "./finalize.js";
import type { Candidate, MethodDecl, PackageIdentity, RouteExtraction, UnparsedSite } from "./types.js";

/**
 * The languages the old extractors still read: the rows of LANGUAGES that say legacy. TypeScript and
 * JavaScript are read by the TypeScript compiler frontend only (src/read/frontends/ts.ts); asking for them
 * here reads nothing.
 */
const LEGACY_LANGUAGES = new Set<LanguageId>(LANGUAGES.filter((info) => info.legacy).map((info) => info.id));

export interface ScanOptions {
  /** Restrict the scan to these languages. */
  languages?: LanguageId[];
  /** Label for reports; defaults to the package name or the folder name. */
  label?: string;
  /** The source string the user typed, recorded verbatim in the output. */
  source?: string;
}

/** What the old extractors read, plus what the reader needs from them and RouteExtraction has no field for. */
export interface LegacyExtraction extends RouteExtraction {
  /** Every pass-through wrapper with its forwarding call (finalize.ts). */
  passThrough: Array<{ file: string; line: number; method: string }>;
  /**
   * Languages asked for whose old reader did not run (python3 missing, or killed at its timeout). They add no
   * unread site here: the reader then reads them with their frontend alone, which says what it could not read.
   */
  notRead: LanguageId[];
}

/**
 * Backstop for duplicate builds the folder rules miss: two files whose calls are the same list
 * (same method, transport and path, in order) are one module shipped twice. The later file is dropped.
 */
function dropDuplicateFiles(candidates: Candidate[]): { kept: Set<string>; dropped: string[] } {
  const byFile = new Map<string, string[]>();
  for (const candidate of candidates) {
    const list = byFile.get(candidate.file) ?? [];
    list.push(`${candidate.method}|${candidate.callee}|${candidate.rawPath ?? candidate.pathArgText ?? ""}`);
    byFile.set(candidate.file, list);
  }
  const seen = new Map<string, string>();
  const kept = new Set<string>();
  const dropped: string[] = [];
  for (const [file, list] of [...byFile.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const signature = list.join("\n");
    if (list.length >= 2 && seen.has(signature)) {
      dropped.push(file);
      continue;
    }
    seen.set(signature, file);
    kept.add(file);
  }
  return { kept, dropped };
}

function readIfExists(path: string): string | undefined {
  try {
    return existsSync(path) && statSync(path).isFile() ? readFileSync(path, "utf8") : undefined;
  } catch {
    return undefined;
  }
}

/** Read the package identity from whatever manifest the folder has. Never guesses a name. */
export function detectPackage(root: string): PackageIdentity | undefined {
  const dir = statSync(root).isDirectory() ? root : resolve(root, "..");
  const packageJson = readIfExists(join(dir, "package.json"));
  if (packageJson) {
    try {
      const parsed = JSON.parse(packageJson) as { name?: unknown; version?: unknown; private?: unknown };
      if (typeof parsed.name === "string" && parsed.private !== true) {
        return { registry: "npm", name: parsed.name, ...(typeof parsed.version === "string" ? { declaredVersion: parsed.version } : {}), manifest: "package.json" };
      }
    } catch {
      /* fall through to other manifests */
    }
  }
  const pyproject = readIfExists(join(dir, "pyproject.toml"));
  if (pyproject) {
    const section = /\[(?:project|tool\.poetry)\]([\s\S]*?)(?:\n\[|$)/.exec(pyproject)?.[1] ?? "";
    const name = /^\s*name\s*=\s*["']([^"']+)["']/m.exec(section)?.[1];
    const version = /^\s*version\s*=\s*["']([^"']+)["']/m.exec(section)?.[1];
    if (name) return { registry: "pypi", name, ...(version ? { declaredVersion: version } : {}), manifest: "pyproject.toml" };
  }
  const setupPy = readIfExists(join(dir, "setup.py"));
  if (setupPy) {
    const name = /\bname\s*=\s*["']([^"']+)["']/.exec(setupPy)?.[1];
    const version = /\bversion\s*=\s*["']([^"']+)["']/.exec(setupPy)?.[1];
    if (name) return { registry: "pypi", name, ...(version ? { declaredVersion: version } : {}), manifest: "setup.py" };
  }
  const setupCfg = readIfExists(join(dir, "setup.cfg"));
  if (setupCfg) {
    const name = /^\s*name\s*=\s*(\S+)/m.exec(setupCfg)?.[1];
    if (name) return { registry: "pypi", name, manifest: "setup.cfg" };
  }
  const pkgInfo = readIfExists(join(dir, "PKG-INFO"));
  if (pkgInfo) {
    const name = /^Name:\s*(\S+)/m.exec(pkgInfo)?.[1];
    const version = /^Version:\s*(\S+)/m.exec(pkgInfo)?.[1];
    if (name) return { registry: "pypi", name, ...(version ? { declaredVersion: version } : {}), manifest: "PKG-INFO" };
  }
  const composer = readIfExists(join(dir, "composer.json"));
  if (composer) {
    try {
      const parsed = JSON.parse(composer) as { name?: unknown; version?: unknown };
      if (typeof parsed.name === "string" && parsed.name.includes("/")) {
        return { registry: "packagist", name: parsed.name, ...(typeof parsed.version === "string" ? { declaredVersion: parsed.version } : {}), manifest: "composer.json" };
      }
    } catch {
      /* not JSON */
    }
  }
  const rootMod = readIfExists(join(dir, "go.mod"));
  // With a root go.mod, a child module counts only as a major-version folder (v2/go.mod): otel/go.mod or
  // examples/go.mod is another module next to the package (google/go-github ships github.com/google/go-github/otel/v92).
  const children = safeDirs(dir).filter((child) => !rootMod || /^v\d+$/.test(child));
  const goMod = [join(dir, "go.mod"), ...children.map((child) => join(dir, child, "go.mod"))].map((path) => ({ path, text: readIfExists(path) })).filter((entry) => entry.text);
  if (goMod.length) {
    // The deepest module path wins: a v2 folder is the current major version.
    const best = goMod.map((entry) => ({ path: entry.path, module: goModuleOf(entry.text!) })).filter((entry) => entry.module).sort((a, b) => b.module!.length - a.module!.length)[0];
    if (best?.module) return { registry: "go", name: best.module, manifest: relative(dir, best.path).split(sep).join("/") };
  }
  const gemspec = safeFiles(dir).find((name) => name.endsWith(".gemspec"));
  if (gemspec) {
    const text = readIfExists(join(dir, gemspec)) ?? "";
    const name = /\.name\s*=\s*["']([^"']+)["']/.exec(text)?.[1];
    const version = /\.version\s*=\s*["']([^"']+)["']/.exec(text)?.[1];
    if (name) return { registry: "rubygems", name, ...(version ? { declaredVersion: version } : {}), manifest: gemspec };
  }
  const pom = readIfExists(join(dir, "pom.xml"));
  if (pom) {
    const own = pom.replace(/<parent>[\s\S]*?<\/parent>/, "").replace(/<dependencies>[\s\S]*?<\/dependencies>/g, "").replace(/<build>[\s\S]*?<\/build>/g, "");
    const group = /<groupId>([^<]+)<\/groupId>/.exec(own)?.[1] ?? /<parent>[\s\S]*?<groupId>([^<]+)<\/groupId>/.exec(pom)?.[1];
    const artifact = /<artifactId>([^<]+)<\/artifactId>/.exec(own)?.[1];
    const version = /<version>([^<$]+)<\/version>/.exec(own)?.[1];
    if (group && artifact) return { registry: "maven", name: `${group.trim()}:${artifact.trim()}`, ...(version ? { declaredVersion: version.trim() } : {}), manifest: "pom.xml" };
  }
  return undefined;
}

function safeDirs(dir: string): string[] {
  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    const names = entries.map((entry) => entry.name);
    return entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && !isSkippedDir(entry.name, names)).map((entry) => entry.name);
  } catch {
    return [];
  }
}

function safeFiles(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name);
  } catch {
    return [];
  }
}

/** How long `git log -1` may take before the date is left out. */
const GIT_LOG_TIMEOUT_MS = 10_000;

/**
 * ISO date of the last commit when the folder is a git checkout. Read only. git runs through the runtime's
 * spawner (no shell, a scrubbed environment, a timeout); without one the default runtime's is used. A git
 * that is missing, fails or times out leaves the date out.
 */
export async function lastCommitDate(root: string, spawn?: Spawner): Promise<string | undefined> {
  const dir = statSync(root).isDirectory() ? root : resolve(root, "..");
  if (!existsSync(join(dir, ".git"))) return undefined;
  try {
    const spawner = spawn ?? (await import("../runtime/bootstrap.js")).defaultRuntime().spawn;
    const result = await spawner.run("git", ["-C", dir, "log", "-1", "--format=%cI"], { cwd: dir, timeoutMs: GIT_LOG_TIMEOUT_MS, outputCapBytes: 4096 });
    const out = result.exit === 0 && !result.timedOut ? result.stdout.trim() : "";
    return out || undefined;
  } catch {
    return undefined;
  }
}

/** The source files the extractors read under `root`, with paths relative to it. */
export function sourceFiles(root: string, languages?: LanguageId[]): { path: string; rel: string; language: LanguageId }[] {
  return listSourceFiles(root, languages ? { languages } : {}).files.map(({ path, rel, language }) => ({ path, rel, language }));
}

/**
 * Every HTTP call site of the SDK source at `root` (a folder or one file), read by src/read inside a
 * worker with a deadline, as the routes view of the SdkModel. A name-guessed verb is an unparsed site,
 * not a call site, and the confidence is the reader's judgment.
 */
export async function extractRoutes(root: string, options: ScanOptions & { deadlineMs?: number; maxHeapMb?: number } = {}): Promise<RouteExtraction> {
  const read = await readSdkIsolated(root, {
    ...(options.label ? { label: options.label } : {}),
    ...(options.languages ? { languages: options.languages } : {}),
    ...(options.deadlineMs !== undefined ? { deadlineMs: options.deadlineMs } : {}),
    ...(options.maxHeapMb !== undefined ? { maxHeapMb: options.maxHeapMb } : {}),
  });
  const extraction = toRouteExtraction(read.model);
  extraction.source = options.source ?? root;
  // git runs here, in the caller, never inside the reader.
  const commit = await lastCommitDate(resolve(root));
  if (commit) extraction.lastCommit = commit;
  return extraction;
}

/** The files of a listing the old extractors read in these languages (default: every language they read). */
function legacyFilesOf(listed: readonly SourceFile[], languages: readonly LanguageId[] | undefined): SourceFile[] {
  const wanted = languages ? new Set(languages) : undefined;
  return listed.filter((file) => LEGACY_LANGUAGES.has(file.language) && (!wanted || wanted.has(file.language)));
}

/** The Python files extractLegacy hands python3 for this listing and these languages. */
export function legacyPythonFiles(listed: readonly SourceFile[], languages?: readonly LanguageId[]): SourceFile[] {
  return legacyFilesOf(listed, languages).filter((file) => file.language === "python");
}

/**
 * The old extractors that are left: the python3 reader and the tokenizer for Go, PHP, Ruby and Java, for
 * the languages whose LANGUAGES row still says legacy. Read by src/read/legacy/from-extraction.ts, and by
 * adapt until its readers move onto the SdkModel. `files` is the listing the reader already made; without it
 * the root is listed here.
 */
export function extractLegacy(
  root: string,
  /** `python`: the python3 run over legacyPythonFiles, already made (startPythonFiles); it is not run again. */
  options: ScanOptions & { files?: readonly SourceFile[]; python?: { result: PythonExtraction | undefined } } = {},
): LegacyExtraction {
  const absolute = resolve(root);
  const listed = options.files ?? listSourceFiles(absolute).files;
  let files = legacyFilesOf(listed, options.languages);
  const candidates: Candidate[] = [];
  const errors: UnparsedSite[] = [];
  const methods: MethodDecl[] = [];
  const notes: string[] = [];
  // A Go repo that keeps v1 at the root and v2 in a v2/ folder holds two SDKs. Read the newest
  // major only, so one client is not counted twice.
  const majors = [...new Set(files.filter((file) => file.language === "go").map((file) => /^(v\d+)\//.exec(file.rel)?.[1]).filter((major): major is string => major !== undefined))]
    .sort((a, b) => Number(b.slice(1)) - Number(a.slice(1)));
  if (majors[0] && existsSync(join(absolute, majors[0], "go.mod"))) {
    const newest = majors[0];
    const dropped = files.filter((file) => file.language === "go" && !file.rel.startsWith(`${newest}/`)).length;
    files = files.filter((file) => file.language !== "go" || file.rel.startsWith(`${newest}/`));
    if (dropped) notes.push(`Go: read the ${newest}/ module only; ${dropped} file(s) of older major versions were skipped.`);
  }

  const push = <T>(into: T[], items: readonly T[]): void => {
    for (const item of items) into.push(item);
  };

  const notRead: LanguageId[] = [];
  const python = files.filter((file) => file.language === "python");
  if (python.length) {
    const result = options.python ? options.python.result : extractPythonFiles(python);
    if (result && !result.stopped) {
      push(candidates, result.candidates);
      push(errors, result.errors);
      push(methods, result.methods ?? []);
    } else {
      notRead.push("python");
      notes.push(
        result
          ? `The old python3 reader stopped after ${PYTHON_READER_TIMEOUT_MS / 1000} s and read no Python file; the Python frontend reads them alone.`
          : "python3 was not found, so the old Python reader did not run; the Python frontend reads the files alone. adapt maps a Python SDK through the old reader: install Python 3.9 or newer for it.",
      );
    }
  }

  for (const file of files) {
    if (file.language !== "go" && file.language !== "php" && file.language !== "ruby" && file.language !== "java") continue;
    const result = extractLexicalFile(file.rel, sourceText(file), file.language);
    push(candidates, result.candidates);
    push(errors, result.errors);
    push(methods, result.methods ?? []);
  }

  const duplicates = dropDuplicateFiles(candidates);
  let kept = candidates;
  let keptMethods = methods;
  if (duplicates.dropped.length) {
    notes.push(`${duplicates.dropped.length} file(s) repeat another file's calls exactly (a second build of the same module) and were not counted: ${duplicates.dropped.slice(0, 5).join(", ")}${duplicates.dropped.length > 5 ? ", ..." : ""}.`);
    const droppedSet = new Set(duplicates.dropped);
    kept = candidates.filter((candidate) => !droppedSet.has(candidate.file));
    keptMethods = methods.filter((method) => !droppedSet.has(method.file));
  }
  const { callSites, unparsed, wrappers, transportMethods, transportNames, passThrough } = finalizeCandidates(kept);
  const allUnparsed = [...errors, ...unparsed];
  const coverage = computeCoverage({ methods: keptMethods, callSites, unparsed: allUnparsed, transportMethods, transportNames });
  const languages = [...new Set(callSites.map((site) => site.language))].sort();
  const pkg = detectPackage(absolute);
  if (files.length === 0) notes.push("No source files in a supported language were found.");
  if (callSites.some((site) => site.language === "go" || site.language === "php" || site.language === "ruby" || site.language === "java")) {
    notes.push("Go, PHP, Ruby and Java are read with a tokenizer, not a full parser. Builder-style requests (OkHttp Request.Builder, Guzzle options arrays built far from the call) are reported as unparsed or not seen.");
  }
  return {
    schema: "lockstep.routes/v1",
    source: options.source ?? root,
    label: options.label ?? pkg?.name ?? basename(absolute),
    languages,
    filesScanned: files.length,
    ...(pkg ? { package: pkg } : {}),
    callSites,
    operations: groupOperations(callSites),
    unparsed: allUnparsed,
    wrappers,
    coverage,
    confidence: legacyConfidence(callSites.length, allUnparsed.length),
    notes,
    passThrough,
    notRead,
  };
}
