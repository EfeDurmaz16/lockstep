// `lockstep adapt`: map published SDKs to the spec by the routes they send, write runnable
// adapters, and record the result in the project. src/cli.ts only parses flags and calls this.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { installPublished, installedPackageVersion, refuseRemotePackage } from "../adapt.js";
import { declarationPathsForPackage } from "../read/graph/entry.js";
import type { ApiIR } from "../ir.js";
import { mapSurface } from "./map.js";
import { clientEntry, clientId, ensureLockstepIgnore, projectRegistryPath, sdkInstallDir, upsertClientEntry, writeAdapter, writeRegistryEntry, writeReport } from "./project.js";
import { readPySurface } from "./read-py.js";
import { prepareSandbox, SandboxRefusedError, sealSandbox } from "./sandbox.js";
import type { ReadResult } from "../read/index.js";
import { readSdkIsolated } from "../read/isolate.js";
import { toSdkSurface } from "../read/legacy/adapt-view.js";
import { coverageOf, formatCoverageMarkdown, formatCoverageText, judgmentText, type CoverageInput } from "./report.js";
import { adapterClassName, emitPythonAdapter, emitTypescriptAdapter } from "./emit.js";
import { ADAPT_LANGUAGES, type AdaptEcosystem, type AdaptLanguage, type AdaptRun, type SdkSurface } from "./types.js";

export class AdaptUsageError extends Error {}

export interface AdaptTarget {
  language: AdaptLanguage;
  ecosystem: AdaptEcosystem;
  /** Package name for npm and PyPI, a label for a local folder. */
  package: string;
  /** Local folder or file to read instead of installing. */
  fromDir?: string;
  /** Came from a bare name that asks both registries: missing from one of them is not an error. */
  bare?: boolean;
  /** An exact version to install: resend@6.38.1, pypi:resend==2.51.0. */
  version?: string;
}

/** resend@6.38.1, @scope/sdk@2.0.0, resend==2.51.0: the name and the pinned version. */
export function splitPin(raw: string): { name: string; version?: string } {
  const pip = /^([^=<>!~\s]+)==([^=<>!~\s]+)$/.exec(raw);
  if (pip) return { name: pip[1]!, version: pip[2]! };
  const at = raw.lastIndexOf("@");
  if (at > 0) return { name: raw.slice(0, at), version: raw.slice(at + 1) };
  return { name: raw };
}

/** The install argument for a pinned target: npm takes name@version, pip takes name==version. */
export function installSpec(pkg: string, language: AdaptLanguage, version?: string): string {
  if (!version) return pkg;
  return language === "py" ? `${pkg}==${version}` : `${pkg}@${version}`;
}

/** Installs `pkg` into `dir`. The default is installPublished; tests pass a local copy. */
export type Installer = (pkg: string, language: AdaptLanguage, dir: string) => void;

const LANGUAGES: Record<string, AdaptLanguage> = { ts: "ts", typescript: "ts", js: "ts", javascript: "ts", py: "py", python: "py" };

export function parseAdaptLanguage(flag: string | undefined): AdaptLanguage | undefined {
  if (flag === undefined) return undefined;
  const language = LANGUAGES[flag.toLowerCase()];
  if (!language) throw new AdaptUsageError(`--language ${flag}: adapt reads ts, js and py SDKs. Go, Ruby, PHP and Java SDKs can be compared with lockstep fleet.`);
  return language;
}

function detectLocalLanguage(dir: string): AdaptLanguage | undefined {
  const absolute = resolve(dir);
  if (statSync(absolute).isFile()) return /\.py$/.test(absolute) ? "py" : /\.[cm]?[jt]sx?$/.test(absolute) ? "ts" : undefined;
  if (existsSync(join(absolute, "package.json"))) return "ts";
  if (["pyproject.toml", "setup.py", "setup.cfg", "__init__.py"].some((name) => existsSync(join(absolute, name)))) return "py";
  const names = readdirSync(absolute);
  if (names.some((name) => name.endsWith(".py"))) return "py";
  if (names.some((name) => /\.[cm]?[jt]s$/.test(name))) return "ts";
  return undefined;
}

