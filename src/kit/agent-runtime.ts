/**
 * The kit runtime bundle (design-pr7 4.3): the TypeScript source of src/kit-runtime and its compiled ESM, both
 * shipped into a kit's agent/runtime/ byte for byte. `pnpm build` writes it once to dist/kit-runtime-bundle.json
 * (scripts/build-kit-runtime.mjs, which calls compileKitRuntime below, so the file and the in-process form are
 * the same function on the same inputs).
 *
 * loadKitRuntimeBundle reads that file when its TypeScript entries are exactly the current src/kit-runtime
 * sources. When the sources moved on (a test run, a stage that edits the runtime without a build) or the file is
 * missing, it compiles the sources in process, once per process and source set, and returns the same shape. An
 * installed package ships the file and no src/kit-runtime, so it uses the file as it is.
 *
 * Reads files under the package root only; no environment, no clock.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { packageRoot } from "../package-root.js";
import type { Digest } from "../source/document.js";
import { transpileJob } from "../ts-transpile-thread.js";
import { typescript } from "../typescript-lazy.js";

export const KIT_RUNTIME_SCHEMA = "lockstep.kit-runtime/1" as const;
/** Under the package root. */
export const KIT_RUNTIME_BUNDLE_FILE = "dist/kit-runtime-bundle.json";
/** Under the package root. */
export const KIT_RUNTIME_SOURCE_DIR = "src/kit-runtime";

export interface KitRuntimeBundle {
  schema: typeof KIT_RUNTIME_SCHEMA;
  /** The Lockstep version that built it. */
  version: string;
  /** Over the sorted (path, sha256) list of `files`. */
  digest: Digest;
  /** TypeScript source and compiled ESM, both shipped: "core/invoke.ts", "core/invoke.mjs". Sorted by path. */
  files: Record<string, string>;
}

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/** The one digest of a bundle: sha256 over one `path\0sha256\n` line per file, in path order. */
export function kitRuntimeDigest(files: Readonly<Record<string, string>>): Digest {
  const lines = Object.keys(files).sort().map((path) => `${path}\0${sha256(files[path]!)}\n`);
  return `sha256:${sha256(lines.join(""))}`;
}

/** The TypeScript sources of src/kit-runtime, keyed by path under it ("core/row.ts"), in path order. Empty when the folder is absent. */
export function kitRuntimeSources(root: string = packageRoot()): Record<string, string> {
  const dir = join(root, KIT_RUNTIME_SOURCE_DIR);
  if (!existsSync(dir)) return {};
  const paths = (readdirSync(dir, { recursive: true, encoding: "utf8" }) as string[])
    .map((path) => path.split("\\").join("/"))
    .filter((path) => path.endsWith(".ts") && !path.endsWith(".d.ts"))
    .sort();
  return Object.fromEntries(paths.map((path) => [path, readFileSync(join(dir, path), "utf8")]));
}

