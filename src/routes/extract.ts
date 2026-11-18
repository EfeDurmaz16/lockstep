import type { LanguageId } from "../lang.js";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import { collectTypeIndex, extractJsFile } from "./extract-js.js";
import { extractLexicalFile, type LexLanguage } from "./extract-lexical.js";
import { extractPythonFiles } from "./extract-python.js";
import { computeCoverage, confidenceOf } from "./coverage.js";
import { finalizeCandidates, groupOperations } from "./finalize.js";
import type { Candidate, MethodDecl, PackageIdentity, RouteExtraction, UnparsedSite } from "./types.js";

const EXTENSIONS: Record<string, LanguageId> = {
  ".ts": "ts", ".mts": "ts", ".cts": "ts", ".tsx": "ts",
  ".js": "js", ".mjs": "js", ".cjs": "js", ".jsx": "js",
  ".py": "python",
  ".go": "go",
  ".php": "php",
  ".rb": "ruby",
  ".java": "java",
};

const SKIP_DIRS = new Set([
  "node_modules", "vendor", ".git", "test", "tests", "__tests__", "spec", "specs", "testdata", "example", "examples",
  "sample", "samples", "docs", "doc", "coverage", ".github", "fixtures", "__pycache__", ".venv", "venv", "site-packages",
  "target", ".gradle", "e2e", "benchmarks", "scripts", "__mocks__", "mocks",
]);

const BUILD_DIRS = new Set(["dist", "build", "out", "lib-cjs", "esm", "cjs", "umd"]);

function isTestFile(name: string): boolean {
  return /(\.|_)(test|spec)\.[a-z]+$/i.test(name) || /_test\.(go|py|rb)$/.test(name) || /Test\.(java|php)$/.test(name) || /^test_.*\.py$/.test(name) || /\.d\.[cm]?ts$/.test(name) || /\.min\.js$/.test(name) || /^(setup|conftest)\.py$/.test(name) || /\.(config|conf)\.[cm]?[jt]s$/.test(name);
}

export interface ScanOptions {
  /** Restrict the scan to these languages. */
  languages?: LanguageId[];
  /** Label for reports; defaults to the package name or the folder name. */
  label?: string;
  /** The source string the user typed, recorded verbatim in the output. */
  source?: string;
}

interface Listed {
  path: string;
  rel: string;
  language: LanguageId;
  built: boolean;
}

function listFiles(root: string): Listed[] {
  const out: Listed[] = [];
  const stat = statSync(root);
  if (stat.isFile()) {
    const language = EXTENSIONS[extname(root)];
    return language ? [{ path: root, rel: basename(root), language, built: false }] : [];
  }
  const walk = (dir: string, built: boolean): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith(".") && entry.name !== ".") continue;
      const full = join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        // A Java or Go source tree may legitimately contain a package named "example"; only the
        // conventional top-level noise is skipped by name everywhere.
        if (SKIP_DIRS.has(entry.name.toLowerCase())) continue;
        walk(full, built || BUILD_DIRS.has(entry.name));
        continue;
      }
      if (!entry.isFile() || isTestFile(entry.name)) continue;
      // Old Java SDKs ship a copy of a JSON library in their source tree; it is not the SDK's surface.
      if (/(^|\/)(org\/json|com\/google\/gson|org\/apache\/commons)\//.test(relative(root, full).split(sep).join("/"))) continue;
      const language = EXTENSIONS[extname(entry.name)];
      if (!language) continue;
      if (statSync(full).size > 8 * 1024 * 1024) continue;
      out.push({ path: full, rel: relative(root, full).split(sep).join("/"), language, built });
    }
  };
  walk(root, false);
  return out;
}

/** Folder names that hold a build of the same source in some module format. */
const FORMAT_DIRS = new Set(["dist", "build", "out", "lib-cjs", "lib-esm", "esm", "cjs", "umd", "es", "es6", "module", "commonjs", "mjs"]);