/**
 * Turn positionals into targets. `resend` means npm and PyPI both unless --language narrows it;
 * `npm:resend` and `pypi:resend` name one registry. A bare name is never sent to the wrong
 * registry by guessing from its spelling.
 */
export function adaptTargets(positionals: string[], options: { language?: AdaptLanguage; fromDir?: string }): AdaptTarget[] {
  if (options.fromDir) {
    const language = options.language ?? detectLocalLanguage(options.fromDir);
    if (!language) throw new AdaptUsageError(`${options.fromDir}: no TypeScript, JavaScript or Python source found. Pass --language.`);
    return [{ language, ecosystem: "local", package: positionals[0] ?? basename(resolve(options.fromDir)), fromDir: options.fromDir }];
  }
  if (!positionals.length) throw new AdaptUsageError("adapt needs a package: lockstep adapt resend, adapt npm:resend pypi:resend, or --from-dir ./sdk");
  const out: AdaptTarget[] = [];
  for (const raw of positionals) {
    refuseRemotePackage(raw);
    const scheme = /^(npm|pypi):(.+)$/.exec(raw);
    if (scheme) {
      const language: AdaptLanguage = scheme[1] === "npm" ? "ts" : "py";
      if (options.language && options.language !== language) throw new AdaptUsageError(`${raw} is a ${scheme[1]} package but --language is ${options.language}`);
      const pin = splitPin(scheme[2]!);
      out.push({ language, ecosystem: scheme[1] as "npm" | "pypi", package: pin.name, ...(pin.version ? { version: pin.version } : {}) });
      continue;
    }
    const bare = !options.language;
    const pin = splitPin(raw);
    const version = pin.version ? { version: pin.version } : {};
    if (options.language !== "py") out.push({ language: "ts", ecosystem: "npm", package: pin.name, ...version, ...(bare ? { bare } : {}) });
    if (options.language !== "ts" && !pin.name.startsWith("@")) out.push({ language: "py", ecosystem: "pypi", package: pin.name, ...version, ...(bare ? { bare } : {}) });
  }
  return out;
}

function packageJson(dir: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/** The ESM (or CommonJS) entry a consumer imports: exports["."] import, then module, then main. */
export function jsEntryFile(dir: string): string | undefined {
  const meta = packageJson(dir);
  const pick = (value: unknown): string | undefined => {
    if (typeof value === "string") return value;
    if (value && typeof value === "object") {
      const record = value as Record<string, unknown>;
      for (const key of ["import", "node", "default", "require"]) {
        const found = pick(record[key]);
        if (found && !/\.d\.[cm]?ts$/.test(found)) return found;
      }
    }
    return undefined;
  };
  const exportsField = meta?.exports;
  const root = exportsField && typeof exportsField === "object" && !Array.isArray(exportsField) && "." in (exportsField as Record<string, unknown>) ? (exportsField as Record<string, unknown>)["."] : exportsField;
  const candidates = [pick(root), typeof meta?.module === "string" ? meta.module : undefined, typeof meta?.main === "string" ? meta.main : undefined, "index.mjs", "index.js"];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const path = resolve(dir, candidate);
    if (existsSync(path) && statSync(path).isFile()) return path;
  }
  return undefined;
}

/** A single TypeScript file cannot be imported by node as is; compile it next to the SDK install. */
function compiledLocalTs(projectRoot: string, id: string, file: string): string {
  const out = join(projectRoot, ".lockstep", "sdks", "local", id, `${basename(file, extname(file))}.mjs`);
  mkdirSync(dirname(out), { recursive: true });
  const js = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }, fileName: file }).outputText;
  writeFileSync(out, js);
  return out;
}

