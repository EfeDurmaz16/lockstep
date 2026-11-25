// The source files a reader reads under a root: an iterative walk (explicit stack, no symlinks),
// the skip rules the route extractors have always used, one copy per module stem when a package
// ships its JavaScript in several builds, and a size policy that lists every file it does not read
// in `skipped`. Nothing is dropped in silence.
import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync, type Dirent } from "node:fs";
import { basename, join, posix, resolve } from "node:path";
import { languageOfFile, otherLanguageOfFile, type LanguageId } from "../lang.js";
import { lexSource, type LexedSource } from "./lex.js";
import type { SkippedFile, SourceRef } from "./model.js";

export interface SourceFile {
  path: string;
  rel: string;
  language: LanguageId;
  bytes: number;
  /** Inside a build output folder (dist, build, out, lib-cjs, esm, cjs, umd). */
  built: boolean;
  /** The file opens with a "generated, do not edit" header. */
  generatedHeader: boolean;
}

/** What the folder holds besides readable source, for the judgment of a source with nothing to read. */
export interface SourceArtifacts {
  /** Compiled artifacts: jar, class, dll, so, dylib, pyc, whl, aar, nupkg, wasm. */
  compiled: number;
  /** Minified JavaScript bundles (*.min.js), which are never read. */
  minified: number;
  /** TypeScript declaration files (*.d.ts), which hold no request. */
  declarations: number;
  /** A .gitmodules file at the root: the code may live in a submodule that is not checked out. */
  gitmodules: boolean;
  /** A build file that generates sources at build time (an OpenAPI or Stone generator plugin). */
  codegenPlugin?: SourceRef;
}

export interface ListedSources {
  files: SourceFile[];
  skipped: SkippedFile[];
  /** Files in source languages Lockstep has no LanguageId for, by language name. */
  otherLanguages: Record<string, number>;
  artifacts: SourceArtifacts;
}

/** Default size limit: larger files are listed in `skipped` with reason too-large. */
export const MAX_FILE_BYTES = 64 * 1024 * 1024;

const SKIP_DIRS = new Set([
  "node_modules", "vendor", ".git", "test", "tests", "__tests__", "spec", "specs", "testdata", "example", "examples",
  "sample", "samples", "sample_app", "sample-app", "docs", "doc", "coverage", ".github", "fixtures", "__pycache__", ".venv", "venv",
  "site-packages", "target", ".gradle", "e2e", "benchmarks", "scripts", "__mocks__", "mocks",
]);

/**
 * True for a folder name the walk does not enter (tests, examples, vendored code, tool caches). `siblings`
 * are the names next to the folder: bin/ and obj/ are .NET build output only beside a project file
 * (Foo.csproj, Foo.sln); elsewhere bin/ holds code (a Node CLI's "bin" entry, Ruby and Python scripts).
 */
export function isSkippedDir(name: string, siblings?: readonly string[]): boolean {
  if (SKIP_DIRS.has(name.toLowerCase()) || DOTNET_NON_SDK_PROJECT.test(name)) return true;
  return DOTNET_BUILD_DIRS.has(name) && siblings !== undefined && siblings.some((sibling) => DOTNET_PROJECT_FILE.test(sibling));
}

/** A .NET project or solution file, next to which dotnet build writes bin/ and obj/. */
const DOTNET_PROJECT_FILE = /\.(csproj|fsproj|vbproj|sln)$/i;

/** A .NET test, sample or benchmark project folder (Contentful.Core.Tests, EasyPost.Tests, Xero.NetStandard.OAuth2.Test). */
const DOTNET_NON_SDK_PROJECT = /^[A-Za-z][\w]*(\.[A-Za-z][\w]*)*\.(Tests?|UnitTests?|IntegrationTests?|FunctionalTests?|AcceptanceTests?|Specs|Benchmarks?|Samples?|Examples?|Demo)$/;

/** .NET build output folders (dotnet build writes bin/ and obj/ next to each project). */
const DOTNET_BUILD_DIRS = new Set(["bin", "obj"]);