/** Relative `.js` specifiers name the compiled siblings, which are `.mjs` in a kit. */
function toMjsSpecifiers(source: string): string {
  return source.replace(/((?:from|import)\s*\(?\s*["'])(\.{1,2}\/[^"']+)\.js(["'])/g, "$1$2.mjs$3");
}

/**
 * The bundle of a source set: each module compiled to ESM with the repository's TypeScript (types erased, relative
 * `.js` specifiers turned into `.mjs`). Pure: the same sources and version give the same bytes.
 */
export function compileKitRuntime(sources: Readonly<Record<string, string>>, version: string): KitRuntimeBundle {
  const ts = typescript();
  const files: Record<string, string> = {};
  for (const path of Object.keys(sources).sort()) {
    const source = sources[path]!;
    const base = path.slice(0, -".ts".length);
    files[path] = source;
    files[`${base}.mjs`] = transpileJob(ts, { source: toMjsSpecifiers(source), fileName: `${base}.mts`, emit: "esnext", verbatimModuleSyntax: true });
  }
  const sorted = Object.fromEntries(Object.keys(files).sort().map((path) => [path, files[path]!]));
  return { schema: KIT_RUNTIME_SCHEMA, version, digest: kitRuntimeDigest(sorted), files: sorted };
}

/** The text of dist/kit-runtime-bundle.json. */
export function formatKitRuntimeBundle(bundle: KitRuntimeBundle): string {
  return `${JSON.stringify(bundle, null, 2)}\n`;
}

/**
 * What `pnpm build` does after tsc (scripts/build-kit-runtime.mjs): compiles the package's src/kit-runtime and
 * writes dist/kit-runtime-bundle.json under `root`, through a temporary file. Returns the bundle written.
 */
export function writeKitRuntimeBundle(root: string = packageRoot()): KitRuntimeBundle {
  const sources = kitRuntimeSources(root);
  if (Object.keys(sources).length === 0) throw new Error(`${join(root, KIT_RUNTIME_SOURCE_DIR)} holds no TypeScript source`);
  const bundle = compileKitRuntime(sources, packageVersion(root));
  const out = join(root, KIT_RUNTIME_BUNDLE_FILE);
  mkdirSync(dirname(out), { recursive: true });
  const temp = `${out}.${process.pid}.tmp`;
  writeFileSync(temp, formatKitRuntimeBundle(bundle));
  renameSync(temp, out);
  return bundle;
}

function packageVersion(root: string): string {
  try {
    return (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version?: string }).version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

/** A bundle read from disk, or undefined when the file is absent or is not a well-formed bundle. */
function readBundleFile(path: string): KitRuntimeBundle | undefined {
  if (!existsSync(path)) return undefined;
  try {
    const value = JSON.parse(readFileSync(path, "utf8")) as Partial<KitRuntimeBundle>;
    if (value.schema !== KIT_RUNTIME_SCHEMA || typeof value.version !== "string" || typeof value.digest !== "string" || !value.files || typeof value.files !== "object") return undefined;
    const files = value.files as Record<string, unknown>;
    if (Object.values(files).some((text) => typeof text !== "string")) return undefined;
    // A file whose digest does not cover its own files is not trusted.
    if (kitRuntimeDigest(files as Record<string, string>) !== value.digest) return undefined;
    return value as KitRuntimeBundle;
  } catch {
    return undefined;
  }
}

/** True when the bundle's TypeScript entries are exactly `sources`: same paths, same bytes. */
function holdsSources(bundle: KitRuntimeBundle, sources: Readonly<Record<string, string>>): boolean {
  const shipped = Object.keys(bundle.files).filter((path) => path.endsWith(".ts"));
  const wanted = Object.keys(sources);
  return shipped.length === wanted.length && wanted.every((path) => bundle.files[path] === sources[path]);
}

/** In-process compiles, one per package root and source digest. */
const compiled = new Map<string, KitRuntimeBundle>();

/**
 * The kit runtime bundle for the package at `packageRootDir`: dist/kit-runtime-bundle.json when it was built
 * from the current src/kit-runtime sources (or when the package has no sources, as an installed one), else the
 * sources compiled in process once. Throws, naming the build command, when there is neither.
 */
export function loadKitRuntimeBundle(packageRootDir: string = packageRoot()): KitRuntimeBundle {
  const sources = kitRuntimeSources(packageRootDir);
  const fromDist = readBundleFile(join(packageRootDir, KIT_RUNTIME_BUNDLE_FILE));
  if (Object.keys(sources).length === 0) {
    if (fromDist) return fromDist;
    throw new Error(`the kit runtime bundle is missing: ${join(packageRootDir, KIT_RUNTIME_BUNDLE_FILE)} does not exist and there is no ${KIT_RUNTIME_SOURCE_DIR}. Run pnpm build.`);
  }
  if (fromDist && holdsSources(fromDist, sources)) return fromDist;
  const key = `${packageRootDir}\0${kitRuntimeDigest(sources)}`;
  let bundle = compiled.get(key);
  if (!bundle) {
    bundle = compileKitRuntime(sources, packageVersion(packageRootDir));
    compiled.set(key, bundle);
  }
  return bundle;
}