/**
 * The path a JS or TS file would have in its source tree: build folders, a top-level src/, the
 * extension and format infixes removed. src/resources/files.ts, resources/files.mjs,
 * dist/esm/resources/files.js and dist/index.esm.js all reduce to the same stem as their twins.
 */
function sourceStem(rel: string, sourceRoot: string | undefined): string {
  const parts = rel.split("/");
  let start = 0;
  while (start < parts.length - 1 && FORMAT_DIRS.has(parts[start]!)) start += 1;
  // One top-level folder (src/, else lib/) holds the tree the builds mirror. Only that one is
  // removed: npm:openai ships src/lib/polling.ts and its build lib/polling.mjs, which must meet.
  if (start === 0 && parts.length > 1 && parts[0] === sourceRoot) start = 1;
  return parts.slice(start).join("/").replace(/\.(d\.)?[cm]?[jt]sx?$/, "").replace(/\.(esm|cjs|umd|min|es|es5|es6|module|browser|node|mjs|development|production)$/i, "");
}

/**
 * Pick the files that are the SDK's own source. When hand-written source and build output are both
 * present the build output is dropped, and when a package ships the same module in several
 * formats or folders (index.mjs and index.cjs, dist/index.esm.js and dist/index.cjs, src/x.ts and
 * a compiled x.mjs next to it) only one copy is read, so every call site is counted once.
 */