/** The import package inside a pip --target folder: top_level.txt, else a folder named like the distribution. */
function pythonPackageDir(target: string, pkg: string): string | undefined {
  const want = pkg.toLowerCase().replace(/[-_.]+/g, "_");
  for (const name of readdirSync(target)) {
    if (!name.endsWith(".dist-info")) continue;
    if (name.slice(0, name.lastIndexOf("-")).toLowerCase().replace(/[-_.]+/g, "_") !== want) continue;
    const top = join(target, name, "top_level.txt");
    if (existsSync(top)) {
      const first = readFileSync(top, "utf8").split("\n").map((line) => line.trim()).find(Boolean);
      if (first && existsSync(join(target, first))) return join(target, first);
    }
    const record = join(target, name, "RECORD");
    if (existsSync(record)) {
      const roots = readFileSync(record, "utf8").split("\n").map((line) => line.split(",")[0]?.split("/")[0] ?? "").filter((root) => root && !root.endsWith(".dist-info") && existsSync(join(target, root, "__init__.py")));
      if (roots[0]) return join(target, roots[0]);
    }
  }
  return existsSync(join(target, want, "__init__.py")) ? join(target, want) : undefined;
}

/**
 * Install the package into lockstep's own folder, or into a --sandbox the user named. A user
 * folder is never wiped: see sandbox.ts. Returns the folder installed into.
 */
function installInto(target: AdaptTarget, projectRoot: string, sandboxFlag: string | undefined, install: Installer = installPublished): string {
  const ecosystem = target.language === "ts" ? "npm" : "pypi";
  const sandbox = sandboxFlag ? resolve(sandboxFlag) : sdkInstallDir(projectRoot, ecosystem, target.package);
  prepareSandbox(sandbox, !sandboxFlag);
  try {
    install(installSpec(target.package, target.language, target.version), target.language, sandbox);
  } finally {
    // Whatever the install wrote, even a half-finished one, is lockstep's to replace next time.
    if (sandboxFlag) sealSandbox(sandbox);
  }
  return sandbox;
}

interface Located {
  surface: SdkSurface;
  /** The reader's model of the same root: the surface and the judgment come from one read. */
  read: ReadResult;
}

/** The file of the class the model's entry names, as the client graph recorded it. */
function entryFileOf(read: ReadResult): string | undefined {
  return read.model.entry?.file;
}

/** The folder the reader reads, its version, and where it was installed. */
function resolveRoot(target: AdaptTarget, projectRoot: string, options: { sandbox?: string; install?: Installer }): { dir: string; version?: string; installDir?: string } {
  if (target.language === "ts") {
    if (target.fromDir) {
      const dir = resolve(target.fromDir);
      const meta = statSync(dir).isDirectory() ? packageJson(dir) : undefined;
      return { dir, ...(typeof meta?.version === "string" ? { version: meta.version } : {}) };
    }
    const sandbox = installInto(target, projectRoot, options.sandbox, options.install);
    const version = installedPackageVersion(sandbox, target.package, "ts");
    if (target.version && version && version !== target.version) throw new Error(`asked for ${target.package}@${target.version}, the registry installed ${version}`);
    return { dir: join(sandbox, "node_modules", ...target.package.split("/")), installDir: sandbox, ...(version ? { version } : {}) };
  }
  if (target.fromDir) return { dir: resolve(target.fromDir) };
  const sandbox = installInto(target, projectRoot, options.sandbox, options.install);
  const version = installedPackageVersion(sandbox, target.package, "py");
  if (target.version && version && version !== target.version) throw new Error(`asked for ${target.package}==${target.version}, the registry installed ${version}`);
  const found = pythonPackageDir(sandbox, target.package);
  if (!found) throw new Error(`${target.package}: installed, but no importable package folder was found in ${sandbox}`);
  return { dir: found, installDir: sandbox, ...(version ? { version } : {}) };
}

