/**
 * Runtime packs and vendoring (design-pr6 4.5 and 5.9). The runtime source
 * under runtime/<language> is read from disk once, in loadRuntimePacks
 * (impure, called from resolveInputs), and carried in GenerationInputs. A kit
 * gets it byte for byte through vendorRuntime (pure): no runtime file is
 * rewritten, so the stamp's rewrite list is always empty. The only generated
 * runtime input is the constants module.
 *
 * A runtime tree may be absent or partial while the runtime lanes build it:
 * its pack then lists the files that exist (none when the folder is missing).
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { KitFile } from "../kit/generate.js";
import { loadPrecompiledRuntime, type PrecompiledRuntime } from "../ts-sdk-modules.js";
import { loadContract, loadRuntimeVersion, SDK_TARGETS, type RuntimeContract, type SdkTarget } from "./contract.js";

export interface RuntimeFile {
  /** Path under runtime/<lang>. */
  readonly from: string;
  /** Path relative to the kit root of its role (runtime, tests or otel). */
  readonly to: string;
  readonly text: string;
  readonly sha256: string;
  readonly role: "runtime" | "testing" | "otel";
}
export interface RuntimePack {
  readonly target: SdkTarget;
  /** runtime/VERSION. */
  readonly version: string;
  /** sha256 over the sorted (from, sha256) list. */
  readonly sourceSha256: string;
  readonly files: readonly RuntimeFile[];
  /** The path of the generated constants module inside the vendored tree. */
  readonly constantsPath: string;
  /** TypeScript: the runtime modules' compiled output, made when Lockstep was built (src/emit/ts/runtime-dist.ts). */
  readonly precompiled?: PrecompiledRuntime;
}
export interface RuntimePacks { readonly contract: RuntimeContract; readonly packs: Readonly<Record<SdkTarget, RuntimePack>> }

interface PackLayout {
  /** Folders under runtime/<lang> whose files are vendored, with the role of each and the prefix their `to` takes. */
  readonly roots: readonly { readonly dir: string; readonly role: "runtime" | "otel"; readonly to: string }[];
  /** The repo fixture of the constants module, relative to the runtime root. Not part of a pack. */
  readonly constants: string;
  /** Files relative to the runtime root vendored with role "testing". */
  readonly testing: readonly string[];
  /** A file name that is never vendored (a test, a cache). */
  skip(name: string): boolean;
}

const LAYOUTS: Readonly<Record<SdkTarget, PackLayout>> = {
  ts: {
    roots: [{ dir: "src", role: "runtime", to: "" }],
    constants: "constants.ts",
    testing: ["testing.ts"],
    skip: (name) => !name.endsWith(".ts") || name.endsWith(".test.ts") || name.endsWith(".d.ts"),
  },
  python: {
    roots: [{ dir: "lockstep_runtime", role: "runtime", to: "" }],
    constants: "_constants.py",
    testing: ["_testing.py"],
    skip: (name) => name === "__pycache__" || name.endsWith(".pyc") || name.startsWith("test_"),
  },
  go: {
    roots: [{ dir: "internal/runtime", role: "runtime", to: "" }, { dir: "otel", role: "otel", to: "" }],
    constants: "constants.go",
    testing: ["testing.go"],
    skip: (name) => name.endsWith("_test.go") || name === "testdata",
  },
};

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/** Every regular file under dir, relative to it, in code-unit order. Symlinks are not followed. */
function listFiles(dir: string, skip: (name: string) => boolean, prefix = ""): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  const entries = readdirSync(dir).sort();
  for (const name of entries) {
    if (name.startsWith(".") || skip(name)) continue;
    const path = join(dir, name);
    const stat = lstatSync(path);
    const rel = prefix ? `${prefix}/${name}` : name;
    if (stat.isDirectory()) out.push(...listFiles(path, skip, rel));
    else if (stat.isFile()) out.push(rel);
  }
  return out;
}

function runtimePackOf(packageRootDir: string, target: SdkTarget, version: string): RuntimePack {
  const layout = LAYOUTS[target];
  const base = join(packageRootDir, "runtime", target);
  const files: RuntimeFile[] = [];
  for (const root of layout.roots) {
    for (const rel of listFiles(join(base, root.dir), layout.skip)) {
      if (root.role === "runtime" && rel === layout.constants) continue;
      const text = readFileSync(join(base, root.dir, rel), "utf8");
      const role = root.role === "runtime" && layout.testing.includes(rel) ? "testing" : root.role;
      files.push({ from: `${root.dir}/${rel}`, to: root.to ? `${root.to}/${rel}` : rel, text, sha256: sha256(text), role });
    }
  }
  const sorted = [...files].sort((left, right) => (left.from < right.from ? -1 : left.from > right.from ? 1 : 0));
  const sourceSha256 = sha256(sorted.map((file) => `${file.from}\0${file.sha256}\n`).join(""));
  return { target, version, sourceSha256, files: sorted, constantsPath: layout.constants };
}