/**
 * Skipped names that an API may also give a resource ("tests", "samples", "docs"): a generated client keeps
 * such a resource in a folder of that name (src/elevenlabs/conversational_ai/tests/client.py). The walk
 * enters one of these folders after all when the package's own code imports a module inside it. Vendored
 * code, tool caches, build folders and a top-level folder (the repository's own tests/ or docs/) are never
 * reopened.
 */
const REOPENABLE_DIRS = new Set(["test", "tests", "spec", "specs", "example", "examples", "sample", "samples", "doc", "docs", "fixtures", "benchmarks", "scripts", "mocks", "coverage"]);

/** Languages whose imports name a folder, so a skipped folder the package imports can be found. */
const IMPORT_LANGUAGES = new Set<LanguageId>(["ts", "js", "python", "go"]);

/** A file read for its imports only when it is this small; a larger one is read by the reader alone. */
const IMPORT_SCAN_BYTES = 4 * 1024 * 1024;

/** The module path a go.mod declares (`module example.com/x`, quotes allowed), or undefined. */
export function goModuleOf(text: string): string | undefined {
  return /^\s*module\s+("?)([^\s"]+)\1/m.exec(text)?.[2];
}

/** The module path of the root go.mod, for Go imports of the module's own packages. */
function goModulePath(root: string): string | undefined {
  const text = readCapped(join(root, "go.mod"), 64 * 1024);
  return text ? goModuleOf(text) : undefined;
}

/**
 * Folder paths (relative to the root, "/" separated) a file's imports point into. TypeScript and JavaScript
 * relative specifiers, Python relative and absolute imports, Go imports of the root module. A Python or Go
 * absolute import gives the dotted path itself ("pkg/sub/tests/client"); the caller matches it as a suffix.
 */