async function locate(target: AdaptTarget, projectRoot: string, options: { sandbox?: string; exportName?: string; install?: Installer }): Promise<Located> {
  const { dir, version, installDir } = resolveRoot(target, projectRoot, options);
  const read = await readSdkIsolated(dir, { label: target.package, kind: "sdk", languages: target.language === "ts" ? ["ts", "js"] : [ADAPT_LANGUAGES[target.language]] });
  if (target.language === "ts") {
    let declared: string[] = [];
    try {
      declared = statSync(dir).isDirectory() ? declarationPathsForPackage(dir, target.fromDir ? undefined : dirname(dirname(dir))) : [];
    } catch {
      declared = [];
    }
    const notes: string[] = [];
    const entry = read.model.entry;
    if (options.exportName && !(entry?.kind === "class" && entry.exportName === options.exportName)) {
      notes.push(`--ctor ${options.exportName} is not applied to TypeScript: the reader roots the client graph at the entry it picks (${entry?.kind === "class" ? entry.exportName : entry?.kind ?? "none"}).`);
    }
    // A package's declared entry; for a loose folder, the file that declares the client class.
    const classFile = entryFileOf(read);
    const entryFile = statSync(dir).isFile() ? dir : jsEntryFile(dir) ?? (classFile ? join(dir, classFile) : undefined);
    let importPath = entryFile ?? join(dir, "index.js");
    if (!entryFile) notes.push("No entry file was found; the adapter imports index.js.");
    if (/\.(ts|mts|cts)$/.test(importPath)) {
      if (statSync(dir).isFile() || readdirSync(dirname(importPath)).filter((name) => /\.(ts|mts|cts)$/.test(name) && !/\.d\.[cm]?ts$/.test(name)).length === 1) {
        importPath = compiledLocalTs(projectRoot, `${clientId({ package: target.package, language: "ts" })}`, importPath);
      } else {
        notes.push("The entry is TypeScript spread over several files; build the package and point --from-dir at it so the adapter can import JavaScript.");
      }
    }
    const surface = toSdkSurface(read.model, {
      ecosystem: target.ecosystem,
      package: target.fromDir ? (packageJson(dir)?.name as string | undefined) ?? target.package : target.package,
      ...(version ? { version } : {}),
      root: dir,
      importPath,
      ...(installDir ? { installDir } : {}),
      declared,
    });
    surface.notes.push(...notes);
    // No client graph from source, but the package declares its surface: fall back to names, the way
    // v1 did, and say so on every row. These methods have no readable route, so each mapping is low,
    // labelled as a name match, and the run reports the SDK unreadable.
    if (surface.methods.length === 0 && declared.length > 0) {
      surface.methods = [...new Set(declared)].sort().map((path) => ({
        path,
        impl: path,
        params: [{ name: "arg0", optional: true }, { name: "arg1", optional: true }, { name: "arg2", optional: true }],
        routes: [],
        unread: [{ file: "(type declarations)", line: 0, reason: "no-client-graph", snippet: path }],
      }));
      surface.notes.push(`No client graph could be read from source, so ${new Set(declared).size} declared method(s) were matched by name only (v1 matcher): every row is low and unverified.`);
    }
    return { surface, read };
  }
  // Python still maps through the old reader (read-py.ts) until the evaluator reads the request styles its
  // fixtures send through (urllib Request objects, Request(...).perform()): see the stage report. The judgment
  // is the model's, as for TypeScript.
  const old = readPySurface(dir, options.exportName ? { exportName: options.exportName } : {});
  const surface: SdkSurface = {
    language: "py",
    ecosystem: target.ecosystem,
    package: target.package,
    ...(version ? { version } : {}),
    root: dir,
    importPath: old.module,
    pythonPath: old.pythonPath,
    ...(installDir ? { installDir } : {}),
    entry: old.entry,
    methods: old.methods,
    extraction: { callSites: old.extraction.callSites.length, unparsed: old.extraction.unparsed.length, ratio: old.extraction.confidence.ratio },
    notes: old.notes,
  };
  return { surface, read };
}

/**
 * A local folder's surface and the reader's model of it, read exactly as `adapt --from-dir` reads them.
 * Tests map fixtures through it. `projectRoot` is where a single TypeScript entry file would be compiled.
 */
export async function readLocalSurface(dir: string, options: { package: string; language?: AdaptLanguage; projectRoot?: string }): Promise<{ surface: SdkSurface; read: ReadResult }> {
  const language = options.language ?? detectLocalLanguage(dir);
  if (!language) throw new AdaptUsageError(`${dir}: no TypeScript, JavaScript or Python source found. Pass --language.`);
  const located = await locate({ language, ecosystem: "local", package: options.package, fromDir: dir }, options.projectRoot ?? tmpdir(), {});
  return { surface: { ...located.surface, package: options.package }, read: located.read };
}