/** Impure: reads runtime/** under the package root. The repo fixtures of the constants modules are not part of a pack. */
export function loadRuntimePacks(packageRootDir: string): RuntimePacks {
  const contract = loadContract(packageRootDir);
  const version = loadRuntimeVersion(packageRootDir);
  const packs = Object.fromEntries(SDK_TARGETS.map((target) => [target, runtimePackOf(packageRootDir, target, version)])) as Record<SdkTarget, RuntimePack>;
  const precompiled = loadPrecompiledRuntime(packageRootDir);
  if (precompiled) packs.ts = { ...packs.ts, precompiled };
  return { contract, packs };
}

export interface RuntimeStampEntry {
  readonly target: SdkTarget;
  readonly version: string;
  readonly sourceSha256: string;
  /** Kit root of the vendored tree: "sdk/core", "<import>/_runtime", "go/internal/runtime". */
  readonly root: string;
  /** Always []. Kept so a later runtime that needs a rewrite must record it. */
  readonly rewrites: readonly { readonly file: string; readonly from: string; readonly to: string }[];
  readonly files: readonly { readonly path: string; readonly sha256: string }[];
}
export interface RuntimeStamp {
  readonly schema: "lockstep.runtime-stamp/v1";
  readonly entries: readonly RuntimeStampEntry[];
  /** Kit files that are the user's once written (hook stubs): no manifest binds their bytes, so publish lets them ship. */
  readonly userOwned?: readonly string[];
}
export const RUNTIME_STAMP_FILE = ".lockstep/runtime.json";

function kitPath(root: string, rel: string): string {
  return root ? `${root}/${rel}` : rel;
}

/** Pure. The vendored files (role "runtime"; "testing" when tests are on; "otel" when otel is on) with `to` resolved, plus the constants module. */
export function vendorRuntime(
  pack: RuntimePack,
  roots: { runtime: string; tests?: string; otel?: string },
  constantsText: string,
  options: { tests: boolean; otel: boolean },
): { files: KitFile[]; stamp: RuntimeStampEntry } {
  const files: KitFile[] = [];
  const stampFiles: { path: string; sha256: string }[] = [];
  const add = (path: string, text: string, hash: string): void => {
    files.push({ path, text: () => text });
    stampFiles.push({ path, sha256: hash });
  };
  for (const file of pack.files) {
    if (file.role === "testing" && !options.tests) continue;
    if (file.role === "otel" && !options.otel) continue;
    const root = file.role === "testing" ? roots.tests ?? roots.runtime : file.role === "otel" ? roots.otel ?? roots.runtime : roots.runtime;
    add(kitPath(root, file.to), file.text, file.sha256);
  }
  add(kitPath(roots.runtime, pack.constantsPath), constantsText, sha256(constantsText));
  return {
    files,
    stamp: { target: pack.target, version: pack.version, sourceSha256: pack.sourceSha256, root: roots.runtime, rewrites: [], files: stampFiles },
  };
}

/** The text of .lockstep/runtime.json: one entry per language, in target order, two-space JSON with a final newline. */
/**
 * The user-owned kit files a runtime stamp lists, trusted only when the stamp's own sha256 is `recordedSha256`
 * (its row in artifact-manifest.json): a stamp edited after generate vouches for nothing. A user-owned file is
 * written once and then belongs to the user, so it is not an artifact row.
 */
export function userOwnedOfStamp(stampText: string | undefined, recordedSha256: string | undefined): ReadonlySet<string> {
  if (stampText === undefined || recordedSha256 === undefined) return new Set();
  if (createHash("sha256").update(stampText).digest("hex") !== recordedSha256) return new Set();
  try {
    const stamp = JSON.parse(stampText) as { userOwned?: unknown };
    return new Set(Array.isArray(stamp.userOwned) ? stamp.userOwned.filter((entry): entry is string => typeof entry === "string") : []);
  } catch {
    return new Set();
  }
}

export function formatRuntimeStamp(entries: readonly RuntimeStampEntry[], userOwned: readonly string[] = []): string {
  const order = (entry: RuntimeStampEntry): number => SDK_TARGETS.indexOf(entry.target);
  const stamp: RuntimeStamp = {
    schema: "lockstep.runtime-stamp/v1",
    entries: [...entries].sort((left, right) => order(left) - order(right)),
    ...(userOwned.length ? { userOwned: [...userOwned].sort() } : {}),
  };
  return `${JSON.stringify(stamp, null, 2)}\n`;
}