function importTargets(file: SourceFile, text: string, modulePath: string | undefined): { relative: string[]; absolute: string[] } {
  const dir = posix.dirname(file.rel);
  const relative: string[] = [];
  const absolute: string[] = [];
  if (file.language === "ts" || file.language === "js") {
    for (const match of text.matchAll(/(?:\bfrom\s*|\brequire\s*\(\s*|\bimport\s*\(\s*|\bimport\s+)["'](\.{1,2}\/[^"']*)["']/g)) relative.push(posix.join(dir, match[1]!));
  } else if (file.language === "python") {
    // `from .x import a, b as c` or `from . import (\n a,\n)`: the module, and each name as a submodule.
    for (const match of text.matchAll(/^[ \t]*from[ \t]+(\.+)([\w.]*)[ \t]+import[ \t]+(\([^)]*\)|[^\n]*)/gm)) {
      let base = dir;
      for (let up = 1; up < match[1]!.length; up += 1) base = posix.dirname(base);
      const module = match[2] ? posix.join(base, ...match[2].split(".")) : base;
      relative.push(module);
      const names = match[3]!.replace(/[()\\]/g, " ").replace(/#[^\n]*/g, " ").split(",");
      for (const name of names.map((part) => part.trim().split(/\s+/)[0]!).filter((part) => /^\w+$/.test(part))) relative.push(posix.join(module, name));
    }
    for (const match of text.matchAll(/^[ \t]*(?:from[ \t]+([A-Za-z_][\w.]*)[ \t]+import|import[ \t]+([A-Za-z_][\w.]*))/gm)) absolute.push((match[1] ?? match[2]!).split(".").join("/"));
  } else if (file.language === "go" && modulePath) {
    for (const match of text.matchAll(/"([^"\s]+)"/g)) {
      const spec = match[1]!;
      if (spec.startsWith(`${modulePath}/`)) relative.push(spec.slice(modulePath.length + 1));
    }
  }
  return { relative, absolute };
}

/** True when an import target lands in the folder `dir` (relative path) or below it. */
function landsIn(dir: string, targets: { relative: readonly string[]; absolute: readonly string[] }): boolean {
  const inside = (path: string): boolean => path === dir || path.startsWith(`${dir}/`);
  if (targets.relative.some(inside)) return true;
  // A dotted absolute import names the folder by its package path (two segments at least, so the standard
  // library's `test` package is not a folder here); the folder is matched as that path's suffix.
  return targets.absolute.some((path) => {
    const parts = path.split("/");
    for (let end = 2; end <= parts.length; end += 1) {
      const prefix = parts.slice(0, end).join("/");
      if (dir === prefix || dir.endsWith(`/${prefix}`)) return true;
    }
    return false;
  });
}

const BUILD_DIRS = new Set(["dist", "build", "out", "lib-cjs", "esm", "cjs", "umd"]);

/** Top-level folders an IDE writes its compile output to: never the SDK's source. */
const IDE_OUTPUT_DIRS = new Set(["out/production", "out/test"]);

/** Folder names that hold a build of the same source in some module format. */
const FORMAT_DIRS = new Set(["dist", "build", "out", "lib-cjs", "lib-esm", "esm", "cjs", "umd", "es", "es6", "module", "commonjs", "mjs"]);

const COMPILED = /\.(jar|class|dll|so|dylib|pyc|whl|aar|nupkg|wasm)$/i;

const GENERATED_HEADER = /code generated by|do not edit|@generated|auto-?generated|this file (was|is) (automatically )?generated|generated by/i;

const CODEGEN_PLUGIN = /openapi[-.]generator|swagger[-.]codegen|generateSources|generate-sources|openApiGenerate|com\.dropbox\.stone|stone\b.*generat/i;

/** Old Java SDKs ship a copy of a JSON library in their source tree; it is not the SDK's surface. */
const VENDORED_LIBRARIES = /(^|\/)(org\/json|com\/google\/gson|org\/apache\/commons)\//;

/** Test files, declarations, minified bundles and configuration scripts: never an SDK's request code. */
export function isTestFile(name: string): boolean {
  return /(\.|_)(test|spec)\.[a-z]+$/i.test(name) || /_test\.(go|py|rb)$/.test(name) || /Test\.(java|php)$/.test(name) || /Tests?\.cs$/.test(name) || /^test_.*\.py$/.test(name) || /\.d\.[cm]?ts$/.test(name) || /\.min\.js$/.test(name) || /^(setup|conftest)\.py$/.test(name) || /\.(config|conf)\.[cm]?[jt]s$/.test(name);
}

const HEAD_BYTES = 512;

/** The first bytes of a file, or undefined when it cannot be opened. */
function head(path: string, bytes: number): Buffer | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const buffer = Buffer.alloc(Math.min(bytes, HEAD_BYTES));
    const read = readSync(fd, buffer, 0, buffer.length, 0);
    return buffer.subarray(0, read);
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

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
function selectFiles(files: SourceFile[]): SourceFile[] {
  const jsLike = (file: SourceFile): boolean => file.language === "js" || file.language === "ts";
  // A small file at the package root (index.js: module.exports = require('./dist/client')) is an
  // entry stub, not a source tree; it must not discard the build that holds the implementation.
  const isEntryStub = (file: SourceFile): boolean => !file.rel.includes("/") && file.bytes < 1024;
  const hasSource = files.some((file) => jsLike(file) && !file.built && !isEntryStub(file));
  const sourceRoot = files.some((file) => jsLike(file) && file.rel.startsWith("src/")) ? "src" : files.some((file) => jsLike(file) && file.rel.startsWith("lib/")) ? "lib" : undefined;
  const kept = files.filter((file) => !jsLike(file) || !file.built || !hasSource);
  // TypeScript first, then .mjs/esm, then .js, then .cjs; source before build; shorter paths first.
  const rank = (file: SourceFile): number =>
    (file.language === "ts" ? 0 : file.rel.endsWith(".mjs") || /\.esm\./.test(file.rel) ? 10 : file.rel.endsWith(".cjs") ? 30 : 20) + (file.built ? 5 : 0) + (file.rel.startsWith("src/") ? 0 : 1);
  const byStem = new Map<string, SourceFile>();
  const out: SourceFile[] = [];
  for (const file of kept) {
    if (!jsLike(file)) {
      out.push(file);
      continue;
    }
    const stem = sourceStem(file.rel, sourceRoot);
    const current = byStem.get(stem);
    if (!current || rank(file) < rank(current) || (rank(file) === rank(current) && file.rel.length < current.rel.length)) byStem.set(stem, file);
  }
  for (const file of byStem.values()) out.push(file);
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

/**
 * The text (and the lexed text) of the files one listing returned, kept while the listing lives: the witness
 * scan, the route tables, delegation, the dialect packs, the old extractors and the frontends each read every
 * file, and each read the disk again. At most TEXT_CACHE_CHARS characters are kept; past that a file is read as
 * before. A read that fails is not kept, so it fails again the same way.
 */
interface TextCache {
  texts: Map<string, string>;
  lexed: Map<string, LexedSource>;
  chars: number;
}

const TEXT_CACHE_CHARS = 32 * 1024 * 1024;
const TEXT_CACHES = new WeakMap<SourceFile, TextCache>();

/** The file's text, as readFileSync(path, "utf8") gives it (and throws). */
export function sourceText(file: Pick<SourceFile, "path">): string {
  const cache = TEXT_CACHES.get(file as SourceFile);
  if (!cache) return readFileSync(file.path, "utf8");
  const known = cache.texts.get(file.path);
  if (known !== undefined) return known;
  const text = readFileSync(file.path, "utf8");
  if (cache.chars + text.length <= TEXT_CACHE_CHARS) {
    cache.texts.set(file.path, text);
    cache.chars += text.length;
  }
  return text;
}

/** lexSource of the file's text (from sourceText), once per listing. The result is shared: never change it. */
export function lexedText(file: Pick<SourceFile, "path" | "language">, text: string): LexedSource {
  const cache = TEXT_CACHES.get(file as SourceFile);
  // Only the text the cache holds for the file: another text (a slice, a rewrite) is lexed on its own.
  if (!cache || cache.texts.get(file.path) !== text) return lexSource(text, file.language);
  const key = `${file.language}\u0000${file.path}`;
  const known = cache.lexed.get(key);
  if (known) return known;
  const lexed = lexSource(text, file.language);
  if (cache.chars + text.length <= TEXT_CACHE_CHARS) {
    cache.lexed.set(key, lexed);
    cache.chars += text.length;
  }
  return lexed;
}

function sourceFileOf(path: string, rel: string, language: LanguageId, bytes: number, built: boolean, skipped: SkippedFile[], maxFileBytes: number): SourceFile | undefined {
  if (bytes > maxFileBytes) {
    skipped.push({ file: rel, bytes, reason: "too-large" });
    return undefined;
  }
  const start = head(path, bytes);
  if (start === undefined) {
    skipped.push({ file: rel, bytes, reason: "unreadable" });
    return undefined;
  }
  if (start.includes(0)) {
    skipped.push({ file: rel, bytes, reason: "binary" });
    return undefined;
  }
  return { path, rel, language, bytes, built, generatedHeader: GENERATED_HEADER.test(start.toString("utf8")) };
}

/**
 * Iterative (explicit stack), no symlinks, the skip rules routes/extract.ts has always used (test files,
 * vendored JSON libraries, sample apps, examples, node_modules, build dirs keep one copy per module stem).
 * A skipped folder whose name an API may give a resource (REOPENABLE_DIRS) is read after all when a file
 * already listed imports a module inside it. Never spreads an array into call arguments.
 */
export function listSourceFiles(root: string, options: { languages?: LanguageId[]; maxFileBytes?: number } = {}): ListedSources {
  const absolute = resolve(root);
  const maxFileBytes = options.maxFileBytes ?? MAX_FILE_BYTES;
  const wanted = options.languages ? new Set(options.languages) : undefined;
  const files: SourceFile[] = [];
  const skipped: SkippedFile[] = [];
  const otherLanguages: Record<string, number> = {};
  const artifacts: SourceArtifacts = { compiled: 0, minified: 0, declarations: 0, gitmodules: false };

  const texts: TextCache = { texts: new Map(), lexed: new Map(), chars: 0 };
  const rootStat = statSync(absolute);
  if (rootStat.isFile()) {
    const language = languageOfFile(absolute);
    const file = language ? sourceFileOf(absolute, basename(absolute), language, rootStat.size, false, skipped, maxFileBytes) : undefined;
    if (file) TEXT_CACHES.set(file, texts);
    return { files: file && (!wanted || wanted.has(file.language)) ? [file] : [], skipped, otherLanguages, artifacts };
  }

  type Folder = { dir: string; rel: string; built: boolean };
  const stack: Folder[] = [{ dir: absolute, rel: "", built: false }];
  /** Skipped folders the package's imports may still open (REOPENABLE_DIRS). */
  const closed: Folder[] = [];
  // Each round walks the stack, then reopens the closed folders that the files found in that round import.
  // A reopened folder is walked with the same rules, so a folder inside it is opened only by its own import.
  let scanned = 0;
  let modulePath: string | null | undefined;
  for (;;) {
    walk();
    if (closed.length === 0 || scanned === files.length) break;
    const fresh = files.slice(scanned).filter((file) => IMPORT_LANGUAGES.has(file.language) && file.bytes <= IMPORT_SCAN_BYTES);
    scanned = files.length;
    if (fresh.some((file) => file.language === "go") && modulePath === undefined) modulePath = goModulePath(absolute) ?? null;
    const names = new Set(closed.map((folder) => basename(folder.dir).toLowerCase()));
    const targets = fresh.flatMap((file) => {
      const text = readCapped(file.path, IMPORT_SCAN_BYTES);
      // Cheap first: a file that never spells a closed folder's name cannot import it.
      if (!text || ![...names].some((name) => text.toLowerCase().includes(name))) return [];
      return [importTargets(file, text, modulePath ?? undefined)];
    });
    if (targets.length === 0) continue;
    for (let index = closed.length - 1; index >= 0; index -= 1) {
      const folder = closed[index]!;
      if (!targets.some((target) => landsIn(folder.rel, target))) continue;
      closed.splice(index, 1);
      stack.push(folder);
    }
    if (stack.length === 0) break;
  }

  function walk(): void {
    while (stack.length > 0) {
      const { dir, rel: dirRel, built } = stack.pop()!;
      let entries: Dirent[];
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        skipped.push({ file: dirRel || ".", bytes: 0, reason: "unreadable" });
        continue;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      const names = entries.map((entry) => entry.name);
      for (const entry of entries) {
        const rel = dirRel ? `${dirRel}/${entry.name}` : entry.name;
        if (!dirRel && entry.name === ".gitmodules" && entry.isFile()) artifacts.gitmodules = true;
        if (entry.name.startsWith(".")) continue;
        if (entry.isSymbolicLink()) continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          // A Java or Go source tree may legitimately contain a package named "example"; only the
          // conventional top-level noise is skipped by name everywhere, unless the package imports it.
          const folder = { dir: full, rel, built: built || BUILD_DIRS.has(entry.name) };
          // IntelliJ's compile output (out/production/<module>) holds a second copy of every class (shippo-php-sdk).
          if (IDE_OUTPUT_DIRS.has(rel)) continue;
          if (isSkippedDir(entry.name, names)) {
            // A top-level tests/, docs/ or examples/ folder is the repository's own; never reopened.
            if (dirRel && REOPENABLE_DIRS.has(entry.name.toLowerCase())) closed.push(folder);
            continue;
          }
          stack.push(folder);
          continue;
        }
        if (!entry.isFile()) continue;
        if (!dirRel && /^(build\.gradle(\.kts)?|pom\.xml)$/.test(entry.name) && !artifacts.codegenPlugin) {
          const plugin = codegenPluginLine(full);
          if (plugin !== undefined) artifacts.codegenPlugin = { file: rel, line: plugin };
        }
        if (COMPILED.test(entry.name)) artifacts.compiled += 1;
        else if (/\.min\.js$/i.test(entry.name)) artifacts.minified += 1;
        else if (/\.d\.[cm]?ts$/.test(entry.name)) artifacts.declarations += 1;
        if (isTestFile(entry.name)) continue;
        if (VENDORED_LIBRARIES.test(rel)) continue;
        const language = languageOfFile(entry.name);
        if (!language) {
          const other = otherLanguageOfFile(entry.name);
          if (other) otherLanguages[other] = (otherLanguages[other] ?? 0) + 1;
          continue;
        }
        let bytes: number;
        try {
          bytes = statSync(full).size;
        } catch {
          skipped.push({ file: rel, bytes: 0, reason: "unreadable" });
          continue;
        }
        const file = sourceFileOf(full, rel, language, bytes, built, skipped, maxFileBytes);
        if (file) TEXT_CACHES.set(file, texts);
        if (file) files.push(file);
      }
    }
  }
  const selected = selectFiles(files).filter((file) => !wanted || wanted.has(file.language));
  skipped.sort((a, b) => a.file.localeCompare(b.file));
  return { files: selected, skipped, otherLanguages, artifacts };
}

/** A small text file read whole up to `cap` bytes, or undefined when it cannot be read. */
function readCapped(path: string, cap: number): string | undefined {
  try {
    const bytes = Math.min(statSync(path).size, cap);
    const fd = openSync(path, "r");
    try {
      const buffer = Buffer.alloc(bytes);
      return buffer.subarray(0, readSync(fd, buffer, 0, bytes, 0)).toString("utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
}

/** The line of a root build file that wires a source generator into the build, if any. */
function codegenPluginLine(path: string): number | undefined {
  // Build files are small; read the whole file, capped, to find the plugin line.
  const text = readCapped(path, 256 * 1024);
  if (text === undefined) return undefined;
  const lines = text.split("\n");
  const index = lines.findIndex((line) => CODEGEN_PLUGIN.test(line));
  return index === -1 ? undefined : index + 1;
}

const MANIFEST_BYTES = 1024 * 1024;

/** A PEP 508 requirement's distribution name: "requests[socks]>=2; python_version<'4'" is "requests". */
function requirementName(spec: string): string | undefined {
  const egg = /#egg=([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(spec);
  if (egg) return egg[1];
  if (/^\s*(?:-|https?:|git\+|file:|\.)/.test(spec)) return undefined;
  return /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(spec)?.[1];
}

function packageJsonDependencies(text: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object") return [];
  const out: string[] = [];
  for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
    const table = (parsed as Record<string, unknown>)[field];
    if (table && typeof table === "object" && !Array.isArray(table)) for (const name of Object.keys(table)) out.push(name);
  }
  return out;
}

/** require lines of go.mod, single or in a block; the module's own line and replace directives are not dependencies. */
function goModDependencies(text: string): string[] {
  const out: string[] = [];
  let block = false;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\/\/.*$/, "").trim();
    if (block) {
      if (line === ")") block = false;
      else if (line) out.push(line.split(/\s+/)[0]!);
    } else if (/^require\s*\($/.test(line)) block = true;
    else {
      const single = /^require\s+(\S+)\s+\S+/.exec(line);
      if (single) out.push(single[1]!);
    }
  }
  return out;
}

/**
 * [project] dependencies and optional-dependencies arrays, [dependency-groups] arrays, and the keys of
 * [tool.poetry.dependencies] and [tool.poetry.group.<name>.dependencies] (python itself excluded).
 */
function pyprojectDependencies(text: string): string[] {
  const out: string[] = [];
  let table = "";
  let inArray = false;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/(^|\s)#.*$/, "").trim();
    const header = /^\[\[?\s*([^\]]+?)\s*\]\]?$/.exec(line);
    if (header && !inArray) {
      table = header[1]!;
      continue;
    }
    const arrays = table === "project" || table === "project.optional-dependencies" || table === "dependency-groups";
    if (inArray || (arrays && /^[\w"'.-]+\s*=\s*\[/.test(line) && (table !== "project" || /^dependencies\s*=/.test(line)))) {
      for (const match of line.matchAll(/["']([^"']+)["']/g)) {
        const name = requirementName(match[1]!);
        if (name) out.push(name);
      }
      // Extras hold brackets ("requests[socks]"), so the closing bracket is looked for outside the strings.
      inArray = !line.replace(/"[^"]*"|'[^']*'/g, "").includes("]");
      continue;
    }
    if (/^tool\.poetry(\.group\.[^.]+)?\.(dev-)?dependencies$/.test(table)) {
      const key = /^["']?([A-Za-z0-9][A-Za-z0-9._-]*)["']?\s*=/.exec(line)?.[1];
      if (key && key.toLowerCase() !== "python") out.push(key);
    }
  }
  return out;
}

function requirementsDependencies(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.replace(/(^|\s)#(?!egg=).*$/, "").trim();
    if (!line || line.startsWith("-r") || line.startsWith("-c") || line.startsWith("--")) continue;
    const name = requirementName(line);
    if (name) out.push(name);
  }
  return out;
}

function gemfileDependencies(text: string): string[] {
  return [...text.matchAll(/^\s*gem\s+["']([^"']+)["']/gm)].map((match) => match[1]!);
}

/** groupId:artifactId of each <dependency>, the way the routes reader names a Maven package. */
function pomDependencies(text: string): string[] {
  const out: string[] = [];
  for (const match of text.replace(/<!--[\s\S]*?-->/g, "").matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) {
    const group = /<groupId>\s*([^<\s]+)\s*<\/groupId>/.exec(match[1]!)?.[1];
    const artifact = /<artifactId>\s*([^<\s]+)\s*<\/artifactId>/.exec(match[1]!)?.[1];
    if (group && artifact) out.push(`${group}:${artifact}`);
  }
  return out;
}

const MANIFEST_READERS: Array<{ test: (name: string) => boolean; read: (text: string) => string[] }> = [
  { test: (name) => name === "package.json", read: packageJsonDependencies },
  { test: (name) => name === "go.mod", read: goModDependencies },
  { test: (name) => name === "pyproject.toml", read: pyprojectDependencies },
  { test: (name) => /^requirements[\w.-]*\.txt$/i.test(name), read: requirementsDependencies },
  { test: (name) => name === "Gemfile", read: gemfileDependencies },
  { test: (name) => name === "pom.xml", read: pomDependencies },
];

/**
 * The packages a source depends on, by name as its manifests write them: package.json (every dependency
 * field), go.mod, pyproject.toml, requirements*.txt, Gemfile and pom.xml, at the root and one folder down
 * (a cli/ or go/ folder; never examples, tests, docs or vendored code). Read as text with line parsers;
 * nothing is installed or resolved. Sorted, each name once.
 */
export function dependenciesOf(root: string): string[] {
  const absolute = resolve(root);
  let dirs: string[];
  try {
    if (!statSync(absolute).isDirectory()) return [];
    dirs = [absolute];
    const entries = readdirSync(absolute, { withFileTypes: true });
    const names = entries.map((entry) => entry.name);
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith(".") && !isSkippedDir(entry.name, names) && !BUILD_DIRS.has(entry.name)) dirs.push(join(absolute, entry.name));
    }
  } catch {
    return [];
  }
  const names = new Set<string>();
  for (const dir of dirs) {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const reader = MANIFEST_READERS.find((candidate) => candidate.test(entry.name));
      if (!reader) continue;
      const text = readCapped(join(dir, entry.name), MANIFEST_BYTES);
      if (text !== undefined) for (const name of reader.read(text)) names.add(name);
    }
  }
  return [...names].sort();
}

const GLOBS = new Map<string, RegExp>();

/**
 * One regular expression for "src/**\/*.ts" style patterns relative to a source root: "**" crosses folders (and may be empty), "*" stays inside one.
 * The reader's only glob matcher (dialect packs and table rules). A kernel glob matcher in src/match is a filed PR 1
 * request; when it lands this becomes a call to it, and src/github/fleet.ts globMatch (PR 8) can share it too.
 */
export function globRegex(patterns: readonly string[]): RegExp {
  const key = patterns.join("\n");
  let re = GLOBS.get(key);
  if (!re) {
    const one = (pattern: string): string =>
      pattern
        .split(/(\*\*\/|\*\*|\*)/)
        .map((part) => (part === "**/" ? "(?:.*/)?" : part === "**" ? ".*" : part === "*" ? "[^/]*" : part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")))
        .join("");
    re = new RegExp(`^(?:${patterns.map(one).join("|")})$`);
    GLOBS.set(key, re);
  }
  return re;
}