export interface AdaptArgs {
  ir: ApiIR;
  positionals: string[];
  language?: string;
  fromDir?: string;
  /** Where .lockstep/ and adapters/ go: the folder of lockstep.yaml, or the working folder. */
  projectRoot: string;
  /** lockstep.yaml to add the clients entry to. */
  configPath?: string;
  /** Adapter file (one target) or folder. */
  out?: string;
  registry?: string;
  sandbox?: string;
  className?: string;
  exportName?: string;
  versionFlag?: string;
  json?: boolean;
  /** Test seam: install from somewhere other than the public registries. */
  install?: Installer;
}

export interface AdaptResult {
  exitCode: 0 | 1 | 2;
  stdout: string;
  stderr: string;
  runs: AdaptRun[];
}

function isMissingPackage(error: unknown): boolean {
  return error instanceof Error && /not on the registry/.test(error.message);
}

/** realpath of the nearest folder that exists, with the rest of the path appended. */
function realPathOf(path: string): string {
  const absolute = resolve(path);
  if (existsSync(absolute)) return realpathSync(absolute);
  const parent = dirname(absolute);
  return parent === absolute ? absolute : join(realPathOf(parent), basename(absolute));
}

/**
 * The reader's model of the folder the surface was read from: its judgment decides whether anything may be
 * called missing. Read in a worker, so a reader that throws or hangs becomes "not judged", never a crash.
 * `read` is the model the surface came from, when the caller has it; otherwise the root is read here.
 */
export async function readModelOf(surface: Pick<SdkSurface, "root" | "language" | "package">, read?: ReadResult): Promise<CoverageInput> {
  const model = read ?? (await readSdkIsolated(surface.root, { label: surface.package, kind: "sdk", languages: surface.language === "ts" ? ["ts", "js"] : ["python"] }));
  // Loaded here, not at the top: the main thread needs the key readers only for a source that ships a key.
  const inputs = model.model.answerKey ? await import("../read/inputs.js") : undefined;
  const answerKeys = inputs ? await inputs.answerKeysOf(surface.root, await inputs.generatorOf(surface.root)) : undefined;
  return { read: model, ...(answerKeys ? { answerKeys } : {}) };
}

/**
 * Map, write and record one SDK. Exposed for tests that read a fixture instead of installing. Without the
 * reader's model (`input.read`) nothing is judged, so no operation is called missing.
 */
export function adaptSurface(args: Omit<AdaptArgs, "positionals">, surface: SdkSurface, single: boolean, input: CoverageInput = {}): { run: AdaptRun; wrote: string[] } {
  const mappings = mapSurface(args.ir, surface);
  const coverage = coverageOf(args.ir, surface, mappings, input);
  const id = clientId(surface);
  const className = args.className ?? adapterClassName(surface);
  const ext = surface.language === "ts" ? ".ts" : ".py";
  const outPath = args.out && (single && extname(args.out) === ext) ? resolve(args.out) : join(resolve(args.out ?? join(args.projectRoot, "adapters")), `${id.replace(/-/g, "_")}${ext}`);
  const importPath = surface.language === "ts" ? (() => {
    // Real paths on both sides: on macOS /tmp and /var are links into /private, and a relative
    // path computed across one link and not the other lands on /private/private/tmp at run time.
    const relativePath = relative(realPathOf(dirname(outPath)), realPathOf(surface.importPath)).split(sep).join("/");
    return relativePath.startsWith(".") ? relativePath : `./${relativePath}`;
  })() : surface.importPath;
  const source = surface.language === "ts"
    ? emitTypescriptAdapter(args.ir, surface, mappings, importPath, className)
    : emitPythonAdapter(args.ir, surface, mappings, className);
  const wrote: string[] = [writeAdapter(outPath, source)];
  ensureLockstepIgnore(args.projectRoot);
  wrote.push(writeRegistryEntry(args.registry ?? projectRegistryPath(args.projectRoot), surface, mappings));
  wrote.push(...writeReport(args.projectRoot, surface, coverage, mappings, formatCoverageMarkdown(coverage, mappings, surface)));
  if (args.configPath && existsSync(args.configPath)) {
    const action = upsertClientEntry(args.configPath, clientEntry(dirname(args.configPath), surface, outPath, className, surface.installDir));
    wrote.push(`${args.configPath} (clients: ${action} ${id})`);
  }
  return { run: { surface, mappings, coverage }, wrote };
}