function selectFiles(files: Listed[]): Listed[] {
  const jsLike = (file: Listed): boolean => file.language === "js" || file.language === "ts";
  // A small file at the package root (index.js: module.exports = require('./dist/client')) is an
  // entry stub, not a source tree; it must not discard the build that holds the implementation.
  const isEntryStub = (file: Listed): boolean => !file.rel.includes("/") && statSync(file.path).size < 1024;
  const hasSource = files.some((file) => jsLike(file) && !file.built && !isEntryStub(file));
  const sourceRoot = files.some((file) => jsLike(file) && file.rel.startsWith("src/")) ? "src" : files.some((file) => jsLike(file) && file.rel.startsWith("lib/")) ? "lib" : undefined;
  const kept = files.filter((file) => !jsLike(file) || !file.built || !hasSource);
  // TypeScript first, then .mjs/esm, then .js, then .cjs; source before build; shorter paths first.
  const rank = (file: Listed): number =>
    (file.language === "ts" ? 0 : file.rel.endsWith(".mjs") || /\.esm\./.test(file.rel) ? 10 : file.rel.endsWith(".cjs") ? 30 : 20) + (file.built ? 5 : 0) + (file.rel.startsWith("src/") ? 0 : 1);
  const byStem = new Map<string, Listed>();
  const others: Listed[] = [];
  for (const file of kept) {
    if (!jsLike(file)) {
      others.push(file);
      continue;
    }
    const stem = sourceStem(file.rel, sourceRoot);
    const current = byStem.get(stem);
    if (!current || rank(file) < rank(current) || (rank(file) === rank(current) && file.rel.length < current.rel.length)) byStem.set(stem, file);
  }
  return [...others, ...byStem.values()].sort((a, b) => a.rel.localeCompare(b.rel));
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
  const goMod = [join(dir, "go.mod"), ...safeDirs(dir).map((child) => join(dir, child, "go.mod"))].map((path) => ({ path, text: readIfExists(path) })).filter((entry) => entry.text);
  if (goMod.length) {
    // The deepest module path wins: a v2 folder is the current major version.
    const best = goMod.map((entry) => ({ path: entry.path, module: /^module\s+(\S+)/m.exec(entry.text!)?.[1] })).filter((entry) => entry.module).sort((a, b) => b.module!.length - a.module!.length)[0];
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
    return readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && !SKIP_DIRS.has(entry.name)).map((entry) => entry.name);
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

/** ISO date of the last commit when the folder is a git checkout. Read only. */
export function lastCommitDate(root: string): string | undefined {
  const dir = statSync(root).isDirectory() ? root : resolve(root, "..");
  if (!existsSync(join(dir, ".git"))) return undefined;
  try {
    const out = execFileSync("git", ["-C", dir, "log", "-1", "--format=%cI"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return out || undefined;
  } catch {
    return undefined;
  }
}

/** The source files extractRoutes reads under `root`, with paths relative to it. */
export function sourceFiles(root: string, languages?: LanguageId[]): { path: string; rel: string; language: LanguageId }[] {
  const wanted = languages ? new Set(languages) : undefined;
  return selectFiles(listFiles(resolve(root))).filter((file) => !wanted || wanted.has(file.language)).map(({ path, rel, language }) => ({ path, rel, language }));
}

/** Extract every HTTP call site from the SDK source at `root` (a folder or one file). */
export function extractRoutes(root: string, options: ScanOptions = {}): RouteExtraction {
  const absolute = resolve(root);
  const wanted = options.languages ? new Set(options.languages) : undefined;
  let files = selectFiles(listFiles(absolute)).filter((file) => !wanted || wanted.has(file.language));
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

  const scripts = files.filter((file) => file.language === "ts" || file.language === "js").map((file) => ({ ...file, text: readFileSync(file.path, "utf8") }));
  const types = collectTypeIndex(scripts.map((file) => ({ file: file.rel, text: file.text })));
  for (const file of scripts) {
    const result = extractJsFile(file.rel, file.text, file.language, types);
    candidates.push(...result.candidates);
    errors.push(...result.errors);
    methods.push(...(result.methods ?? []));
  }

  const python = files.filter((file) => file.language === "python");
  if (python.length) {
    const result = extractPythonFiles(python);
    if (result) {
      candidates.push(...result.candidates);
      errors.push(...result.errors);
      methods.push(...(result.methods ?? []));
    } else {
      notes.push("python3 was not found, so Python files were not read. Install Python 3.9 or newer and run again.");
      for (const file of python) errors.push({ file: file.rel, line: 1, callee: "", method: "", reason: "parse-error", snippet: "python3 not available", language: "python" });
    }
  }

  for (const file of files) {
    if (file.language !== "go" && file.language !== "php" && file.language !== "ruby" && file.language !== "java") continue;
    const result = extractLexicalFile(file.rel, readFileSync(file.path, "utf8"), file.language as LexLanguage);
    candidates.push(...result.candidates);
    errors.push(...result.errors);
    methods.push(...(result.methods ?? []));
  }

  const duplicates = dropDuplicateFiles(candidates);
  if (duplicates.dropped.length) {
    notes.push(`${duplicates.dropped.length} file(s) repeat another file's calls exactly (a second build of the same module) and were not counted: ${duplicates.dropped.slice(0, 5).join(", ")}${duplicates.dropped.length > 5 ? ", ..." : ""}.`);
    const droppedSet = new Set(duplicates.dropped);
    candidates.splice(0, candidates.length, ...candidates.filter((candidate) => !droppedSet.has(candidate.file)));
    methods.splice(0, methods.length, ...methods.filter((method) => !droppedSet.has(method.file)));
  }
  const { callSites, unparsed, wrappers, transportMethods, transportNames } = finalizeCandidates(candidates);
  const allUnparsed = [...errors, ...unparsed];
  const coverage = computeCoverage({ methods, callSites, unparsed: allUnparsed, transportMethods, transportNames });
  const languages = [...new Set(callSites.map((site) => site.language))].sort();
  const pkg = detectPackage(absolute);
  const commit = lastCommitDate(absolute);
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
    ...(commit ? { lastCommit: commit } : {}),
    callSites,
    operations: groupOperations(callSites),
    unparsed: allUnparsed,
    wrappers,
    coverage,
    confidence: confidenceOf(callSites.length, allUnparsed.length, coverage),
    notes,
  };
}