export async function runAdapt(args: AdaptArgs): Promise<AdaptResult> {
  let targets: AdaptTarget[];
  try {
    targets = adaptTargets(args.positionals, { language: parseAdaptLanguage(args.language), ...(args.fromDir ? { fromDir: args.fromDir } : {}) });
  } catch (error) {
    if (error instanceof AdaptUsageError) return { exitCode: 2, stdout: "", stderr: `${error.message}\n`, runs: [] };
    throw error;
  }
  const runs: AdaptRun[] = [];
  const out: string[] = [];
  /** Lines for stderr: failures and warnings. */
  const errors: string[] = [];
  /** A requested target that failed for a real reason: an install error. */
  let failed = false;
  /** An adapted SDK the reader did not judge: nothing could be called missing (D6: cannot judge, exit 2). */
  let notJudged = false;
  /** Refused before anything ran: a --sandbox that holds someone else's files. */
  let refused = false;
  const single = targets.length === 1;
  for (const target of targets) {
    let located: Located;
    try {
      located = await locate(target, args.projectRoot, { ...(args.sandbox && single ? { sandbox: args.sandbox } : {}), ...(args.exportName ? { exportName: args.exportName } : {}), ...(args.install ? { install: args.install } : {}) });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // `adapt resend` asks both registries; a package that is only on one is not an error.
      // A registry the user named (npm:pkg, pypi:pkg, --language) is: it was asked for.
      if (target.bare && !single && isMissingPackage(error)) {
        out.push(`adapt ${target.package}: not on ${target.ecosystem === "npm" ? "npm" : "PyPI"}, skipped`);
        continue;
      }
      if (error instanceof SandboxRefusedError) refused = true;
      else failed = true;
      errors.push(`adapt ${target.package} (${target.ecosystem}): ${message}`);
      continue;
    }
    if (!located.surface.version && args.versionFlag) located.surface.version = args.versionFlag;
    if (located.surface.methods.length === 0) {
      failed = true;
      errors.push(`adapt ${target.package} (${target.ecosystem}): no client methods with HTTP calls were found. ${located.surface.notes.join(" ")}`.trim());
      continue;
    }
    const { run, wrote } = adaptSurface(args, located.surface, single, await readModelOf(located.surface, located.read));
    runs.push(run);
    out.push(formatCoverageText(run.coverage, run.mappings, wrote).trimEnd());
    if (!run.coverage.judgment.judged) {
      notJudged = true;
      errors.push(`adapt ${located.surface.package} (${target.ecosystem}): could not read this SDK, ${judgmentText(run.coverage)}. Operations without a row are unknown, not missing (${run.coverage.unproven.length} not confirmed absent). Rows mapped by name are unverified.`);
    }
    if (!located.surface.version && located.surface.ecosystem !== "local") {
      errors.push(`${located.surface.package}: could not read the installed version, so the mapping is stored unversioned. audit reports an unversioned mapping as unavailable. Pass --pkg-version <exact> to record it.`);
    }
  }
  const stdout = args.json
    ? `${JSON.stringify(runs.map((run) => ({ coverage: run.coverage, notes: run.surface.notes, mappings: run.mappings })), null, 2)}\n`
    : out.length ? `${out.join("\n\n")}\n` : "";
  // 0 only when every requested target was adapted and judged (or, in a bare-name run, is simply not on one
  // registry). 2 when nothing could be mapped, or the reader did not judge an SDK it mapped (cannot judge).
  const exitCode: AdaptResult["exitCode"] = refused || runs.length === 0 || notJudged ? 2 : failed ? 1 : 0;
  return { exitCode, stdout, stderr: errors.length ? `${errors.join("\n")}\n` : "", runs };
}
